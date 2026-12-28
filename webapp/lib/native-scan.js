'use strict';

// Scan natif : catalogue les PDF de `LIBRARY_ROOT` directement, sans passer
// par Calibre. Le scan ne fait que lire : jamais de renommage, déplacement ou
// écriture de fichier, y compris dans le dossier de dépôt (`deposit.js`). Toute
// donnée dérivée (couverture) vit en base.
//
// Identité d'un document natif : le hash sha256 de son contenu, pas son
// chemin. Un fichier renommé/déplacé garde la même fiche ; un fichier dont le
// contenu change (donc le hash) devient, par définition, un nouveau document.

const fs = require('fs');
const path = require('path');
const { refreshDerived } = require('./docs-db.js');
const {
  formatMtime, hashFile, loadTagVocabulary, describePdf, insertNative,
} = require('./native-catalog.js');

// Fichiers de bookkeeping Calibre qu'on peut croiser à la racine (le vrai
// contenu de ses dossiers de livres est de toute façon sauté en bloc via
// `knownCalibreDirs`, cf. `scanNative`).
const IGNORED_NAMES = new Set(['metadata.db', 'metadata_db_prefs_backup.json', 'cover.jpg']);

function isIgnoredFile(name) {
  if (name.startsWith('.')) return true;
  if (IGNORED_NAMES.has(name.toLowerCase())) return true;
  if (name.toLowerCase().endsWith('.opf')) return true;
  return false;
}

// Marche récursive de `root`. Tout dossier déjà connu comme appartenant à une
// fiche Calibre est sauté en bloc — pas seulement pour éviter les doublons,
// mais pour ne jamais voir ses `cover.jpg`/`.opf` internes.
function walk(root, knownCalibreDirs) {
  const pdfFiles = [];
  const nonPdf = [];

  function visit(absDir, relDir) {
    if (knownCalibreDirs.has(relDir)) return;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      const relPath = relDir ? path.join(relDir, entry.name) : entry.name;
      if (entry.isDirectory()) {
        visit(absPath, relPath);
      } else if (entry.isFile()) {
        if (isIgnoredFile(entry.name)) continue;
        if (path.extname(entry.name).toLowerCase() === '.pdf') {
          const stat = fs.statSync(absPath);
          pdfFiles.push({
            dir: relDir,
            fileName: entry.name,
            absPath,
            size: stat.size,
            mtime: formatMtime(stat.mtime),
          });
        } else {
          nonPdf.push(relPath);
        }
      }
    }
  }

  visit(root, '');
  return { pdfFiles, nonPdf };
}

// Le fichier est-il encore celui que `walk` a vu ? Sa lecture prend du temps, et
// une suppression a pu passer entre-temps, voire un dépôt reprenant son nom.
function isUnchanged(file) {
  try {
    const stat = fs.statSync(file.absPath);
    return stat.size === file.size && formatMtime(stat.mtime) === file.mtime;
  } catch {
    return false;
  }
}

async function scanNative(db, options = {}) {
  const { root, dryRun = false, onProgress = null, shouldStop = null } = options;
  const rootAbs = path.resolve(root);

  const knownCalibreDirs = new Set(
    db.prepare("SELECT dir FROM documents WHERE meta_source = 'calibre'").all().map((r) => r.dir),
  );

  // Une entrée par document natif déjà connu, indexée par emplacement (pour le
  // chemin rapide "rien n'a bougé") et par hash (pour détecter un
  // renommage/déplacement).
  const knownNative = new Map();
  const byHash = new Map();
  for (const row of db.prepare(`
    SELECT d.id, d.dir, d.content_hash, f.file_name, f.file_size, f.file_mtime
      FROM documents d JOIN document_files f
        ON f.document_id = d.id AND f.format = 'PDF'
     WHERE d.meta_source = 'native'
  `).all()) {
    knownNative.set(path.join(row.dir, row.file_name), row);
    if (row.content_hash) byHash.set(row.content_hash, row);
  }

  const vocab = loadTagVocabulary(db);
  const { pdfFiles, nonPdf } = walk(rootAbs, knownCalibreDirs);

  const moveDocStmt = db.prepare("UPDATE documents SET dir = @dir, updated_at = datetime('now') WHERE id = @id");
  const moveFileStmt = db.prepare(`
    UPDATE document_files SET file_name = @file_name, file_size = @file_size,
           file_mtime = @file_mtime, missing = 0
     WHERE document_id = @id AND format = 'PDF'
  `);
  const missingStmt = db.prepare(`
    UPDATE document_files SET missing = 1
     WHERE document_id = ? AND format = 'PDF' AND missing = 0
  `);

  // Les fiches relevées au démarrage peuvent être supprimées en cours de scan.
  const existsStmt = db.prepare('SELECT 1 FROM documents WHERE id = ?');

  const seen = new Set();
  const stats = {
    total: pdfFiles.length, processed: 0,
    added: 0, moved: 0, upToDate: 0, missing: 0,
    nonPdf: nonPdf.length, extractionFailed: 0,
  };
  const report = { added: [], moved: [], nonPdf, extractionFailed: [] };

  if (onProgress) onProgress({ status: 'start' }, stats);

  let stopped = false;
  for (const file of pdfFiles) {
    if (shouldStop && shouldStop()) { stopped = true; break; }
    stats.processed++;
    const key = path.join(file.dir, file.fileName);
    seen.add(key);

    const known = knownNative.get(key);
    if (known && known.file_size === file.size && known.file_mtime === file.mtime) {
      stats.upToDate++;
      if (onProgress) onProgress({ status: 'up-to-date', file }, stats);
      continue;
    }

    let hash;
    try {
      hash = await hashFile(file.absPath);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      if (onProgress) onProgress({ status: 'gone', file }, stats);
      continue;
    }
    const existing = byHash.get(hash);

    if (existing && existsStmt.get(existing.id)) {
      stats.moved++;
      seen.add(path.join(existing.dir, existing.file_name)); // ancien emplacement : ne pas le marquer manquant
      report.moved.push({ id: existing.id, from: path.join(existing.dir, existing.file_name), to: key });
      if (!dryRun) {
        moveDocStmt.run({ id: existing.id, dir: file.dir });
        moveFileStmt.run({
          id: existing.id, file_name: file.fileName, file_size: file.size, file_mtime: file.mtime,
        });
        refreshDerived(db, existing.id);
      }
      if (onProgress) onProgress({ status: 'moved', file }, stats);
      continue;
    }

    const description = await describePdf(file.absPath, {
      fileName: file.fileName, vocab, withCover: !dryRun,
    });
    if (!isUnchanged(file)) {
      if (onProgress) onProgress({ status: 'gone', file }, stats);
      continue;
    }
    if (description.extractionError) {
      stats.extractionFailed++;
      report.extractionFailed.push({ file: key, error: description.extractionError });
    }

    stats.added++;
    report.added.push({ title: description.title, file: key });

    if (!dryRun) {
      const id = insertNative(db, { file, hash, description });
      byHash.set(hash, { id, dir: file.dir, file_name: file.fileName, content_hash: hash });
    }
    if (onProgress) onProgress({ status: 'added', file }, stats);
  }

  // Une interruption n'a vu qu'une partie de l'arbre : marquer "manquant" ce
  // qui n'a pas été visité serait faux (le fichier peut très bien être plus
  // loin, pas encore atteint), donc on saute cette étape.
  if (!stopped) {
    for (const [key, row] of knownNative) {
      if (seen.has(key) || !existsStmt.get(row.id)) continue;
      stats.missing++;
      if (!dryRun) {
        missingStmt.run(row.id);
        refreshDerived(db, row.id);
      }
    }
  }

  return { ...stats, stopped, report };
}

module.exports = { scanNative };
