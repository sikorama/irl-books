'use strict';

// Scan natif : catalogue les PDF de `LIBRARY_ROOT` directement, sans passer
// par Calibre. Le scan ne fait que lire : jamais de renommage, déplacement ou
// écriture de fichier, y compris dans le dossier de dépôt (`deposit.js`). Toute
// donnée dérivée (couverture) vit en base.
//
// Identité d'un document natif : le hash sha256 de son contenu, pas son
// chemin. Un fichier renommé/déplacé garde la même fiche ; un fichier dont le
// contenu change (donc le hash) devient, par définition, un nouveau document.
// La fiche d'origine est alors manquante, même si son emplacement est occupé. Une
// copie d'un fichier déjà catalogué, et toujours en place, est ignorée.

const fs = require('fs');
const path = require('path');
const { refreshDerived } = require('./docs-db.js');
const {
  formatMtime, hashFile, loadTagVocabulary, describePdf, insertNative, relocateNative,
} = require('./native-catalog.js');
const {
  recordFile, recordFileByHash, holdsContent, sameState,
} = require('./record-file.js');

// Fichiers de bookkeeping Calibre qu'on peut croiser à la racine (le vrai
// contenu de ses dossiers de livres est de toute façon sauté en bloc via
// `knownCalibreDirs`, cf. `scanNative`).
const IGNORED_NAMES = new Set(['metadata.db', 'metadata_db_prefs_backup.json', 'cover.jpg']);

// Reprises de la lecture d'un fichier dont la fiche change en même temps. Seul un
// fichier réécrit en continu les épuise ; le scan suivant le reprendra.
const MAX_ATTEMPTS = 10;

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

// Un fichier dans un dossier Calibre ne compte pas pour une fiche native, puisque
// le scan n'y entre pas.
function isInCalibreDir(relPath, knownCalibreDirs) {
  for (let dir = path.dirname(relPath); dir !== '.'; dir = path.dirname(dir)) {
    if (knownCalibreDirs.has(dir)) return true;
  }
  return false;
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

  // Les fiches natives déjà connues, par emplacement, pour le chemin rapide « rien
  // n'a bougé ». Plusieurs peuvent partager un emplacement : un PDF a pris le nom
  // d'un autre, disparu. C'est une photographie du démarrage : un dépôt peut
  // changer la base ensuite, donc toute écriture revérifie l'état réel.
  const knownNative = new Map();
  for (const row of db.prepare(`
    SELECT d.id, d.dir, f.file_name, f.file_size, f.file_mtime, f.missing
      FROM documents d JOIN document_files f
        ON f.document_id = d.id AND f.format = 'PDF'
     WHERE d.meta_source = 'native'
  `).all()) {
    const key = path.join(row.dir, row.file_name);
    knownNative.set(key, [...(knownNative.get(key) || []), row]);
  }

  // Fiches non manquantes situées à cet emplacement. Lu en base : un dépôt a pu en
  // ajouter une pendant ce scan.
  const claimsStmt = db.prepare(`
    SELECT COUNT(*) AS n
      FROM documents d JOIN document_files f ON f.document_id = d.id AND f.format = 'PDF'
     WHERE d.meta_source = 'native' AND d.dir = @dir AND f.file_name = @fileName
       AND f.missing = 0
  `);

  // Le fichier de la fiche est-il en place ? Il n'est lu que si sa taille et sa
  // date ne suffisent pas à le reconnaître.
  async function isInPlace(record) {
    const { file, recorded, missing, key } = record;
    if (!file || isInCalibreDir(key, knownCalibreDirs)) return false;
    const untouched = recorded.size === file.size && recorded.mtime === file.mtime;
    if (untouched && !missing && claimsStmt.get({ dir: file.dir, fileName: file.fileName }).n === 1) return true;
    return holdsContent(record);
  }

  const vocab = loadTagVocabulary(db);
  const { pdfFiles, nonPdf } = walk(rootAbs, knownCalibreDirs);

  const missingStmt = db.prepare(`
    UPDATE document_files SET missing = 1
     WHERE document_id = ? AND format = 'PDF' AND missing = 0
  `);

  // Fiches dont ce scan a trouvé le fichier.
  const located = new Set();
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

    // Sans fiche à qui ce fichier revient d'évidence (aucune, plusieurs, ou une
    // seule mais marquée manquante), c'est le contenu qui décide.
    const claims = (knownNative.get(key) || []).filter((row) => !row.missing);
    if (claims.length === 1 && claims[0].file_size === file.size && claims[0].file_mtime === file.mtime) {
      located.add(claims[0].id);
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
    // Lire un PDF rend la main : la fiche de ce contenu peut être créée, déplacée
    // ou supprimée entre-temps. On recommence jusqu'à ce que rien n'ait bougé.
    let existing = null;
    let description = null;
    let isCopy = false;
    let settled = false;
    for (let attempt = 1; !settled && attempt <= MAX_ATTEMPTS; attempt++) {
      existing = recordFileByHash(db, rootAbs, hash);
      if (!existing && !description) {
        description = await describePdf(file.absPath, {
          fileName: file.fileName, vocab, withCover: !dryRun,
        });
        existing = recordFileByHash(db, rootAbs, hash);
      }
      isCopy = !!existing && existing.key !== key && await isInPlace(existing);
      settled = sameState(existing, recordFileByHash(db, rootAbs, hash));
    }
    // Vaut aussi pour une fiche connue : la rattacher à un fichier effacé
    // entre-temps lui ferait perdre son emplacement valable.
    if (!settled || !isUnchanged(file)) {
      if (onProgress) onProgress({ status: 'gone', file }, stats);
      continue;
    }

    // La fiche a déjà son fichier, qui reste à sa place : cette copie est ignorée.
    if (isCopy) {
      if (onProgress) onProgress({ status: 'copy', file }, stats);
      continue;
    }

    if (existing) {
      const moved = existing.key !== key;
      located.add(existing.id);
      if (moved) {
        stats.moved++;
        report.moved.push({ id: existing.id, from: existing.key, to: key });
      } else {
        stats.upToDate++;
      }
      if (!dryRun) relocateNative(db, existing.id, file);
      if (onProgress) onProgress({ status: moved ? 'moved' : 'up-to-date', file }, stats);
      continue;
    }

    if (description.extractionError) {
      stats.extractionFailed++;
      report.extractionFailed.push({ file: key, error: description.extractionError });
    }

    stats.added++;
    report.added.push({ title: description.title, file: key });

    if (!dryRun) {
      insertNative(db, { file, hash, description });
    }
    if (onProgress) onProgress({ status: 'added', file }, stats);
  }

  // Une interruption n'a vu qu'une partie de l'arbre : marquer "manquant" ce
  // qui n'a pas été visité serait faux (le fichier peut très bien être plus
  // loin, pas encore atteint), donc on saute cette étape.
  if (!stopped) {
    for (const { id } of [...knownNative.values()].flat()) {
      if (located.has(id)) continue;
      // Pas trouvé ne suffit pas : un dépôt a pu rendre son fichier à la fiche
      // après le parcours de l'arborescence, ou celle-ci être supprimée.
      const record = recordFile(db, rootAbs, id);
      if (!record) continue;
      const inPlace = await isInPlace(record);
      if (!sameState(record, recordFile(db, rootAbs, id))) continue; // le prochain scan tranchera
      if (inPlace) {
        if (record.missing && !dryRun) relocateNative(db, id, record.file);
        continue;
      }
      stats.missing++;
      if (!dryRun) {
        missingStmt.run(id);
        refreshDerived(db, id);
      }
    }
  }

  return { ...stats, stopped, report };
}

module.exports = { scanNative };
