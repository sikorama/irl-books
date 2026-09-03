'use strict';

// Scan natif : catalogue les PDF de `LIBRARY_ROOT` directement, sans passer
// par Calibre. Lecture seule sur les fichiers de l'utilisateur — jamais de
// renommage, déplacement ou écriture sur le disque source. Toute donnée
// dérivée (couverture générée) vit en base.
//
// Identité d'un document natif : le hash sha256 de son contenu, pas son
// chemin. Un fichier renommé/déplacé garde la même fiche ; un fichier dont le
// contenu change (donc le hash) devient, par définition, un nouveau document.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { refreshDerived } = require('./docs-db.js');
const { extractInfo } = require('./pdf-text.js');
const { generatePlaceholderCover } = require('./cover-gen.js');

// Fichiers de bookkeeping Calibre qu'on peut croiser à la racine (le vrai
// contenu de ses dossiers de livres est de toute façon sauté en bloc via
// `knownCalibreDirs`, cf. `scanNative`).
const IGNORED_NAMES = new Set(['metadata.db', 'metadata_db_prefs_backup.json', 'cover.jpg']);

// Le dictionnaire /Info d'un PDF donne très souvent un titre inexploitable —
// le nom du logiciel qui l'a produit, pas le titre du document.
const NOISE_TITLE_RE = /microsoft word|^untitled$|^document\s*\d*$/i;

function isIgnoredFile(name) {
  if (name.startsWith('.')) return true;
  if (IGNORED_NAMES.has(name.toLowerCase())) return true;
  if (name.toLowerCase().endsWith('.opf')) return true;
  return false;
}

// Même granularité que le reste du projet (`lib/calibre-import.js`) : secondes,
// sans fuseau, pour rester comparable à `document_files.file_mtime` existant.
function formatMtime(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function hashFile(absPath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(absPath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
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

// Vocabulaire de tags déjà en usage (Calibre + natif confondus). Un mot-clé
// PDF n'est jamais créateur de tag — seulement repris s'il matche exactement
// (insensible à la casse) une valeur déjà présente ailleurs.
function loadTagVocabulary(db) {
  const rows = db.prepare('SELECT tags FROM documents WHERE tags IS NOT NULL').all();
  const vocab = new Map();
  for (const row of rows) {
    let list;
    try {
      list = JSON.parse(row.tags);
    } catch {
      continue;
    }
    if (!Array.isArray(list)) continue;
    for (const tag of list) {
      const key = String(tag).trim().toLowerCase();
      if (key && !vocab.has(key)) vocab.set(key, String(tag).trim());
    }
  }
  return vocab;
}

function reuseKnownTags(keywords, vocab) {
  if (!keywords) return [];
  const fragments = String(keywords).split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  const kept = [];
  for (const frag of fragments) {
    const canonical = vocab.get(frag.toLowerCase());
    if (canonical && !kept.includes(canonical)) kept.push(canonical);
  }
  return kept;
}

function titleFromInfo(info, fileName) {
  const raw = (info && info.info_title || '').trim();
  const fallback = path.basename(fileName, path.extname(fileName));
  if (!raw || NOISE_TITLE_RE.test(raw)) return fallback;
  return raw;
}

const INSERT_SQL = `
  INSERT INTO documents
    (calibre_id, dir, cover_name, title, authors, tags, pages,
     content_hash, cover_blob, cover_mime, meta_source)
  VALUES
    (NULL, @dir, NULL, @title, @authors, @tags, @pages,
     @content_hash, @cover_blob, @cover_mime, 'native')
`;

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

  const insertStmt = db.prepare(INSERT_SQL);
  const insertFileStmt = db.prepare(`
    INSERT INTO document_files (document_id, format, file_name, file_size, file_mtime, missing)
    VALUES (@document_id, 'PDF', @file_name, @file_size, @file_mtime, 0)
  `);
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

    const hash = await hashFile(file.absPath);
    const existing = byHash.get(hash);

    if (existing) {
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

    const info = await extractInfo(file.absPath);
    if (!info.ok) {
      stats.extractionFailed++;
      report.extractionFailed.push({ file: key, error: info.error });
    }

    const title = titleFromInfo(info.ok ? info : null, file.fileName);
    const authors = info.ok && info.info_author ? [info.info_author.trim()] : [];
    const tags = info.ok ? reuseKnownTags(info.info_keywords, vocab) : [];
    const pages = info.ok ? info.pages : null;
    const cover = generatePlaceholderCover(title, authors);

    stats.added++;
    report.added.push({ title, file: key });

    if (!dryRun) {
      const inserted = insertStmt.run({
        dir: file.dir,
        title,
        authors: JSON.stringify(authors),
        tags: JSON.stringify(tags),
        pages,
        content_hash: hash,
        cover_blob: cover,
        cover_mime: 'image/png',
      });
      const documentId = Number(inserted.lastInsertRowid);
      insertFileStmt.run({
        document_id: documentId, file_name: file.fileName, file_size: file.size, file_mtime: file.mtime,
      });
      refreshDerived(db, documentId);
      byHash.set(hash, { id: documentId, dir: file.dir, file_name: file.fileName, content_hash: hash });
    }
    if (onProgress) onProgress({ status: 'added', file }, stats);
  }

  // Une interruption n'a vu qu'une partie de l'arbre : marquer "manquant" ce
  // qui n'a pas été visité serait faux (le fichier peut très bien être plus
  // loin, pas encore atteint), donc on saute cette étape.
  if (!stopped) {
    for (const [key, row] of knownNative) {
      if (seen.has(key)) continue;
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
