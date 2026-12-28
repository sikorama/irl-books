'use strict';

// Suppression définitive d'un document déposé : son fichier, sa fiche et son
// entrée d'index. Réservée aux fiches natives dont le fichier est dans le
// dossier de dépôt : ailleurs, les fichiers sont à l'utilisateur.

const fs = require('fs');
const path = require('path');
const fts = require('./docs-fts.js');
const { depositPath } = require('./deposit-dir.js');
const { formatMtime } = require('./native-catalog.js');

// Refus prévu, avec le code HTTP et un message destinés à l'utilisateur.
class DeletionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const isWithin = (dir, target) => target.startsWith(dir + path.sep);

// `null` si rien ne porte ce nom. Un lien n'est pas suivi.
function lstatOrNull(abs) {
  try {
    return fs.lstatSync(abs);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
}

// `target` est-il réellement dans le dossier de dépôt ? Le chemin écrit ne suffit
// pas : un lien symbolique peut mener n'importe où. Un fichier absent est jugé
// sur le premier de ses dossiers qui existe encore.
function isInDepositDir(root, target) {
  const deposit = depositPath(root);
  if (!isWithin(deposit, target)) return false;
  try {
    // Bibliothèque non montée : le fichier n'a pas disparu, il est hors de vue.
    fs.realpathSync(root);
    if (!lstatOrNull(deposit)) return true;
    // Le dossier de dépôt peut être lui-même un lien, vers un autre disque : ce
    // qui compte est de ne pas sortir de là où il mène.
    const realDeposit = fs.realpathSync(deposit);
    let parent = path.dirname(target);
    while (!lstatOrNull(parent)) parent = path.dirname(parent);
    const realParent = fs.realpathSync(parent);
    if (realParent !== realDeposit && !isWithin(realDeposit, realParent)) return false;
    const stat = lstatOrNull(target);
    return !stat || stat.isFile();
  } catch {
    return false; // lien rompu, dossier illisible : dans le doute, ne rien effacer
  }
}

// Chemin du fichier que la suppression de cette fiche effacerait, ou `null` si
// elle n'est pas permise.
function deletableFile(db, root, id) {
  const row = db.prepare(`
    SELECT d.dir, f.file_name
      FROM documents d JOIN document_files f ON f.document_id = d.id AND f.format = 'PDF'
     WHERE d.id = ? AND d.meta_source = 'native'
  `).get(id);
  if (!row) return null;
  const target = path.resolve(root, row.dir, row.file_name);
  return isInDepositDir(root, target) ? target : null;
}

// Le nom d'un fichier disparu est libre, et un autre document peut l'avoir
// repris avant que la fiche d'origine soit supprimée : le fichier présent est
// alors le sien.
function belongsToAnother(db, id, target) {
  const stat = lstatOrNull(target);
  if (!stat) return false;
  return !!db.prepare(`
    SELECT 1
      FROM documents mine
      JOIN document_files f ON f.document_id = mine.id AND f.format = 'PDF'
      JOIN documents other ON other.dir = mine.dir AND other.id <> mine.id
      JOIN document_files o ON o.document_id = other.id AND o.file_name = f.file_name
     WHERE mine.id = @id AND o.file_size = @size AND o.file_mtime = @mtime
  `).get({ id, size: stat.size, mtime: formatMtime(stat.mtime) });
}

function eraseFile(target) {
  try {
    fs.unlinkSync(target);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return; // déjà absent : c'est le but
    throw new DeletionError(500, `The file could not be deleted (${e.code}): ${target}`);
  }
}

// Synchrone de bout en bout : ni un scan ni une indexation ne peuvent voir le
// fichier sans sa fiche, ou l'inverse.
function deleteDocument(db, id, { root, dbPath }) {
  if (!db.prepare('SELECT 1 FROM documents WHERE id = ?').get(id)) {
    throw new DeletionError(404, 'not found');
  }
  const target = deletableFile(db, root, id);
  if (!target) {
    throw new DeletionError(403, 'Only documents stored in the upload folder can be deleted.');
  }

  fts.attachFts(db, dbPath);
  // Le verrou est pris avant d'effacer : une base occupée par un autre processus
  // (`index-text.js`, `scan-native.js`) doit se voir tant que rien n'est perdu.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!belongsToAnother(db, id, target)) eraseFile(target);
    fts.removeDocument(db, id);
    db.prepare('DELETE FROM document_files WHERE document_id = ?').run(id);
    db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* déjà annulée */ }
    throw e;
  }
}

module.exports = { deletableFile, deleteDocument, DeletionError };
