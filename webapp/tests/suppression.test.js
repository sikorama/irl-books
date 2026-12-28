'use strict';

// Supprimer un document déposé : le fichier, la fiche et l'entrée d'index
// disparaissent, et rien d'autre n'est jamais effacé.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startApp, seedDocument, makePdf } = require('./harness.js');

const remove = (app, id) => app.api('DELETE', `/api/documents/${id}`);
const record = (app, id) => app.api('GET', `/api/documents/${id}`);
const titles = async (app) => (await app.documents()).map((d) => d.title);

async function depositDoc(app, name, options) {
  const { status, body } = await app.deposit(name, makePdf(options));
  assert.equal(status, 201, JSON.stringify(body));
  return body.document;
}

async function index(app) {
  const { status } = await app.api('POST', '/api/documents/index', {});
  assert.equal(status, 202);
  return app.waitForJob('/api/documents/index');
}

const indexedCount = async (app) => (await app.api('GET', '/api/documents/facets')).body.index.indexed;

const search = async (app, word) => (
  await app.api('GET', `/api/documents?in_text=1&q=${word}`)
).body.map((d) => d.title);

// La fiche annonce que la suppression est refusée, et l'API la refuse sans
// toucher à rien.
async function assertProtected(app, id) {
  const files = app.libraryFiles();
  const before = await record(app, id);
  assert.equal(before.body.deletable, false);
  const { status, body } = await remove(app, id);
  assert.equal(status, 403, JSON.stringify(body));
  assert.match(body.error, /upload folder/i);
  assert.deepEqual(app.libraryFiles(), files);
  assert.deepEqual((await record(app, id)).body, before.body);
}

test('supprimer un document déposé efface le fichier, la fiche et l\'entrée d\'index', async (t) => {
  const app = await startApp(t);
  const doc = await depositDoc(app, 'a.pdf', { title: 'A', text: 'ornithorynque' });
  await depositDoc(app, 'b.pdf', { title: 'B', text: 'ornithorynque' });
  await index(app);
  assert.deepEqual((await search(app, 'ornithorynque')).sort(), ['A', 'B']);
  assert.equal(doc.deletable, true);
  // Une édition répond par la fiche entière : elle ne doit pas perdre le bouton.
  assert.equal((await app.api('PATCH', `/api/documents/${doc.id}`, { notes: 'x' })).body.deletable, true);
  await app.restart(); // l'index n'est plus ouvert : il faut quand même le nettoyer

  assert.equal((await remove(app, doc.id)).status, 204);

  assert.deepEqual(app.libraryFiles(), ['Uploads/b.pdf']);
  assert.equal((await record(app, doc.id)).status, 404);
  assert.deepEqual(await search(app, 'ornithorynque'), ['B']);
  assert.equal(await indexedCount(app), 1);
  const job = await app.scan();
  assert.deepEqual([job.error, job.added, job.missing], [null, 0, 0]);
  assert.deepEqual(await titles(app), ['B']);
  assert.equal((await remove(app, doc.id)).status, 404);
});

test('un document supprimé peut être déposé de nouveau', async (t) => {
  const app = await startApp(t);
  const doc = await depositDoc(app, 'a.pdf', { title: 'A', text: 'a' });
  await remove(app, doc.id);
  const again = await depositDoc(app, 'a.pdf', { title: 'A', text: 'a' });
  assert.notEqual(again.id, doc.id);
  assert.deepEqual(app.libraryFiles(), ['Uploads/a.pdf']);
});

test('un fichier rangé dans un sous-dossier du dossier de dépôt peut être supprimé', async (t) => {
  const app = await startApp(t, { files: { 'Uploads/thèse/2024/a.pdf': makePdf({ title: 'A', text: 'a' }) } });
  await app.scan();
  const [{ id }] = await app.documents();
  assert.equal((await record(app, id)).body.deletable, true);
  assert.equal((await remove(app, id)).status, 204);
  assert.deepEqual(app.libraryFiles(), []);
});

test('hors du dossier de dépôt, rien n\'est supprimé', async (t) => {
  const app = await startApp(t, {
    files: {
      'notes/a.pdf': makePdf({ title: 'Notes', text: 'a' }),
      'racine.pdf': makePdf({ title: 'Racine', text: 'r' }),
      'Uploads2/b.pdf': makePdf({ title: 'Voisin', text: 'b' }),
    },
  });
  await app.scan();
  const docs = await app.documents();
  assert.equal(docs.length, 3);
  for (const { id } of docs) await assertProtected(app, id);
});

test('une fiche Calibre n\'est pas supprimée, même dans le dossier de dépôt', async (t) => {
  const pdf = makePdf({ text: 'a' });
  let id;
  const app = await startApp(t, {
    files: { 'Uploads/livre/a.pdf': pdf },
    seed: (db) => {
      id = seedDocument(db, {
        calibre_id: 1, dir: 'Uploads/livre', title: 'Calibre', meta_source: 'calibre',
      }, [{ file_name: 'a.pdf', file_size: pdf.length }]);
    },
  });
  await assertProtected(app, id);
});

test('ni « .. » ni un lien symbolique ne font sortir du dossier de dépôt', async (t) => {
  const pdf = makePdf({ text: 'a' });
  const ids = [];
  const app = await startApp(t, {
    files: { 'notes/a.pdf': pdf, 'Uploads/dedans.pdf': pdf },
    seed: (db) => {
      const add = (dir, fileName) => ids.push(seedDocument(db, {
        dir, title: `${dir}/${fileName}`, meta_source: 'native',
      }, [{ file_name: fileName, file_size: pdf.length }]));
      add('Uploads/../notes', 'a.pdf');
      add('Uploads', '../notes/a.pdf');
      add('Uploads/lien', 'a.pdf');
      add('Uploads/lien', 'absent.pdf');
      add('Uploads', 'lien.pdf');
    },
  });
  fs.symlinkSync(path.join(app.library, 'notes'), path.join(app.library, 'Uploads/lien'));
  fs.symlinkSync(path.join(app.library, 'notes/a.pdf'), path.join(app.library, 'Uploads/lien.pdf'));

  for (const id of ids) await assertProtected(app, id);
  assert.ok(fs.lstatSync(path.join(app.library, 'Uploads/lien.pdf')).isSymbolicLink());
});

test('un dossier de dépôt qui est lui-même un lien reste utilisable', async (t) => {
  const app = await startApp(t, { files: { 'ailleurs/.garde': '' } });
  fs.symlinkSync(path.join(app.library, 'ailleurs'), path.join(app.library, 'Uploads'));
  const doc = await depositDoc(app, 'a.pdf', { text: 'a' });
  assert.equal(doc.deletable, true);
  assert.equal((await remove(app, doc.id)).status, 204);
  assert.deepEqual(fs.readdirSync(path.join(app.library, 'ailleurs')), ['.garde']);
});

test('fichier déjà absent du disque : la fiche est supprimée', async (t) => {
  const app = await startApp(t, { files: { 'Uploads/sous/b.pdf': makePdf({ title: 'B', text: 'b' }) } });
  await app.scan();
  await depositDoc(app, 'a.pdf', { title: 'A', text: 'a' });
  fs.unlinkSync(path.join(app.library, 'Uploads/a.pdf'));
  fs.rmSync(path.join(app.library, 'Uploads/sous'), { recursive: true });

  for (const { id } of await app.documents()) {
    assert.equal((await record(app, id)).body.deletable, true);
    assert.equal((await remove(app, id)).status, 204);
  }
  assert.deepEqual(await app.documents(), []);
});

test('bibliothèque absente (volume non monté) : la fiche est gardée', async (t) => {
  const app = await startApp(t);
  const doc = await depositDoc(app, 'a.pdf', { title: 'A', text: 'a' });
  fs.renameSync(app.library, `${app.library}-démontée`);
  assert.equal((await remove(app, doc.id)).status, 403);
  assert.deepEqual(await titles(app), ['A']);
});

test('si le fichier ne peut pas être effacé, la fiche est gardée', {
  skip: process.getuid() === 0 && 'root écrit partout',
}, async (t) => {
  const app = await startApp(t);
  const doc = await depositDoc(app, 'a.pdf', { title: 'A', text: 'ornithorynque' });
  await index(app);
  const before = (await record(app, doc.id)).body;
  const uploads = path.join(app.library, 'Uploads');
  fs.chmodSync(uploads, 0o555);
  const { status, body } = await remove(app, doc.id);
  fs.chmodSync(uploads, 0o755); // avant toute assertion : le ménage du test en a besoin

  assert.equal(status, 500);
  assert.match(body.error, /could not be deleted/i);
  assert.deepEqual(app.libraryFiles(), ['Uploads/a.pdf']);
  assert.deepEqual((await record(app, doc.id)).body, before);
  assert.deepEqual(await search(app, 'ornithorynque'), ['A']);
});

// Le nom d'un fichier disparu est libre : un autre PDF peut l'avoir repris.
test('supprimer une fiche dont le fichier a disparu épargne celui qui a repris son nom', async (t) => {
  const app = await startApp(t);
  const old = await depositDoc(app, 'a.pdf', { title: 'Ancien', text: 'a' });
  fs.unlinkSync(path.join(app.library, 'Uploads/a.pdf'));
  const recent = await depositDoc(app, 'a.pdf', { title: 'Nouveau', text: 'un texte plus long' });

  assert.equal((await remove(app, old.id)).status, 204);
  assert.deepEqual(app.libraryFiles(), ['Uploads/a.pdf']);
  assert.deepEqual(await titles(app), ['Nouveau']);

  assert.equal((await remove(app, recent.id)).status, 204);
  assert.deepEqual(app.libraryFiles(), []);
});

// --- Pendant un scan ou une indexation ---------------------------------------

// Remplace un outil de poppler par un script qui attend le feu vert avant de
// lancer le vrai : le travail de fond est arrêté à un endroit connu le temps de
// supprimer. `env` va à `startApp`.
function pausedTool(t, tool) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irl-books-outil-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = execFileSync('which', [tool], { encoding: 'utf8' }).trim();
  const closed = path.join(dir, 'closed');
  const waiting = path.join(dir, 'waiting');
  // `-v` sert au serveur à vérifier, de façon bloquante, que l'outil existe. Le
  // dossier effacé libère aussi le script : il ne survit pas à un test en échec.
  fs.writeFileSync(path.join(dir, tool), `#!/bin/sh
if [ "$1" != "-v" ] && [ -e '${closed}' ]; then
  : > '${waiting}'
  while [ -e '${closed}' ]; do sleep 0.02; done
fi
exec '${real}' "$@"
`, { mode: 0o755 });
  return {
    env: { PATH: `${dir}:${process.env.PATH}` },
    close: () => fs.writeFileSync(closed, ''),
    open: () => fs.rmSync(closed),
    async reached() {
      const deadline = Date.now() + 10_000;
      while (!fs.existsSync(waiting)) {
        if (Date.now() > deadline) throw new Error(`${tool} n'a pas été lancé`);
        await new Promise((resolve) => { setTimeout(resolve, 20); });
      }
    },
  };
}

// Lance le travail de fond `route`, exécute `during` pendant que l'outil est
// arrêté, puis renvoie l'état final.
async function duringJob(app, tool, route, during) {
  tool.close();
  assert.equal((await app.api('POST', route, {})).status, 202);
  await tool.reached();
  await during();
  tool.open();
  return app.waitForJob(route);
}

// Bibliothèque déjà cataloguée, par un scan et non par des dépôts : ceux-ci
// lancent une indexation, qui se servirait aussi de l'outil arrêté. Renvoie les
// fiches par titre.
async function startCatalogued(t, tool, files) {
  const app = await startApp(t, { env: tool.env, files });
  assert.equal((await app.scan()).added, Object.keys(files).length);
  return { app, docs: Object.fromEntries((await app.documents()).map((d) => [d.title, d])) };
}

const age = (app, relPath) => fs.utimesSync(path.join(app.library, relPath), 1e9, 1e9);

test('document supprimé pendant un scan, avant que son fichier soit relu', async (t) => {
  const tool = pausedTool(t, 'pdfinfo');
  const { app, docs } = await startCatalogued(t, tool, {
    'Uploads/a.pdf': makePdf({ title: 'A', text: 'a' }),
    'Uploads/z.pdf': makePdf({ title: 'Gardé', text: 'z' }),
  });
  age(app, 'Uploads/a.pdf'); // date changée : le scan voudra relire le contenu
  app.writeFile('Lent/n.pdf', makePdf({ title: 'Nouveau', text: 'n' })); // lu avant Uploads/

  const job = await duringJob(app, tool, '/api/documents/scan', async () => {
    assert.equal((await remove(app, docs.A.id)).status, 204);
  });

  assert.equal(job.error, null);
  assert.deepEqual([job.added, job.moved, job.missing], [1, 0, 0]);
  assert.deepEqual((await titles(app)).sort(), ['Gardé', 'Nouveau']);
  assert.equal((await record(app, docs['Gardé'].id)).body.missing_count, 0);
});

test('document supprimé pendant que le scan lit la nouvelle version de son fichier', async (t) => {
  const tool = pausedTool(t, 'pdfinfo');
  const { app, docs } = await startCatalogued(t, tool, {
    'Uploads/a.pdf': makePdf({ title: 'A', text: 'a' }),
  });
  app.writeFile('Uploads/a.pdf', makePdf({ title: 'A bis', text: 'une autre version' }));

  const job = await duringJob(app, tool, '/api/documents/scan', async () => {
    assert.equal((await remove(app, docs.A.id)).status, 204);
  });

  assert.deepEqual([job.error, job.added, job.missing, job.extractionFailed], [null, 0, 0, 0]);
  assert.deepEqual(await app.documents(), []);
});

test('document supprimé pendant un scan : sa copie rangée ailleurs est cataloguée', async (t) => {
  const tool = pausedTool(t, 'pdfinfo');
  const { app, docs } = await startCatalogued(t, tool, {
    'Uploads/a.pdf': makePdf({ title: 'A', text: 'a' }),
  });
  app.writeFile('Lent/n.pdf', makePdf({ title: 'Nouveau', text: 'n' }));
  app.writeFile('notes/copie.pdf', makePdf({ title: 'A', text: 'a' }));

  const job = await duringJob(app, tool, '/api/documents/scan', async () => {
    assert.equal((await remove(app, docs.A.id)).status, 204);
  });

  assert.deepEqual([job.error, job.added, job.moved], [null, 2, 0]);
  assert.deepEqual(app.libraryFiles(), ['Lent/n.pdf', 'notes/copie.pdf']);
  assert.deepEqual((await titles(app)).sort(), ['A', 'Nouveau']);
});

test('documents supprimés pendant une indexation, en cours de lecture ou en attente', async (t) => {
  const tool = pausedTool(t, 'pdftotext');
  const { app, docs } = await startCatalogued(t, tool, {
    'Uploads/a.pdf': makePdf({ title: 'En cours', text: 'ornithorynque' }),
    'Uploads/b.pdf': makePdf({ title: 'En attente', text: 'ornithorynque' }),
    'Uploads/c.pdf': makePdf({ title: 'Gardé', text: 'ornithorynque' }),
  });

  const job = await duringJob(app, tool, '/api/documents/index', async () => {
    assert.equal((await remove(app, docs['En cours'].id)).status, 204);
    assert.equal((await remove(app, docs['En attente'].id)).status, 204);
  });

  assert.deepEqual([job.error, job.failed, job.indexed, job.processed], [null, 0, 1, 3]);
  // Le journal liste les anomalies : une suppression voulue n'en est pas une.
  assert.deepEqual(job.log.filter((e) => e.title !== 'Gardé'), []);
  assert.equal(await indexedCount(app), 1);
  assert.deepEqual(await search(app, 'ornithorynque'), ['Gardé']);
  assert.deepEqual(await titles(app), ['Gardé']);
});
