'use strict';

// Socle des tests : le vrai serveur dans un processus séparé, avec une base, un
// index et une bibliothèque temporaires. Les tests observent l'application par
// l'API HTTP et par le contenu du dossier `library`. Les modules internes ne
// servent qu'autour : le schéma pour préparer une base (ici), les dimensions d'une
// image reçue (`couverture.test.js`).
//
//   const app = await startApp(t, { files: { 'a.pdf': makePdf({ title: 'A' }) } });
//   await app.scan();
//   await app.deposit('b.pdf', makePdf({ title: 'B' }));
//   const { status, body } = await app.api('GET', '/api/documents');
//
// Le serveur est arrêté et le dossier temporaire effacé à la fin du test `t`,
// même s'il échoue.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { ensureDocumentsSchema, refreshDerived } = require('../lib/docs-db.js');

const SERVER = path.join(__dirname, '..', 'server.js');
const NO_NETWORK = path.join(__dirname, 'no-network.js');
const START_TIMEOUT_MS = 15_000;
const JOB_TIMEOUT_MS = 30_000;

// Filet pour les fins de processus qui sautent les `t.after` (Ctrl-C, délai du
// lanceur de tests) : aucun serveur ne doit survivre aux tests.
const liveChildren = new Set();
process.on('exit', () => {
  for (const child of liveChildren) child.kill('SIGKILL');
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => process.exit(1));
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Attend que `condition`, éventuellement asynchrone, soit vraie. `what` complète
// le message d'échec.
async function waitUntil(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error(`toujours pas : ${what}`);
    await sleep(20);
  }
}

// Remplace un outil de poppler par un script qui attend le feu vert avant de
// lancer le vrai : le travail qui s'en sert s'arrête à un endroit connu. `env` va
// à `startApp`. Options :
//   closed     bloquer dès le départ, sans attendre `close()`
//   only       ne bloquer que sur le fichier de ce nom
//   readFirst  lancer le vrai outil avant l'attente, et rendre son résultat après
function pausedTool(t, tool, { closed = false, only = null, readFirst = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irl-books-outil-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
  const hold = path.join(dir, 'hold');
  const log = path.join(dir, 'log');
  const wait = `echo x >> '${log}'; while [ -e '${hold}' ]; do sleep 0.02; done`;
  const run = `'${real}' "$@"`;
  // `-v` sert au serveur à vérifier, de façon bloquante, que l'outil existe. Le
  // dossier effacé libère aussi le script : il ne survit pas à un test en échec.
  fs.writeFileSync(path.join(dir, tool), `#!/bin/sh
[ "$1" = -v ] && exec ${run}
[ -e '${hold}' ] || exec ${run}
${only ? `case "$* " in *'/${only} '*) ;; *) exec ${run} ;; esac` : ''}
${readFirst ? `${run}; code=$?; ${wait}; exit $code` : `${wait}; exec ${run}`}
`, { mode: 0o755 });

  // Nombre d'appels arrêtés depuis le dernier `close()`.
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').length - 1;
  const paused = {
    env: { PATH: `${dir}${path.delimiter}${process.env.PATH}` },
    calls,
    close() { fs.writeFileSync(log, ''); fs.writeFileSync(hold, ''); },
    open: () => fs.rmSync(hold, { force: true }),
    reached: () => waitUntil(() => calls() > 0, `${tool} lancé`),
  };
  if (closed) paused.close();
  return paused;
}

function launch({ env, preload }) {
  const args = [NO_NETWORK, ...preload].flatMap((file) => ['--require', file]);
  // Enfant direct, sans shell : `child.kill` vise bien le serveur.
  const child = spawn(process.execPath, [...args, SERVER, '--http'], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  liveChildren.add(child);
  const exited = new Promise((resolve) => {
    child.once('exit', () => { liveChildren.delete(child); resolve(); });
  });

  let output = '';
  const url = new Promise((resolve, reject) => {
    const fail = (reason) => reject(new Error(`${reason}\n${output}`));
    const timer = setTimeout(() => fail('le serveur ne démarre pas'), START_TIMEOUT_MS);
    const onData = (chunk) => {
      output += chunk;
      const match = /IRL-Books: http:\/\/localhost:(\d+)\n/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      resolve(`http://localhost:${match[1]}`);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('error', (e) => { clearTimeout(timer); fail(e.message); });
    child.once('exit', () => { clearTimeout(timer); fail('le serveur s\'est arrêté'); });
  });

  return {
    url,
    output: () => output,
    async stop() {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    },
  };
}

// Options :
//   files    { 'chemin/relatif.pdf': Buffer } déposés dans la bibliothèque
//   seed     (db) => void, prépare la base avant le démarrage (cf. seedDocument)
//   env      variables ajoutées ou remplacées (ex. PATH, pour se passer de poppler)
//   preload  chemins absolus de modules chargés dans le serveur avant son code
async function startApp(t, { files = {}, seed = null, env = {}, preload = [] } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'irl-books-test-'));
  let server = null;
  t.after(async () => {
    if (server) await server.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const library = path.join(tmp, 'library');
  const dbPath = path.join(tmp, 'library.db');
  fs.mkdirSync(library);

  // Environnement minimal, pour que la configuration de la machine (base réelle,
  // clé Google Books…) n'atteigne jamais le serveur de test. PORT=0 : le système
  // attribue un port libre, sans course entre fichiers de test parallèles.
  const serverEnv = {
    PATH: process.env.PATH,
    HOME: tmp,
    PORT: '0',
    LIBRARY_ROOT: library,
    LIBRARY_DB: dbPath,
    DOCS_FTS_DB: path.join(tmp, 'docs-fts.db'),
    ...env,
  };

  const app = {
    url: null,
    library,

    // Écrit un fichier de la bibliothèque et renvoie son chemin absolu.
    writeFile(relPath, content) {
      const abs = path.join(library, relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      return abs;
    },

    // Requête JSON. `body` vaut null si la réponse n'est pas du JSON.
    async api(method, route, payload) {
      const res = await fetch(app.url + route, {
        method,
        ...(payload === undefined ? {} : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      });
      const text = await res.text();
      let body = null;
      try { body = JSON.parse(text); } catch { /* réponse non JSON */ }
      return { status: res.status, body };
    },

    // Dépose un PDF. `body` : Buffer ou flux ; `headers` remplace le type.
    async deposit(name, body, { headers = { 'Content-Type': 'application/pdf' } } = {}) {
      const res = await fetch(`${app.url}/api/documents/deposit?name=${encodeURIComponent(name)}`, {
        method: 'POST', headers, body, duplex: 'half',
      });
      return { status: res.status, body: await res.json() };
    },

    // Chemins relatifs de tous les fichiers de la bibliothèque, cachés compris.
    libraryFiles() {
      return fs.readdirSync(library, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(library, path.join(entry.parentPath, entry.name)))
        .sort();
    },

    async documents() {
      return (await app.api('GET', '/api/documents')).body;
    },

    // Lance un scan et renvoie son état final. Une erreur du scan est dans
    // `error` : c'est au test de la vérifier.
    async scan() {
      const { status, body } = await app.api('POST', '/api/documents/scan');
      if (status !== 202) throw new Error(`scan refusé (${status}) : ${JSON.stringify(body)}`);
      return app.waitForJob('/api/documents/scan');
    },

    // Attend la fin d'un travail de fond suivi par `route` (scan, indexation).
    async waitForJob(route) {
      const deadline = Date.now() + JOB_TIMEOUT_MS;
      for (;;) {
        const { body } = await app.api('GET', route);
        if (body.finished) return body;
        if (Date.now() > deadline) throw new Error(`${route} ne se termine pas : ${JSON.stringify(body)}`);
        await sleep(20);
      }
    },

    // Attend la fin de l'indexation automatique d'un document déposé, réussie ou
    // non, et renvoie sa fiche, qui ne bougera plus d'elle-même.
    async waitForIndexing(id) {
      const deadline = Date.now() + JOB_TIMEOUT_MS;
      for (;;) {
        const { body } = await app.api('GET', `/api/documents/${id}`);
        if (body.indexed || body.text_error) return body;
        if (Date.now() > deadline) throw new Error(`document ${id} toujours pas indexé`);
        await sleep(20);
      }
    },

    async stop() {
      if (server) await server.stop();
      server = null;
    },

    async start() {
      server = launch({ env: serverEnv, preload });
      app.url = await server.url;
    },

    // Redémarre sur la même base et la même bibliothèque.
    async restart() {
      await app.stop();
      await app.start();
    },

    // Sortie du serveur en cours, pour comprendre un échec.
    output: () => (server ? server.output() : ''),
  };

  for (const [relPath, content] of Object.entries(files)) app.writeFile(relPath, content);
  if (seed) {
    const db = new DatabaseSync(dbPath);
    try {
      ensureDocumentsSchema(db);
      seed(db);
    } finally {
      db.close();
    }
  }
  await app.start();
  return app;
}

// Insère une fiche et ses fichiers dans une base en préparation (option `seed`).
// `fields` : colonnes de `documents` ; `files` : colonnes de `document_files`.
function seedDocument(db, fields, files = []) {
  const insert = (table, row) => {
    const names = Object.keys(row);
    return Number(db.prepare(`
      INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((n) => `@${n}`).join(', ')})
    `).run(row).lastInsertRowid);
  };
  const id = insert('documents', { authors: '[]', tags: '[]', ...fields });
  for (const file of files) insert('document_files', { format: 'PDF', ...file, document_id: id });
  refreshDerived(db, id);
  return id;
}

// Petit PDF valide. `text` : une chaîne (page 1) ou un tableau, une entrée par
// page ; les sauts de ligne sont respectés. `pages` complète avec des pages
// vides. `size` : [largeur, hauteur] des pages en points, A4 par défaut. Le texte
// des pages est limité au latin-1, les métadonnées non.
function makePdf({ text = '', pages = 1, size = [595, 842], title, author, subject, keywords } = {}) {
  const texts = Array.isArray(text) ? [...text] : [text];
  while (texts.length < pages) texts.push('');

  const literal = (s) => `(${s.replace(/[\\()]/g, '\\$&')})`;
  // UTF-16BE avec marque d'ordre : la forme prévue par PDF pour tout l'Unicode.
  const infoString = (s) => `<FEFF${Buffer.from(s, 'utf16le').swap16().toString('hex')}>`;

  const objects = [];
  const add = (body) => objects.push(body); // renvoie le numéro d'objet, à partir de 1
  const catalog = add('<< /Type /Catalog /Pages 2 0 R >>');
  add(null); // l'arbre des pages, complété quand leurs numéros sont connus
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = texts.map((pageText) => {
    const lines = pageText.split('\n').map((line) => `${literal(line)} Tj T*`).join('\n');
    const stream = `BT /F1 12 Tf 14 TL 50 740 Td\n${lines}\nET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.join(' ')}] /Contents ${content} 0 R`
      + ` /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
  });
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`;
  const info = add(`<< ${Object.entries({
    Title: title, Author: author, Subject: subject, Keywords: keywords,
  }).filter(([, v]) => v !== undefined).map(([k, v]) => `/${k} ${infoString(v)}`).join(' ')} >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\n`;
  pdf += `startxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

module.exports = {
  startApp, seedDocument, makePdf, pausedTool, sleep, waitUntil,
};
