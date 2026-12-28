'use strict';

// Le PDF d'une fiche est-il à sa place, avec son contenu ? Qu'un fichier porte
// le bon nom ne prouve rien : un autre PDF a pu reprendre ce nom.
//
// Lire le contenu est asynchrone, alors que la décision qui en dépend s'écrit
// sans rendre la main. D'où deux temps : `holdsContent` lit, puis, juste avant
// d'écrire, `sameState` compare avec une nouvelle photographie et dit si ce qui a
// été lu vaut encore.

const fs = require('fs');
const path = require('path');
const documents = require('./documents.js');
const { formatMtime, hashFile } = require('./native-catalog.js');

// Photographie du PDF d'une fiche, en base et sur le disque ; `null` sans fiche
// ou sans PDF. `file` décrit le fichier présent (forme attendue par
// `relocateNative`), ou vaut `null` s'il n'y en a pas.
function recordFile(db, root, id) {
  const row = db.prepare(`
    SELECT d.dir, d.content_hash, f.file_name, f.file_size, f.file_mtime, f.missing
      FROM documents d JOIN document_files f ON f.document_id = d.id AND f.format = 'PDF'
     WHERE d.id = ?
  `).get(id);
  const located = row && documents.filePath(db, root, id, 'PDF');
  if (!located) return null;
  let stat = null;
  try {
    stat = fs.statSync(located.abs);
  } catch { /* absent ou hors d'atteinte */ }
  const file = stat && stat.isFile() ? {
    dir: row.dir, fileName: row.file_name, size: stat.size, mtime: formatMtime(stat.mtime),
  } : null;
  return {
    id,
    abs: located.abs,
    key: path.join(row.dir, row.file_name),
    hash: row.content_hash,
    recorded: { size: row.file_size, mtime: row.file_mtime },
    missing: !!row.missing,
    file,
    // `ctime` change à chaque écriture, même si la date de modification est remise.
    state: JSON.stringify([id, row, file && [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]]),
  };
}

// La même chose pour la fiche native de ce contenu, ou `null`.
function recordFileByHash(db, root, hash) {
  const row = db.prepare('SELECT id FROM documents WHERE content_hash = ?').get(hash);
  return row ? recordFile(db, root, row.id) : null;
}

// Un fichier illisible ne prouve pas que le contenu est là.
async function holdsContent(record, hash = record.hash) {
  const { file, recorded } = record;
  // La taille en base est celle du contenu : une autre taille évite la lecture.
  if (!file || (recorded.size !== null && recorded.size !== file.size)) return false;
  return await hashFile(record.abs).catch(() => null) === hash;
}

const sameState = (a, b) => (a && a.state) === (b && b.state);

module.exports = { recordFile, recordFileByHash, holdsContent, sameState };
