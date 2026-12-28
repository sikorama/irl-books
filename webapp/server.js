'use strict';

const http = require('http');
const https = require('https');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { openDb, DB_PATH, LIBRARY_ROOT } = require('./lib/db.js');
const { buildEpub } = require('./lib/epub.js');
const genres = require('./lib/genres.js');
const { normalizeLang, languageCatalog } = require('./lib/languages.js');
const { lookupIsbn, imageSearchStream, hasGoogleBooksKey, describeGoogleBooksKey } = require('./lib/lookup.js');
const { upgradeCovers, DEFAULT_MIN_WIDTH } = require('./lib/covers.js');
const documents = require('./lib/documents.js');
const fts = require('./lib/docs-fts.js');
const { indexDocuments, findCandidates, indexHealth } = require('./lib/text-index.js');
const { scanNative } = require('./lib/native-scan.js');
const deposit = require('./lib/deposit.js');
const { deleteDocument } = require('./lib/deletion.js');
const { RequestError } = require('./lib/request-error.js');
const { extractFirstPages } = require('./lib/pdf-text.js');
const { findIsbns } = require('./lib/isbn-detect.js');

// Usage: node server.js [--http]
function parseArgs() {
  const args = { forceHttp: false };
  for (const arg of process.argv.slice(2)) {
    if (arg === '--http') args.forceHttp = true;
  }
  return args;
}
const ARGS = parseArgs();

const PORT = process.env.PORT ? Number(process.env.PORT) : 8321;
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_FILE = path.join(__dirname, 'certs', 'cert.pem');
const KEY_FILE = path.join(__dirname, 'certs', 'key.pem');

const db = openDb();
deposit.removePartials(LIBRARY_ROOT);

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function decodeCoverBase64(coverBase64) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/.exec(coverBase64);
  if (m) return { buf: Buffer.from(m[2], 'base64'), mime: m[1] };
  return { buf: Buffer.from(coverBase64, 'base64'), mime: 'image/jpeg' };
}

function rowToBook(row) {
  return {
    uid: `b${row.id}`,
    kind: 'book',
    cover_url: `/api/books/${row.id}/cover?v=${row.cover_rev || 0}`,
    id: row.id,
    library: row.library,
    ident: row.ident,
    isbn: row.isbn,
    title: row.title,
    authors: JSON.parse(row.authors || '[]'),
    publisher: row.publisher,
    publishing_year: row.publishing_year,
    edition: row.edition,
    notes: row.notes,
    own: !!row.own,
    want: !!row.want,
    redd: !!row.redd,
    loaned: !!row.loaned,
    loaned_to: row.loaned_to,
    rating: row.rating,
    tags: JSON.parse(row.tags || '[]'),
    genre: row.genre,
    series: row.series,
    series_index: row.series_index,
    language: row.language,
    has_cover: row.cover !== null,
    cover_rev: row.cover_rev || 0,
    created_at: row.created_at,
  };
}

const BOOK_COLUMNS = `
  id, library, ident, isbn, title, authors, publisher, publishing_year,
  edition, notes, own, want, redd, loaned, loaned_to, rating, tags, genre,
  series, series_index, language, cover, cover_rev, created_at
`;

// Extrait de `listBooks` pour que les statistiques portent sur exactement la même
// sélection que la grille : un seul endroit décide ce que « les titres filtrés »
// veut dire, donc le total affiché en haut de la page de stats est par
// construction le nombre de vignettes de la bibliothèque.
function bookFilter(query) {
  const clauses = [];
  const params = {};

  if (query.q) {
    clauses.push('(title LIKE @q OR authors LIKE @q OR publisher LIKE @q OR isbn LIKE @q OR series LIKE @q OR tags LIKE @q)');
    params.q = `%${query.q}%`;
  }
  if (query.library) {
    clauses.push('library = @library');
    params.library = query.library;
  }
  if (query.genre) {
    if (query.genre === '(aucun)') {
      clauses.push('genre IS NULL');
    } else {
      clauses.push('genre = @genre');
      params.genre = query.genre;
    }
  }
  if (query.loaned === '1' || query.loaned === '0') {
    clauses.push('loaned = @loaned');
    params.loaned = Number(query.loaned);
  }
  if (query.no_cover === '1') {
    clauses.push('cover IS NULL');
  }
  if (query.no_isbn === '1') {
    clauses.push("(isbn IS NULL OR isbn = '')");
  }
  // Reprend un échantillon aléatoire précédent tel quel (mêmes id) : sert à
  // rafraîchir la homepage après une édition sans en retirer un nouveau.
  if (query.ids) {
    const ids = String(query.ids).split(',').map(Number).filter(Number.isInteger);
    clauses.push(ids.length ? `id IN (${ids.map((_, i) => `@id${i}`).join(',')})` : '0');
    ids.forEach((id, i) => { params[`id${i}`] = id; });
  }

  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function listBooks(query) {
  const { where, params } = bookFilter(query);
  const limit = Number(query.limit);
  // La homepage sans filtre demande un tirage aléatoire (`random=1&limit=n`)
  // plutôt que tout le catalogue : on pioche `n` lignes au hasard en SQL, puis on
  // les trie par titre comme le reste — seul l'échantillon change à chaque appel.
  const useRandom = query.random === '1' && Number.isInteger(limit) && limit > 0;
  const sql = useRandom
    ? `SELECT * FROM (SELECT ${BOOK_COLUMNS} FROM books ${where} ORDER BY RANDOM() LIMIT @limit) ORDER BY title COLLATE NOCASE ASC`
    : `SELECT ${BOOK_COLUMNS} FROM books ${where} ORDER BY title COLLATE NOCASE ASC`;
  if (useRandom) params.limit = limit;
  const rows = db.prepare(sql).all(params);
  return rows.map(rowToBook);
}

// Pendant papier de `documents.documentStats`. Le regroupement est fait par
// SQLite : `listBooks` tirerait aussi les couvertures — plusieurs mégaoctets de
// BLOB — pour n'en garder qu'un booléen.
function bookStats(query) {
  const { where, params } = bookFilter(query);
  const groupBy = (expr) => db
    .prepare(`SELECT ${expr} AS k, COUNT(*) AS c FROM books ${where} GROUP BY k`)
    .all(params)
    .map((r) => ({ key: r.k, count: r.c }));

  const totals = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(cover IS NOT NULL) AS with_cover,
           SUM(isbn IS NOT NULL AND isbn != '') AS with_isbn,
           SUM(publishing_year IS NOT NULL) AS with_year,
           SUM(genre IS NOT NULL) AS with_genre,
           SUM(authors IS NOT NULL AND authors != '[]') AS with_author,
           SUM(loaned) AS loaned
    FROM books ${where}
  `).get(params);

  return {
    totals,
    lists: db.prepare(`SELECT authors, tags FROM books ${where}`).all(params),
    year: groupBy('publishing_year'),
    genre: groupBy('genre'),
    room: groupBy('library'),
    publisher: groupBy("NULLIF(TRIM(COALESCE(publisher, '')), '')"),
    language: groupBy("NULLIF(TRIM(COALESCE(language, '')), '')"),
    rating: groupBy('rating'),
  };
}

// Le catalogue réunit les fiches papier et le cloud. Les filtres propres au
// papier (prêt, ISBN manquant) excluent donc le cloud plutôt que de le filtrer
// sur des colonnes qui n'ont pas de sens pour un fichier.
const CLOUD = documents.CLOUD_ROOM;

function wantsBooks(query) {
  return !query.library || query.library !== CLOUD;
}

// Le cloud est une pièce du catalogue, mais il ne s'invite plus de lui-même :
// les 1600 documents numériques noieraient les fiches papier qu'on est en train
// de ranger. Ils entrent sur demande — la bascule ☁️ — ou d'office quand c'est
// la pièce « cloud » qu'on a choisie, puisque alors on ne cherche rien d'autre.
function wantsDocuments(query) {
  if (query.library) return query.library === CLOUD;
  // « prêté » et « sans ISBN » sont des notions de livre physique : les activer
  // veut dire qu'on cherche dans le papier.
  if (query.loaned === '1' || query.loaned === '0') return false;
  if (query.no_isbn === '1') return false;
  return query.cloud === '1';
}

// Les actions groupées reçoivent des `uid` (« b12 », « d34 ») parce qu'une
// sélection peut mêler les deux collections. Les identifiants purement
// numériques sont acceptés et traités comme des livres, pour ne pas casser un
// appel plus ancien.
function splitUids(rawIds) {
  const books = [];
  const docs = [];
  for (const raw of Array.isArray(rawIds) ? rawIds : []) {
    const value = String(raw);
    const m = /^([bd])(\d+)$/.exec(value);
    if (m) {
      (m[1] === 'b' ? books : docs).push(Number(m[2]));
      continue;
    }
    const n = Number(value);
    if (Number.isInteger(n)) books.push(n);
  }
  return { books, documents: docs };
}

function listCatalog(query) {
  const entries = [];
  if (wantsBooks(query)) entries.push(...listBooks(query));
  if (wantsDocuments(query)) {
    entries.push(...documents
      .listDocuments(db, { q: query.q, genre: query.genre, no_cover: query.no_cover })
      .map(documents.toCatalogEntry));
  }
  // Un seul tri sur l'ensemble, sinon les deux collections se retrouveraient
  // empilées l'une après l'autre. `localeCompare` plutôt que le COLLATE NOCASE
  // de SQLite, qui ne connaît que l'ASCII et classerait « Édition » après « Zoo ».
  entries.sort((a, b) => String(a.title).localeCompare(String(b.title), 'fr', { sensitivity: 'base' }));
  return entries;
}

// --- Statistiques ---------------------------------------------------------
//
// Les agrégats portent sur la sélection décrite par les mêmes paramètres que la
// grille, et réunissent les deux collections quand la sélection les contient
// toutes les deux — un catalogue, un total.
//
// Chaque dimension est renvoyée triée et déjà réduite à ce qui est lisible : la
// page ne fait plus que dessiner. Les entrées sans valeur ne sont pas jetées
// mais comptées à part (`unknown`) : « 247 titres sans année » est une
// information sur le catalogue, alors qu'une barre « (vide) » au milieu du
// graphe n'en est pas une.

function mergeCounts(...groups) {
  const merged = new Map();
  let unknown = 0;
  for (const group of groups) {
    for (const { key, count } of group || []) {
      if (key === null || key === undefined || key === '') {
        unknown += count;
        continue;
      }
      merged.set(key, (merged.get(key) || 0) + count);
    }
  }
  return { merged, unknown };
}

function countedList(groups, { sort = 'count', limit = 0, label = (k) => String(k) } = {}) {
  const { merged, unknown } = mergeCounts(...groups);
  let items = [...merged.entries()].map(([key, count]) => ({ key: String(key), label: label(key), count }));
  if (sort === 'key') items.sort((a, b) => String(a.key).localeCompare(String(b.key), 'fr', { numeric: true }));
  else items.sort((a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label), 'fr'));

  // Au-delà d'une dizaine de barres un classement ne se lit plus, et la méthode
  // de dataviz refuse d'inventer des couleurs pour une queue longue : le reste
  // est replié dans un « Autres » explicite, qui garde le total juste.
  let other = 0;
  if (limit && items.length > limit) {
    other = items.slice(limit).reduce((sum, i) => sum + i.count, 0);
    items = items.slice(0, limit);
  }
  return { items, unknown, other, distinct: merged.size };
}

// Auteurs et étiquettes sont des tableaux JSON : une fiche à trois auteurs
// compte pour les trois. Les totaux de ces deux dimensions dépassent donc le
// nombre de titres, ce que la page dit explicitement.
function countJsonLists(rowSets, field) {
  const counts = new Map();
  let none = 0;
  for (const rows of rowSets) {
    for (const row of rows || []) {
      let values;
      try {
        values = JSON.parse(row[field] || '[]');
      } catch {
        values = [];
      }
      if (!Array.isArray(values)) values = [];
      const cleaned = values.map((v) => String(v).trim()).filter(Boolean);
      if (!cleaned.length) {
        none += 1;
        continue;
      }
      for (const value of new Set(cleaned)) counts.set(value, (counts.get(value) || 0) + 1);
    }
  }
  return { counts, none };
}

function jsonListStats(rowSets, field, limit) {
  const { counts, none } = countJsonLists(rowSets, field);
  const group = [...counts.entries()].map(([key, count]) => ({ key, count }));
  const stats = countedList([group], { limit });
  stats.unknown = none;
  stats.distinct = counts.size;
  return stats;
}

function computeStats(query, lang) {
  const books = wantsBooks(query) ? bookStats(query) : null;
  const docs = wantsDocuments(query) ? documents.documentStats(db, query) : null;

  const bookTotals = books ? books.totals : {};
  const docTotals = docs ? docs.totals : {};
  const sum = (field) => Number(bookTotals[field] || 0) + Number(docTotals[field] || 0);

  const genreCatalog = getGenres(lang);
  const genreLabels = new Map(genreCatalog.genres.map((g) => [g.value, g.label]));

  // Le cloud est une pièce du catalogue : il apparaît dans la répartition par
  // pièce comme les autres, avec le nombre de documents sélectionnés.
  const cloudRoom = docTotals.total ? [{ key: CLOUD, count: docTotals.total }] : [];

  return {
    total: sum('total'),
    books: Number(bookTotals.total || 0),
    documents: Number(docTotals.total || 0),
    coverage: {
      with_cover: sum('with_cover'),
      with_isbn: sum('with_isbn'),
      with_year: sum('with_year'),
      with_genre: sum('with_genre'),
      with_author: sum('with_author'),
      loaned: Number(bookTotals.loaned || 0),
    },
    pages: Number(docTotals.pages || 0),
    bytes: Number(docTotals.bytes || 0),
    by_year: countedList([books?.year, docs?.year], { sort: 'key' }),
    by_genre: countedList([books?.genre, docs?.genre], { label: (k) => genreLabels.get(k) || k }),
    by_room: countedList([books?.room, cloudRoom]),
    by_publisher: countedList([books?.publisher, docs?.publisher], { limit: 12 }),
    by_language: countedList([books?.language, docs?.language]),
    by_rating: countedList([books?.rating, docs?.rating], { sort: 'key' }),
    by_format: countedList([docs?.format]),
    by_author: jsonListStats([books?.lists, docs?.lists], 'authors', 12),
    by_tag: jsonListStats([books?.lists, docs?.lists], 'tags', 12),
  };
}

function getLibraries() {
  const rooms = db.prepare('SELECT library, COUNT(*) c FROM books GROUP BY library ORDER BY library COLLATE NOCASE')
    .all()
    .map((r) => ({ name: r.library, count: r.c }));
  const cloudCount = db.prepare('SELECT COUNT(*) c FROM documents').get().c;
  if (cloudCount) rooms.push({ name: CLOUD, count: cloudCount, virtual: true });
  return rooms;
}

// Les compteurs couvrent tout le catalogue, papier et cloud : une seule pièce de
// plus ne doit pas donner deux totaux différents selon la page qu'on regarde. La
// langue ne sert qu'à résoudre l'intitulé affiché — les compteurs, eux, portent
// sur le slug, donc ils ne bougent pas d'une langue à l'autre.
function getGenres(lang) {
  return genres.catalogFor(db, lang);
}

// La classification automatique tourne sur les deux collections : les mots-clés
// anglais ajoutés au catalogue n'auraient sinon aucun effet sur les 826
// documents anglophones du cloud.
//
// Les règles sont compilées une fois pour toute la passe, pas une fois par
// fiche : sur 2789 entrées la différence est franche.
function autoGenre(overwrite, { collections = ['books', 'documents'] } = {}) {
  const rules = genres.compiledRules(db);
  const { matchGenre } = require('./lib/categorize.js');
  const result = { updated: 0, total: 0, by_collection: {} };

  for (const table of collections) {
    const rows = db.prepare(`SELECT id, title, authors, genre FROM ${table}`).all();
    const stmt = db.prepare(`UPDATE ${table} SET genre = ? WHERE id = ?`);
    let updated = 0;
    for (const row of rows) {
      if (row.genre && !overwrite) continue;
      let authors = [];
      try { authors = JSON.parse(row.authors || '[]'); } catch { authors = []; }
      const guessed = matchGenre(rules, { title: row.title, authors });
      if (!guessed || guessed === row.genre) continue;
      stmt.run(guessed, row.id);
      updated++;
    }
    result.by_collection[table] = { updated, total: rows.length };
    result.updated += updated;
    result.total += rows.length;
  }
  return result;
}

function getDuplicates() {
  // Group on ISBN when present, otherwise fall back to the legacy import
  // ident. Catches both old scan duplicates and new manual entries that
  // happen to share an ISBN with something already in the catalog.
  const keyed = db.prepare(`
    SELECT id, library, title, isbn, ident, cover IS NOT NULL AS has_cover,
           COALESCE(NULLIF(isbn, ''), ident) AS dup_key
    FROM books
    WHERE COALESCE(NULLIF(isbn, ''), ident) IS NOT NULL
  `).all();

  const groups = new Map();
  for (const row of keyed) {
    if (!groups.has(row.dup_key)) groups.set(row.dup_key, []);
    groups.get(row.dup_key).push(row);
  }

  const result = [];
  for (const [key, rows] of groups) {
    if (rows.length < 2) continue;
    const titles = new Set(rows.map((r) => String(r.title || '').trim().toLowerCase()));
    result.push({
      key,
      same_title: titles.size === 1,
      entries: rows.map((r) => ({
        id: r.id, library: r.library, title: r.title, isbn: r.isbn, has_cover: !!r.has_cover,
      })),
    });
  }
  // Surface the ambiguous (different-title) groups first.
  result.sort((a, b) => Number(a.same_title) - Number(b.same_title));
  return result;
}

function sanitizeFilename(name) {
  return String(name).replace(/[/\\?%*:|"<>]/g, '').trim().slice(0, 150) || 'book';
}

const EXPORT_DIR = path.join(__dirname, '..', 'calibre-export');

function exportCalibre() {
  const rows = db.prepare(`SELECT ${BOOK_COLUMNS}, cover_mime FROM books ORDER BY title COLLATE NOCASE ASC`).all();

  fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  fs.mkdirSync(EXPORT_DIR, { recursive: true });

  const usedNames = new Set();
  let count = 0;
  for (const row of rows) {
    const book = {
      id: row.id,
      title: row.title,
      authors: JSON.parse(row.authors || '[]'),
      isbn: row.isbn,
      publisher: row.publisher,
      publishing_year: row.publishing_year,
      edition: row.edition,
      notes: row.notes,
      library: row.library,
      tags: JSON.parse(row.tags || '[]'),
      cover: row.cover,
      cover_mime: row.cover_mime,
    };

    const epubBuf = buildEpub(book);
    const baseName = sanitizeFilename(`${book.title} - ${book.authors.join(', ') || 'Unknown author'}`);
    let filename = `${baseName}.epub`;
    let suffix = 2;
    while (usedNames.has(filename)) {
      filename = `${baseName} (${suffix}).epub`;
      suffix++;
    }
    usedNames.add(filename);
    fs.writeFileSync(path.join(EXPORT_DIR, filename), epubBuf);
    count++;
  }

  return { count, path: EXPORT_DIR };
}

// Le ré-upgrade des couvertures dure plusieurs minutes : il tourne en tâche de
// fond et la page interroge son état. Un seul travail à la fois, gardé en
// mémoire après la fin pour que le résultat survive à un rechargement de page.
const COVER_JOB_LOG_MAX = 60;
let coverJob = null;

function startCoverUpgrade({ minWidth, dryRun }) {
  const job = {
    running: true,
    cancelled: false,
    min_width: minWidth,
    dry_run: dryRun,
    total: null,
    processed: 0,
    upgraded: 0,
    unchanged: 0,
    failed: 0,
    current: null,
    log: [],
    source_errors: {},
    error: null,
    finished: false,
  };
  coverJob = job;

  upgradeCovers(db, {
    minWidth,
    dryRun,
    onStart: (total) => { job.total = total; },
    onProgress: (event, totals) => {
      job.processed = totals.processed;
      job.upgraded = totals.upgraded;
      job.unchanged = totals.unchanged;
      job.failed = totals.failed;
      job.current = { id: event.id, title: event.title };
      if (event.status === 'unchanged') return;
      job.log.push({
        id: event.id,
        title: event.title,
        width: event.width,
        new_width: event.new_width,
        status: event.status,
        error: event.error || null,
      });
      if (job.log.length > COVER_JOB_LOG_MAX) job.log.shift();
    },
    shouldStop: () => job.cancelled,
  })
    .then((result) => { job.source_errors = result.source_errors; })
    .catch((e) => { job.error = e.message; })
    .finally(() => {
      job.running = false;
      job.current = null;
      job.finished = true;
    });

  return job;
}

// L'indexation des 1501 PDF dure vingt à quarante minutes : elle tourne en tâche
// de fond et la page interroge son état, exactement comme l'upgrade des
// couvertures. Un seul travail à la fois, conservé en mémoire après la fin pour
// que le résultat survive à un rechargement de page.
const INDEX_JOB_LOG_MAX = 80;
let indexJob = null;
let indexRun = null; // promesse de fin de `indexJob`, jamais rejetée

function startTextIndex({ force, limit }) {
  const job = {
    running: true,
    cancelled: false,
    force,
    total: null,
    processed: 0,
    indexed: 0,
    empty: 0,
    failed: 0,
    truncated: 0,
    chars: 0,
    current: null,
    started_at: new Date().toISOString(),
    log: [],
    error: null,
    finished: false,
  };
  indexJob = job;

  // Lancé sans être attendu : la réponse 202 part immédiatement et le travail se
  // poursuit en tâche de fond. L'extraction passe par `spawn`, donc poppler
  // tourne dans un autre processus et le serveur reste joignable pendant les
  // quarante minutes — c'est ce qui permet de suivre la progression depuis la
  // page pendant que ça travaille.
  indexRun = (async () => {
    try {
      const totals = await indexDocuments(db, {
        root: LIBRARY_ROOT,
        dbPath: DB_PATH,
        force,
        limit,
        onStart: (total) => { job.total = total; },
        onProgress: (event, totals2) => {
          Object.assign(job, {
            processed: totals2.processed,
            indexed: totals2.indexed,
            empty: totals2.empty,
            failed: totals2.failed,
            truncated: totals2.truncated,
            chars: totals2.chars,
            current: { id: event.id, title: event.title },
          });
          if (event.status === 'indexed') return;
          job.log.push({
            id: event.id, title: event.title, status: event.status, error: event.error || null,
          });
          if (job.log.length > INDEX_JOB_LOG_MAX) job.log.shift();
        },
        shouldStop: () => job.cancelled,
      });
      job.remaining = findCandidates(db, { force: false }).length;
      Object.assign(job, totals);
    } catch (e) {
      job.error = e.message;
    } finally {
      job.running = false;
      job.current = null;
      job.finished = true;
    }
  })();

  return job;
}

// Documents déposés en attente d'indexation. La file n'est qu'en mémoire : si le
// serveur s'arrête, ils n'ont pas de `text_indexed_at` et l'indexation suivante
// les reprend comme les autres.
const depositsToIndex = new Set();
let indexingDeposits = false;

async function indexDeposits() {
  if (indexingDeposits) return;
  indexingDeposits = true;
  try {
    while (depositsToIndex.size) {
      if (indexJob && indexJob.running) {
        await indexRun;
        continue;
      }
      const [id] = depositsToIndex;
      depositsToIndex.delete(id);
      try {
        await indexDocuments(db, { root: LIBRARY_ROOT, dbPath: DB_PATH, id });
      } catch (e) {
        console.warn(`[indexation] document ${id} : ${e.message}`);
      }
    }
  } finally {
    indexingDeposits = false;
  }
}

// `setImmediate` : la réponse au dépôt part avant que l'indexation commence.
function indexAfterDeposit(id) {
  depositsToIndex.add(id);
  setImmediate(indexDeposits);
}

// Même protocole que l'indexation plein texte : un travail en tâche de fond,
// suivi par polling, un seul à la fois, conservé en mémoire après la fin.
const SCAN_JOB_LOG_MAX = 80;
let scanJob = null;

function startNativeScan() {
  const job = {
    running: true,
    cancelled: false,
    total: null,
    processed: 0,
    added: 0,
    moved: 0,
    upToDate: 0,
    missing: 0,
    nonPdf: 0,
    extractionFailed: 0,
    current: null,
    started_at: new Date().toISOString(),
    log: [],
    error: null,
    finished: false,
  };
  scanJob = job;

  (async () => {
    try {
      const result = await scanNative(db, {
        root: LIBRARY_ROOT,
        onProgress: (event, stats) => {
          Object.assign(job, {
            total: stats.total,
            processed: stats.processed,
            added: stats.added,
            moved: stats.moved,
            upToDate: stats.upToDate,
            missing: stats.missing,
            nonPdf: stats.nonPdf,
            extractionFailed: stats.extractionFailed,
            current: event.file ? { dir: event.file.dir, file_name: event.file.fileName } : null,
          });
          if (event.status !== 'added' && event.status !== 'moved') return;
          job.log.push({
            status: event.status, dir: event.file.dir, file_name: event.file.fileName,
          });
          if (job.log.length > SCAN_JOB_LOG_MAX) job.log.shift();
        },
        shouldStop: () => job.cancelled,
      });
      job.report = result.report;
      job.stopped = result.stopped;
    } catch (e) {
      job.error = e.message;
    } finally {
      job.running = false;
      job.current = null;
      job.finished = true;
    }
  })();

  return job;
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  rel = rel.split('?')[0];
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': STATIC_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

// --- Collection numérique -------------------------------------------------
//
// Les documents forment une collection à part : corpus disjoint des fiches
// papier, colonnes différentes, filtres différents. Seul le socle (grille,
// recherche, genres) est commun.

// Un livre porte son ISBN sur ses premières pages ; plus loin, ce serait celui
// d'un ouvrage cité.
const ISBN_PAGES = 10;

async function handleDocumentsApi(req, res, url, parts) {
  // GET /api/documents  (in_text=1 pour chercher dans le contenu)
  if (req.method === 'GET' && parts.length === 2) {
    const query = Object.fromEntries(url.searchParams.entries());
    if (query.in_text === '1' && query.q) {
      try {
        return sendJson(res, 200, documents.searchDocumentsText(db, DB_PATH, query.q, query));
      } catch (e) {
        return sendJson(res, 500, { error: `Full-text search failed: ${e.message}` });
      }
    }
    return sendJson(res, 200, documents.listDocuments(db, query));
  }

  // Pilotage de l'indexation : GET l'état, POST pour lancer, POST /cancel pour
  // interrompre. Même protocole que /api/covers/upgrade.
  if (parts.length >= 3 && parts[2] === 'index') {
    if (req.method === 'GET' && parts.length === 3) {
      const state = indexJob || { running: false, finished: false };
      // `pending` seul ne dit pas si l'on repart de zéro ou si l'on reprend :
      // un travail relancé après un redémarrage affiche « 0 / <ce qui reste> »,
      // ce qui se lit comme un retour au début alors que c'est l'inverse. On
      // renvoie donc aussi la taille du corpus indexable et le nombre déjà
      // indexé, pour que la page puisse situer la progression sur l'ensemble.
      let pending = null;
      let health = null;
      try {
        fts.attachFts(db, DB_PATH);
        // Un seul parcours pour tout : le compte restant et la raison de chaque
        // reprise. `indexHealth` sépare « jamais fait » de « index perdu », ce
        // qui est la différence entre reprendre et refaire.
        health = indexHealth(db);
        pending = health.corpus - health.indexed;
      } catch {
        pending = null;
      }
      return sendJson(res, 200, {
        ...state,
        pending,
        corpus: health ? health.corpus : null,
        indexed_total: health ? health.indexed : null,
        index_lost: health ? health.index_lost : null,
        file_changed: health ? health.file_changed : null,
        fts_file: fts.ftsPath(DB_PATH),
      });
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'cancel') {
      if (!indexJob || !indexJob.running) return sendJson(res, 409, { error: 'No indexing in progress.' });
      indexJob.cancelled = true;
      return sendJson(res, 200, indexJob);
    }
    if (req.method === 'POST' && parts.length === 3) {
      if (indexJob && indexJob.running) {
        return sendJson(res, 409, { error: 'An indexing run is already in progress.' });
      }
      let payload = {};
      try {
        const raw = await readBody(req);
        if (raw.length) payload = JSON.parse(raw.toString('utf8'));
      } catch (e) {
        return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
      }
      const limit = Number.isFinite(Number(payload.limit)) && Number(payload.limit) > 0
        ? Math.trunc(Number(payload.limit))
        : Infinity;
      return sendJson(res, 202, startTextIndex({ force: !!payload.force, limit }));
    }
  }

  // Pilotage du scan natif : même protocole que /api/documents/index.
  if (parts.length >= 3 && parts[2] === 'scan') {
    if (req.method === 'GET' && parts.length === 3) {
      return sendJson(res, 200, scanJob || { running: false, finished: false });
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'cancel') {
      if (!scanJob || !scanJob.running) return sendJson(res, 409, { error: 'No scan in progress.' });
      scanJob.cancelled = true;
      return sendJson(res, 200, scanJob);
    }
    if (req.method === 'POST' && parts.length === 3) {
      if (scanJob && scanJob.running) {
        return sendJson(res, 409, { error: 'A scan is already in progress.' });
      }
      return sendJson(res, 202, startNativeScan());
    }
  }

  // POST /api/documents/deposit?name=<nom>  (corps : le PDF brut)
  if (req.method === 'POST' && parts.length === 3 && parts[2] === 'deposit') {
    try {
      const { status, id } = await deposit.depositPdf(db, req, {
        root: LIBRARY_ROOT,
        name: url.searchParams.get('name'),
      });
      if (status !== 'duplicate') indexAfterDeposit(id);
      return sendJson(res, status === 'added' ? 201 : 200, {
        status, document: documents.getDocument(db, id),
      });
    } catch (e) {
      if (!(e instanceof RequestError)) throw e;
      return sendJson(res, e.status, { error: e.message });
    }
  }

  // GET /api/documents/facets
  if (req.method === 'GET' && parts.length === 3 && parts[2] === 'facets') {
    let index = null;
    try {
      fts.attachFts(db, DB_PATH);
      index = { ...fts.stats(db), pending: findCandidates(db, { force: false }).length };
    } catch {
      index = null;
    }
    return sendJson(res, 200, {
      ...documents.getFacets(db),
      library_root: LIBRARY_ROOT,
      deposit_max_bytes: deposit.MAX_BYTES,
      index,
    });
  }

  // POST /api/documents/set-genre
  if (req.method === 'POST' && parts.length === 3 && parts[2] === 'set-genre') {
    let payload;
    try {
      payload = JSON.parse((await readBody(req)).toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const ids = Array.isArray(payload.ids) ? payload.ids.map(Number).filter(Number.isInteger) : [];
    const genre = payload.genre ? String(payload.genre).trim() || null : null;
    if (!ids.length) return sendJson(res, 400, { error: 'No document selected.' });
    const stmt = db.prepare("UPDATE documents SET genre = ?, updated_at = datetime('now') WHERE id = ?");
    for (const id of ids) stmt.run(genre, id);
    return sendJson(res, 200, { ok: true, count: ids.length, updated: ids });
  }

  // GET /api/documents/:id/cover
  if (req.method === 'GET' && parts.length === 4 && parts[3] === 'cover') {
    // Couverture d'un document natif : stockée en base, jamais sur le
    // disque. Elle est statique une fois créée, d'où le cache long.
    const cover = documents.getCoverBlob(db, Number(parts[2]));
    if (cover) {
      res.writeHead(200, {
        'Content-Type': cover.mime,
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      return res.end(cover.blob);
    }
    const abs = documents.coverPath(db, LIBRARY_ROOT, Number(parts[2]));
    if (!abs) {
      // Pas de cover.jpg : la vignette générique. Elle est prise dans `public/`
      // et non dans `db-alexandria/`, que .dockerignore exclut de l'image —
      // sinon les 117 documents sans couverture renverraient un 404 en Docker.
      return fs.readFile(path.join(PUBLIC_DIR, 'nocover.jpg'), (err, data) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
    }
    return documents.sendFile(req, res, abs, {
      contentType: 'image/jpeg',
      filename: 'cover.jpg',
    });
  }

  // GET /api/documents/:id/file[?format=PDF][&download=1]
  if (req.method === 'GET' && parts.length === 4 && parts[3] === 'file') {
    const id = Number(parts[2]);
    const file = documents.filePath(db, LIBRARY_ROOT, id, url.searchParams.get('format'));
    if (!file) return sendJson(res, 404, { error: 'No such file for this document' });
    return documents.sendFile(req, res, file.abs, {
      contentType: documents.FILE_TYPES[file.format],
      filename: file.name,
      download: url.searchParams.get('download') === '1',
    });
  }

  // GET /api/documents/:id/isbn-candidates
  if (req.method === 'GET' && parts.length === 4 && parts[3] === 'isbn-candidates') {
    const file = documents.filePath(db, LIBRARY_ROOT, Number(parts[2]), 'PDF');
    if (!file || !fs.existsSync(file.abs)) {
      return sendJson(res, 404, { error: 'No PDF file to search for an ISBN. Enter it in the ISBN field.' });
    }
    const extracted = await extractFirstPages(file.abs, ISBN_PAGES);
    if (extracted.missingTool) {
      return sendJson(res, 503, { error: 'Cannot read the PDF: poppler-utils is not installed on the server.' });
    }
    // Un PDF illisible n'a pas d'ISBN à proposer, comme un PDF sans texte.
    return sendJson(res, 200, { isbns: extracted.ok ? findIsbns(extracted.text) : [] });
  }

  // GET /api/documents/:id
  if (req.method === 'GET' && parts.length === 3) {
    const doc = documents.getDocument(db, Number(parts[2]));
    if (!doc) return sendJson(res, 404, { error: 'not found' });
    return sendJson(res, 200, doc);
  }

  // PATCH /api/documents/:id
  if (req.method === 'PATCH' && parts.length === 3) {
    let payload;
    try {
      payload = JSON.parse((await readBody(req)).toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const result = documents.updateDocument(db, Number(parts[2]), payload);
    if (!result) return sendJson(res, 404, { error: 'not found' });
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result.document);
  }

  // DELETE /api/documents/:id  (efface aussi le fichier)
  if (req.method === 'DELETE' && parts.length === 3) {
    try {
      deleteDocument(db, Number(parts[2]), { root: LIBRARY_ROOT, dbPath: DB_PATH });
    } catch (e) {
      if (!(e instanceof RequestError)) throw e;
      return sendJson(res, e.status, { error: e.message });
    }
    res.writeHead(204);
    return res.end();
  }

  return sendJson(res, 404, { error: 'Unknown route' });
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]

  if (parts[1] === 'documents') {
    return handleDocumentsApi(req, res, url, parts);
  }

  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'books') {
    const query = Object.fromEntries(url.searchParams.entries());
    return sendJson(res, 200, listCatalog(query));
  }

  // Mêmes paramètres de filtre que /api/books, agrégés au lieu d'être listés.
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'stats') {
    const query = Object.fromEntries(url.searchParams.entries());
    return sendJson(res, 200, computeStats(query, query.lang || 'fr'));
  }

  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'libraries') {
    return sendJson(res, 200, getLibraries());
  }

  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'languages') {
    const lang = url.searchParams.get('lang') || 'fr';
    return sendJson(res, 200, { languages: languageCatalog(lang) });
  }

  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'genres') {
    return sendJson(res, 200, getGenres(url.searchParams.get('lang')));
  }

  // Création d'un genre. Le slug est dérivé de l'intitulé s'il n'est pas fourni,
  // et c'est lui seul qui sera stocké dans les fiches.
  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'genres') {
    let payload;
    try {
      payload = JSON.parse((await readBody(req)).toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const result = genres.createGenre(db, payload);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 201, result.genre);
  }

  // Lecture d'un genre isolé, mots-clés compris.
  if (req.method === 'GET' && parts.length === 3 && parts[1] === 'genres') {
    const genre = genres.getGenre(db, decodeURIComponent(parts[2]));
    if (!genre) return sendJson(res, 404, { error: 'not found' });
    return sendJson(res, 200, genre);
  }

  // Renommage (libellés), mots-clés, position dans l'ordre d'évaluation.
  if (req.method === 'PATCH' && parts.length === 3 && parts[1] === 'genres') {
    let payload;
    try {
      payload = JSON.parse((await readBody(req)).toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const result = genres.updateGenre(db, decodeURIComponent(parts[2]), payload);
    if (!result) return sendJson(res, 404, { error: 'not found' });
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result.genre);
  }

  // Suppression, refusée si des fiches y sont encore rangées.
  if (req.method === 'DELETE' && parts.length === 3 && parts[1] === 'genres') {
    const result = genres.deleteGenre(db, decodeURIComponent(parts[2]));
    if (!result) return sendJson(res, 404, { error: 'not found' });
    if (result.error) return sendJson(res, 409, { error: result.error });
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'POST' && parts.length === 3 && parts[1] === 'books' && parts[2] === 'auto-genre') {
    let payload = {};
    try {
      const raw = await readBody(req);
      if (raw.length) payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const result = autoGenre(!!payload.overwrite, {
      collections: Array.isArray(payload.collections) && payload.collections.length
        ? payload.collections.filter((c) => c === 'books' || c === 'documents')
        : ['books', 'documents'],
    });
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'PATCH' && parts.length === 2 && parts[1] === 'libraries') {
    let payload;
    try {
      const raw = await readBody(req);
      payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const newName = payload.new ? String(payload.new).trim() : '';
    if (!newName) return sendJson(res, 400, { error: 'The new name cannot be empty.' });
    const oldName = payload.old != null ? String(payload.old) : null;
    if (oldName === null) {
      db.prepare('UPDATE books SET library = ? WHERE library IS NULL').run(newName);
    } else {
      db.prepare('UPDATE books SET library = ? WHERE library = ?').run(newName, oldName);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'duplicates') {
    return sendJson(res, 200, getDuplicates());
  }

  if (req.method === 'POST' && parts.length === 3 && parts[1] === 'export' && parts[2] === 'calibre') {
    try {
      const result = exportCalibre();
      return sendJson(res, 200, { ok: true, count: result.count, path: result.path });
    } catch (e) {
      return sendJson(res, 500, { error: `Export failed: ${e.message}` });
    }
  }

  if (parts.length >= 3 && parts[1] === 'covers' && parts[2] === 'upgrade') {
    if (req.method === 'GET' && parts.length === 3) {
      return sendJson(res, 200, coverJob || { running: false, finished: false });
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'cancel') {
      if (!coverJob || !coverJob.running) return sendJson(res, 409, { error: 'No upgrade in progress.' });
      coverJob.cancelled = true;
      return sendJson(res, 200, coverJob);
    }
    if (req.method === 'POST' && parts.length === 3) {
      if (coverJob && coverJob.running) {
        return sendJson(res, 409, { error: 'An upgrade is already running.' });
      }
      let payload = {};
      try {
        const raw = await readBody(req);
        if (raw.length) payload = JSON.parse(raw.toString('utf8'));
      } catch (e) {
        return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
      }
      const minWidth = Number.isFinite(Number(payload.min_width))
        ? Math.min(Math.max(Math.trunc(Number(payload.min_width)), 50), 4000)
        : DEFAULT_MIN_WIDTH;
      return sendJson(res, 202, startCoverUpgrade({ minWidth, dryRun: !!payload.dry_run }));
    }
  }

  // Flux NDJSON : une ligne JSON par évènement, écrite dès qu'elle est connue.
  // La recherche interroge cinq sources dont certaines mettent une vingtaine de
  // secondes ; attendre la plus lente pour tout afficher d'un coup donnait
  // l'impression que rien ne se passait.
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'image-search') {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    const emit = (event) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`${JSON.stringify(event)}\n`);
    };
    try {
      await imageSearchStream({
        title: url.searchParams.get('title'),
        authors: url.searchParams.get('authors'),
        isbn: url.searchParams.get('isbn'),
      }, emit);
    } catch (e) {
      emit({ type: 'source', name: 'search', state: 'error', message: e.message });
      emit({ type: 'done' });
    }
    return res.end();
  }

  if (req.method === 'GET' && parts.length === 3 && parts[1] === 'isbn-lookup') {
    try {
      // Compléter un document ne demande que la notice : ni l'exemplaire papier
      // de même ISBN, qui signale un doublon lors d'un ajout, ni la couverture.
      const metadataOnly = url.searchParams.get('metadata_only') === '1';
      const cleanIsbn = String(parts[2]).replace(/[^0-9Xx]/g, '');
      if (cleanIsbn && !metadataOnly) {
        const existingRow = db.prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE isbn = ?`).get(cleanIsbn);
        if (existingRow) {
          return sendJson(res, 200, { found: true, existing: rowToBook(existingRow) });
        }
      }
      const result = await lookupIsbn(parts[2], { cover: !metadataOnly });
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, 502, { found: false, error: `Lookup failed: ${e.message}` });
    }
  }

  if (req.method === 'GET' && parts.length === 3 && parts[1] === 'books') {
    const id = Number(parts[2]);
    const row = db.prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`).get(id);
    if (!row) return sendJson(res, 404, { error: 'not found' });
    return sendJson(res, 200, rowToBook(row));
  }

  if (req.method === 'GET' && parts.length === 4 && parts[1] === 'books' && parts[3] === 'cover') {
    const id = Number(parts[2]);
    const row = db.prepare('SELECT cover, cover_mime, cover_rev FROM books WHERE id = ?').get(id);
    const rev = row ? (row.cover_rev || 0) : 0;
    // L'URL est la même pour toute la vie du livre alors que l'image change :
    // on ne peut donc pas la déclarer `immutable` sans la versionner. Quand le
    // client épingle la révision (?v=), le cache long est sûr ; sinon on force
    // une revalidation (l'ETag renvoie un 304 tant que rien n'a bougé).
    const etag = `"${id}-${rev}${row && row.cover ? '' : '-none'}"`;
    const pinned = url.searchParams.get('v') === String(rev);
    const cacheControl = pinned
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      return res.end();
    }

    if (!row || !row.cover) {
      return fs.readFile(path.join(__dirname, '..', 'db-alexandria', 'nocover.jpg'), (err, data) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', ETag: etag, 'Cache-Control': 'no-cache' });
        res.end(data);
      });
    }
    res.writeHead(200, {
      'Content-Type': row.cover_mime || 'application/octet-stream',
      ETag: etag,
      'Cache-Control': cacheControl,
    });
    return res.end(row.cover);
  }

  if (req.method === 'PATCH' && parts.length === 4 && parts[1] === 'books' && parts[3] === 'cover') {
    const id = Number(parts[2]);
    const existing = db.prepare('SELECT id FROM books WHERE id = ?').get(id);
    if (!existing) return sendJson(res, 404, { error: 'not found' });

    let payload;
    try {
      const raw = await readBody(req);
      payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    if (!payload.cover_base64) {
      return sendJson(res, 400, { error: 'cover_base64 missing.' });
    }

    let coverBuf;
    let coverMime;
    try {
      const decoded = decodeCoverBase64(payload.cover_base64);
      coverBuf = decoded.buf;
      coverMime = payload.cover_mime || decoded.mime;
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid cover image: ${e.message}` });
    }

    db.prepare('UPDATE books SET cover = ?, cover_mime = ?, cover_rev = cover_rev + 1 WHERE id = ?')
      .run(coverBuf, coverMime, id);
    const { cover_rev: coverRev } = db.prepare('SELECT cover_rev FROM books WHERE id = ?').get(id);
    return sendJson(res, 200, { ok: true, cover_rev: coverRev });
  }

  if (req.method === 'PATCH' && parts.length === 3 && parts[1] === 'books') {
    const id = Number(parts[2]);
    const existing = db.prepare('SELECT id FROM books WHERE id = ?').get(id);
    if (!existing) return sendJson(res, 404, { error: 'not found' });

    let payload;
    try {
      const raw = await readBody(req);
      payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }

    const EDITABLE_FIELDS = [
      'library', 'isbn', 'title', 'publisher', 'publishing_year',
      'edition', 'notes', 'loaned', 'loaned_to', 'genre', 'series',
    ];
    const sets = [];
    const params = { id };
    for (const field of EDITABLE_FIELDS) {
      if (!(field in payload)) continue;
      let value = payload[field];
      if (field === 'library') value = value ? String(value).trim() || null : null;
      if (field === 'genre') value = value ? String(value).trim() || null : null;
      if (field === 'series') value = value ? String(value).trim() || null : null;
      if (field === 'loaned') value = value ? 1 : 0;
      sets.push(`${field} = @${field}`);
      params[field] = value;
    }
    // La langue n'est pas un champ libre : une valeur hors liste (ou un code
    // Calibre à trois lettres) est ramenée au code canonique, et refusée en
    // devenant NULL plutôt qu'en étant stockée telle quelle.
    if ('language' in payload) {
      sets.push('language = @language');
      params.language = normalizeLang(payload.language);
    }
    if ('series_index' in payload) {
      const idx = Number(payload.series_index);
      sets.push('series_index = @series_index');
      params.series_index = Number.isFinite(idx) ? idx : null;
    }
    if ('tags' in payload) {
      const tags = Array.isArray(payload.tags)
        ? payload.tags
        : String(payload.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
      sets.push('tags = @tags');
      params.tags = JSON.stringify(tags);
    }
    if ('authors' in payload) {
      const authors = Array.isArray(payload.authors)
        ? payload.authors
        : String(payload.authors || '').split(',').map((s) => s.trim()).filter(Boolean);
      sets.push('authors = @authors');
      params.authors = JSON.stringify(authors);
    }
    if (sets.length === 0) return sendJson(res, 400, { error: 'No field to update.' });
    if ('title' in payload && !String(payload.title).trim()) {
      return sendJson(res, 400, { error: 'Title cannot be empty.' });
    }

    try {
      db.prepare(`UPDATE books SET ${sets.join(', ')} WHERE id = @id`).run(params);
    } catch {
      return sendJson(res, 400, { error: "Another book in this room already has the same import identifier (duplicate conflict)." });
    }
    const row = db.prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`).get(id);
    return sendJson(res, 200, rowToBook(row));
  }

  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'books') {
    let payload;
    try {
      const raw = await readBody(req);
      payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }

    if (!payload.title || !String(payload.title).trim()) {
      return sendJson(res, 400, { error: 'Title is required.' });
    }

    let coverBuf = null;
    let coverMime = null;
    if (payload.cover_base64) {
      try {
        const decoded = decodeCoverBase64(payload.cover_base64);
        coverBuf = decoded.buf;
        coverMime = payload.cover_mime || decoded.mime;
      } catch (e) {
        return sendJson(res, 400, { error: `Invalid cover image: ${e.message}` });
      }
    }

    const authors = Array.isArray(payload.authors)
      ? payload.authors
      : String(payload.authors || '').split(',').map((s) => s.trim()).filter(Boolean);

    const title = String(payload.title).trim();
    const genre = payload.genre ? String(payload.genre).trim() : genres.guessGenre(db, { title, authors });

    const stmt = db.prepare(`
      INSERT INTO books
        (library, ident, isbn, title, authors, publisher, publishing_year,
         edition, notes, own, want, redd, loaned, loaned_to, rating, tags, genre,
         series, series_index, language, cover, cover_mime)
      VALUES
        (@library, NULL, @isbn, @title, @authors, @publisher, @publishing_year,
         @edition, @notes, @own, @want, @redd, @loaned, @loaned_to, @rating, @tags, @genre,
         @series, @series_index, @language, @cover, @cover_mime)
    `);

    const info = stmt.run({
      library: payload.library || 'Ajouts manuels',
      isbn: payload.isbn || null,
      title,
      authors: JSON.stringify(authors),
      publisher: payload.publisher || null,
      publishing_year: Number.isInteger(payload.publishing_year) ? payload.publishing_year : null,
      edition: payload.edition || null,
      notes: payload.notes || null,
      own: 0,
      want: 0,
      redd: 0,
      loaned: payload.loaned ? 1 : 0,
      loaned_to: payload.loaned_to || null,
      rating: Number.isInteger(payload.rating) ? payload.rating : null,
      tags: JSON.stringify(Array.isArray(payload.tags) ? payload.tags : []),
      genre: genre || null,
      series: payload.series ? String(payload.series).trim() || null : null,
      series_index: Number.isFinite(Number(payload.series_index)) ? Number(payload.series_index) : null,
      language: normalizeLang(payload.language),
      cover: coverBuf,
      cover_mime: coverMime,
    });

    const row = db.prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`).get(info.lastInsertRowid);
    return sendJson(res, 201, rowToBook(row));
  }

  if (req.method === 'POST' && parts.length === 3 && parts[1] === 'books' && parts[2] === 'move') {
    let payload;
    try {
      const raw = await readBody(req);
      payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const { books: ids, documents: docIds } = splitUids(payload.ids);
    const library = payload.library ? String(payload.library).trim() : '';
    if (!ids.length && !docIds.length) return sendJson(res, 400, { error: 'No book selected.' });
    if (!library) return sendJson(res, 400, { error: 'Destination room missing.' });

    const titleStmt = db.prepare('SELECT title FROM books WHERE id = ?');
    const moveStmt = db.prepare('UPDATE books SET library = ? WHERE id = ?');
    const moved = [];
    const failed = [];
    // Un document du cloud n'a pas de place physique : le déplacer vers une
    // pièce n'aurait aucun sens, on le signale au lieu de l'ignorer.
    for (const docId of docIds) {
      const row = db.prepare('SELECT title FROM documents WHERE id = ?').get(docId);
      failed.push({
        id: `d${docId}`,
        title: row ? row.title : null,
        error: 'A cloud document has no physical room.',
      });
    }
    for (const id of ids) {
      try {
        moveStmt.run(library, id);
        moved.push(`b${id}`);
      } catch {
        const row = titleStmt.get(id);
        failed.push({
          id: `b${id}`,
          title: row ? row.title : null,
          error: `Another book in "${library}" already has the same import identifier (duplicate conflict).`,
        });
      }
    }
    return sendJson(res, 200, { ok: true, count: moved.length, moved, failed });
  }

  if (req.method === 'POST' && parts.length === 3 && parts[1] === 'books' && parts[2] === 'set-genre') {
    let payload;
    try {
      const raw = await readBody(req);
      payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      return sendJson(res, 400, { error: `Invalid body: ${e.message}` });
    }
    const { books: ids, documents: docIds } = splitUids(payload.ids);
    const genre = payload.genre ? String(payload.genre).trim() || null : null;
    if (!ids.length && !docIds.length) return sendJson(res, 400, { error: 'No book selected.' });

    // Le genre est une notion commune aux deux collections : elle s'applique
    // indifféremment à une fiche papier et à un document.
    const setGenreStmt = db.prepare('UPDATE books SET genre = ? WHERE id = ?');
    for (const id of ids) setGenreStmt.run(genre, id);
    const setDocGenreStmt = db.prepare("UPDATE documents SET genre = ?, updated_at = datetime('now') WHERE id = ?");
    for (const id of docIds) setDocGenreStmt.run(genre, id);
    return sendJson(res, 200, {
      ok: true,
      count: ids.length + docIds.length,
      updated: [...ids.map((i) => `b${i}`), ...docIds.map((i) => `d${i}`)],
    });
  }

  if (req.method === 'DELETE' && parts.length === 3 && parts[1] === 'books') {
    const id = Number(parts[2]);
    db.prepare('DELETE FROM books WHERE id = ?').run(id);
    res.writeHead(204);
    return res.end();
  }

  sendJson(res, 404, { error: 'Unknown route' });
}

async function requestHandler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: e.message });
  }
}

const hasCert = fs.existsSync(CERT_FILE) && fs.existsSync(KEY_FILE);
const useHttps = hasCert && !ARGS.forceHttp;
const protocol = useHttps ? 'https' : 'http';
const server = useHttps
  ? https.createServer({ cert: fs.readFileSync(CERT_FILE), key: fs.readFileSync(KEY_FILE) }, requestHandler)
  : http.createServer(requestHandler);
// Node coupe par défaut une requête qui n'est pas entièrement reçue en cinq
// minutes : trop court pour un dépôt de 1 Go en Wi-Fi. Le dépôt surveille
// lui-même l'inactivité.
server.requestTimeout = 0;

function localNetworkAddresses() {
  const addrs = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces || []) {
      if (iface.family === 'IPv4' && !iface.internal) addrs.push(iface.address);
    }
  }
  return addrs;
}

server.listen(PORT, () => {
  // Le port réel, pas celui demandé : avec PORT=0, c'est le système qui choisit.
  const { port } = server.address();
  console.log(`IRL-Books: ${protocol}://localhost:${port}`);
  for (const addr of localNetworkAddresses()) {
    console.log(`  reachable on the network: ${protocol}://${addr}:${port}`);
  }
  if (!useHttps) {
    if (ARGS.forceHttp && hasCert) {
      console.log('(HTTPS forced off via --http.)');
    } else {
      console.log('(HTTPS disabled: run `node gen-cert.js` then restart the server to enable it.)');
    }
    console.log('WARNING: running over plain HTTP — camera barcode scanning will not work on phones/other devices (only `localhost` is exempt from the secure-context requirement).');
  }
  console.log(`Google Books: ${describeGoogleBooksKey()}`);
  if (!hasGoogleBooksKey()) {
    console.log('  (keyless requests share an anonymous daily quota that is usually already exhausted — HTTP 429. ISBN lookups still work via the BnF and Open Library; cover search by title is degraded. See README.)');
  }
});
