'use strict';

// Schéma de la collection numérique.
//
// Les fiches papier (`books`) et les documents (`documents`) vivent dans la même
// base mais dans deux tables distinctes : les corpus sont disjoints (3 titres
// communs sur 1170 × 1619) et les colonnes ne se recouvrent qu'à moitié. Greffer
// un drapeau sur `books` aurait laissé huit colonnes physiques mortes (pièce,
// prêt, own/want) sur 1619 lignes, et six colonnes de fichier mortes sur les
// fiches papier.
//
// Différence de stockage importante : les couvertures des documents Calibre
// restent sur le disque, à côté des fichiers (un `cover.jpg` par dossier, 172
// Ko en moyenne, ~250 Mo pour 1502 documents). Seul leur nom est en base. Celles
// des documents natifs sont en base (cf. NATIVE_COLUMNS).

const { normalizeLang } = require('./languages.js');

const DOCUMENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  calibre_id INTEGER,
  dir TEXT NOT NULL,
  cover_name TEXT,
  title TEXT NOT NULL,
  authors TEXT,
  series TEXT,
  series_index REAL,
  publisher TEXT,
  pubdate TEXT,
  pub_year INTEGER,
  language TEXT,
  isbn TEXT,
  doi TEXT,
  identifiers TEXT,
  pages INTEGER,
  tags TEXT,
  genre TEXT,
  rating INTEGER,
  notes TEXT,
  comments TEXT,
  redd INTEGER NOT NULL DEFAULT 0,
  meta_source TEXT,
  edited INTEGER NOT NULL DEFAULT 0,
  primary_format TEXT,
  primary_size INTEGER,
  file_count INTEGER NOT NULL DEFAULT 0,
  missing_count INTEGER NOT NULL DEFAULT 0,
  text_indexed_at TEXT,
  text_sig TEXT,
  text_chars INTEGER,
  text_truncated INTEGER NOT NULL DEFAULT 0,
  text_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Un document peut porter plusieurs formats du même contenu (5 cas sur 1619
-- côté Calibre). Cette table est la source de vérité ; les colonnes
-- primary_format / primary_size / file_count / missing_count de documents en
-- sont dérivées et recalculées à chaque écriture, pour que lister et filtrer
-- 1619 lignes ne demande pas de jointure.
CREATE TABLE IF NOT EXISTS document_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  format TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size INTEGER,
  file_mtime TEXT,
  missing INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_calibre
  ON documents(calibre_id) WHERE calibre_id IS NOT NULL;
-- Un dossier = un document, vrai pour la convention Calibre (un livre par
-- dossier) mais pas pour les fiches natives : plusieurs PDF peuvent partager un
-- dossier, celui de dépôt en premier. L'unicité ne s'applique donc qu'aux fiches non
-- natives ; l'identité d'un document natif est son content_hash, pas son
-- dossier.
CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_dir
  ON documents(dir) WHERE meta_source IS NOT 'native';
CREATE INDEX IF NOT EXISTS idx_documents_title ON documents(title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_documents_genre ON documents(genre);
CREATE INDEX IF NOT EXISTS idx_documents_series ON documents(series);
CREATE INDEX IF NOT EXISTS idx_documents_format ON documents(primary_format);
CREATE UNIQUE INDEX IF NOT EXISTS idx_document_files_unique
  ON document_files(document_id, format);
CREATE INDEX IF NOT EXISTS idx_document_files_doc ON document_files(document_id);
`;

// Colonnes que l'import Calibre a le droit de réécrire quand on lui demande
// explicitement de rafraîchir les métadonnées. Tout ce qui n'est pas là est
// considéré comme pouvant avoir été édité à la main, et n'est jamais écrasé.
const CALIBRE_META_COLUMNS = [
  'title', 'authors', 'series', 'series_index', 'publisher', 'pubdate',
  'pub_year', 'language', 'isbn', 'doi', 'identifiers', 'tags', 'rating',
  'comments',
];

// La table `documents` existe déjà sur les installations où l'import Calibre a
// tourné avant la phase d'indexation : les colonnes de suivi du texte sont donc
// ajoutées après coup plutôt que dans le CREATE TABLE.
const TEXT_COLUMNS = [
  ['text_sig', 'TEXT'],
  ['text_chars', 'INTEGER'],
  ['text_truncated', 'INTEGER NOT NULL DEFAULT 0'],
  ['text_error', 'TEXT'],
];

// Colonnes des documents natifs (scan et dépôt). `content_hash` est l'identité
// d'un document natif — indépendante de son chemin, elle survit à
// un renommage ou déplacement du fichier. `cover_blob`/`cover_mime` portent
// sa couverture (page 1, ou image générée) : contrairement aux documents Calibre,
// dont la couverture est un fichier `cover.jpg` à côté du PDF, celle d'un
// document natif vit en base : aucune donnée dérivée n'est mêlée aux PDF de
// l'utilisateur, y compris dans le dossier de dépôt.
const NATIVE_COLUMNS = [
  ['content_hash', 'TEXT'],
  ['cover_blob', 'BLOB'],
  ['cover_mime', 'TEXT'],
];

// Marqueur « éditée à la main », distinct de l'origine (`meta_source` :
// `calibre` ou `native`), qui ne change jamais.
const EDIT_COLUMNS = [
  ['edited', 'INTEGER NOT NULL DEFAULT 0'],
];

function ensureDocumentsSchema(db) {
  db.exec(DOCUMENTS_SCHEMA);
  const columns = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
  for (const [name, decl] of [...TEXT_COLUMNS, ...NATIVE_COLUMNS, ...EDIT_COLUMNS]) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE documents ADD COLUMN ${name} ${decl}`);
  }
  repairOrigins(db);
  // Sur une base créée avant le scan natif, `idx_documents_dir` existe déjà
  // sans son filtre `WHERE` : `CREATE ... IF NOT EXISTS` ne le remplacerait
  // pas, donc on le recrée explicitement quand l'ancienne définition traîne.
  const dirIndex = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_documents_dir'
  `).get();
  if (dirIndex && !/WHERE/i.test(dirIndex.sql)) {
    db.exec('DROP INDEX idx_documents_dir');
    db.exec(`
      CREATE UNIQUE INDEX idx_documents_dir ON documents(dir) WHERE meta_source IS NOT 'native'
    `);
  }
  // Après les ALTER, jamais avant : sur une base où l'import Calibre a déjà
  // tourné, la colonne n'existe pas encore quand le schéma initial est rejoué.
  db.exec('CREATE INDEX IF NOT EXISTS idx_documents_text_sig ON documents(text_sig)');
  // Unique : un hash identifie une fiche. Deux fichiers de contenu identique
  // convergent volontairement vers la même fiche (pas un cas à résoudre).
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_content_hash
      ON documents(content_hash) WHERE content_hash IS NOT NULL
  `);
  normalizeLanguages(db);
}

// `manual` n'est pas une origine : c'est une fiche éditée dont l'origine n'est pas
// notée. L'identifiant Calibre suffit à la retrouver. Rien n'écrit cette valeur :
// sans effet sur une base qui ne la contient pas.
function repairOrigins(db) {
  db.exec(`
    UPDATE documents
       SET meta_source = CASE WHEN calibre_id IS NOT NULL THEN 'calibre' ELSE 'native' END,
           edited = 1
     WHERE meta_source = 'manual'
  `);
}

// L'import Calibre a écrit les codes de langue à trois lettres de sa propre base
// (`eng`, `fra`, `slv`). La liste déroulante de l'interface travaille en ISO
// 639-1 à deux lettres : sans cette normalisation, un document importé
// afficherait une langue absente de la liste et la perdrait à la première
// édition. Une valeur non reconnue est mise à NULL plutôt que conservée telle
// quelle — un champ vide se voit dans les filtres, une langue fausse non.
function normalizeLanguages(db) {
  const rows = db.prepare(`
    SELECT DISTINCT language FROM documents WHERE language IS NOT NULL AND length(language) <> 2
  `).all();
  if (!rows.length) return 0;
  const stmt = db.prepare('UPDATE documents SET language = ? WHERE language = ?');
  let changed = 0;
  for (const row of rows) {
    const canonical = normalizeLang(row.language);
    stmt.run(canonical, row.language);
    changed++;
  }
  return changed;
}

// Ordre de préférence du format « principal » — celui qu'on ouvre, qu'on indexe
// et dont on tire la couverture. Prendre le plus gros fichier semblait naturel
// mais se trompe en pratique : sur les cinq documents multi-format de la
// bibliothèque, ça désignait un DOC de 150 Ko plutôt que son PDF, et trois EPUB
// plutôt que leur PDF. Le PDF est le format qui porte la pagination réelle et
// le seul que la chaîne d'extraction sait lire.
const FORMAT_PRIORITY = [
  'PDF', 'EPUB', 'DJVU', 'MOBI', 'AZW3', 'CBR', 'CBZ',
  'DOC', 'DOCX', 'PPT', 'PPTX', 'PS', 'CHM', 'TXT', 'MD',
];

function formatRank(format) {
  const i = FORMAT_PRIORITY.indexOf(String(format || '').toUpperCase());
  return i === -1 ? FORMAT_PRIORITY.length : i;
}

// Recalcule les colonnes dérivées d'un document depuis ses fichiers.
function refreshDerived(db, documentId) {
  const files = db.prepare(`
    SELECT format, file_size, missing FROM document_files WHERE document_id = ?
  `).all(documentId);

  // Un fichier présent passe toujours devant un fichier annoncé mais absent du
  // disque ; à présence égale, l'ordre de préférence, puis la taille.
  files.sort((a, b) => a.missing - b.missing
    || formatRank(a.format) - formatRank(b.format)
    || (b.file_size || 0) - (a.file_size || 0));

  const primary = files[0] || null;
  db.prepare(`
    UPDATE documents
       SET primary_format = @format,
           primary_size = @size,
           file_count = @count,
           missing_count = @missing,
           updated_at = datetime('now')
     WHERE id = @id
  `).run({
    id: documentId,
    format: primary ? primary.format : null,
    size: primary ? primary.file_size : null,
    count: files.length,
    missing: files.filter((f) => f.missing).length,
  });
}

module.exports = {
  ensureDocumentsSchema, refreshDerived, CALIBRE_META_COLUMNS, FORMAT_PRIORITY,
};
