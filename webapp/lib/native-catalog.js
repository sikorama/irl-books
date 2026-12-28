'use strict';

// Cataloguer un PDF natif : lire ce que le fichier dit de lui-même, puis créer
// sa fiche. Commun au scan (`native-scan.js`) et au dépôt (`deposit.js`), pour
// qu'un même fichier donne la même fiche par les deux voies.
//
// Deux temps, parce que le premier est lent et le second ne doit pas être
// interrompu : `describePdf` lance poppler sans rien écrire, `insertNative`
// écrit en base sans rendre la main.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { refreshDerived } = require('./docs-db.js');
const { extractInfo, renderFirstPage } = require('./pdf-text.js');
const { generatePlaceholderCover } = require('./cover-gen.js');

// Le dictionnaire /Info d'un PDF donne très souvent un titre inexploitable —
// le nom du logiciel qui l'a produit, pas le titre du document.
const NOISE_TITLE_RE = /microsoft word|^untitled$|^document\s*\d*$/i;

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

async function coverFor(absPath, { title, authors }) {
  const page = await renderFirstPage(absPath);
  if (page.ok) return { blob: page.blob, mime: page.mime };
  return { blob: generatePlaceholderCover(title, authors), mime: 'image/png' };
}

// Métadonnées et couverture d'un PDF. `fileName` est passé à part : pendant un
// dépôt, le fichier porte encore un nom temporaire. Un PDF illisible ou
// l'absence de poppler ne sont pas des erreurs : la fiche se contente du nom de
// fichier et d'une couverture générée, et `extractionError` dit pourquoi.
// `withCover: false` évite le rendu quand la fiche ne sera pas insérée.
async function describePdf(absPath, { fileName, vocab, withCover = true }) {
  const info = await extractInfo(absPath);
  const title = titleFromInfo(info.ok ? info : null, fileName);
  const authors = info.ok && info.info_author ? [info.info_author.trim()] : [];
  return {
    title,
    authors,
    tags: info.ok ? reuseKnownTags(info.info_keywords, vocab) : [],
    pages: info.ok ? info.pages : null,
    cover: withCover ? await coverFor(absPath, { title, authors }) : null,
    extractionError: info.ok ? null : info.error,
  };
}

// Crée la fiche et son fichier, et renvoie l'identifiant. `file` : `dir` relatif
// à LIBRARY_ROOT, `fileName`, `size`, `mtime` (cf. `formatMtime`). Synchrone et
// en une transaction : jamais de fiche sans fichier, même si l'insertion échoue.
function insertNative(db, { file, hash, description }) {
  db.exec('BEGIN');
  try {
    const inserted = db.prepare(`
      INSERT INTO documents
        (calibre_id, dir, cover_name, title, authors, tags, pages,
         content_hash, cover_blob, cover_mime, meta_source)
      VALUES
        (NULL, @dir, NULL, @title, @authors, @tags, @pages,
         @content_hash, @cover_blob, @cover_mime, 'native')
    `).run({
      dir: file.dir,
      title: description.title,
      authors: JSON.stringify(description.authors),
      tags: JSON.stringify(description.tags),
      pages: description.pages,
      content_hash: hash,
      cover_blob: description.cover.blob,
      cover_mime: description.cover.mime,
    });
    const id = Number(inserted.lastInsertRowid);
    db.prepare(`
      INSERT INTO document_files (document_id, format, file_name, file_size, file_mtime, missing)
      VALUES (@document_id, 'PDF', @file_name, @file_size, @file_mtime, 0)
    `).run({
      document_id: id, file_name: file.fileName, file_size: file.size, file_mtime: file.mtime,
    });
    refreshDerived(db, id);
    db.exec('COMMIT');
    return id;
  } catch (e) {
    // Sur disque plein, SQLite a pu annuler la transaction de lui-même : l'échec
    // du ROLLBACK ne doit pas masquer l'erreur d'origine.
    try { db.exec('ROLLBACK'); } catch { /* déjà annulée */ }
    throw e;
  }
}

// Rattache une fiche native à un nouvel emplacement de son fichier, qui n'est
// donc plus manquant. Rien d'autre ne change : les corrections sont conservées.
// Même `file` et mêmes garanties que `insertNative`.
function relocateNative(db, id, file) {
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE documents SET dir = @dir WHERE id = @id').run({ id, dir: file.dir });
    db.prepare(`
      UPDATE document_files SET file_name = @file_name, file_size = @file_size,
             file_mtime = @file_mtime, missing = 0
       WHERE document_id = @id AND format = 'PDF'
    `).run({
      id, file_name: file.fileName, file_size: file.size, file_mtime: file.mtime,
    });
    refreshDerived(db, id);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* déjà annulée, cf. insertNative */ }
    throw e;
  }
}

module.exports = {
  formatMtime, hashFile, loadTagVocabulary, describePdf, insertNative, relocateNative,
};
