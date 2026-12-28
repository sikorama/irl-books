'use strict';

// Un document déposé se retrouve par son contenu sans lancer d'indexation.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const {
  startApp, makePdf, pausedTool, sleep, waitUntil,
} = require('./harness.js');

// Identifiants des documents dont le contenu contient `word`.
async function searchText(app, word) {
  const { status, body } = await app.api('GET', `/api/documents?in_text=1&q=${word}`);
  assert.equal(status, 200, JSON.stringify(body));
  return body.map((doc) => doc.id);
}

const waitForText = (app, word) => waitUntil(
  async () => (await searchText(app, word)).length > 0, `« ${word} » trouvé dans le texte`,
);

test('un document déposé se retrouve par un mot de son texte', async (t) => {
  const app = await startApp(t);
  const { body } = await app.deposit('a.pdf', makePdf({ title: 'A', text: 'un ornithorynque' }));
  await waitForText(app, 'ornithorynque');
  assert.deepEqual(await searchText(app, 'ornithorynque'), [body.document.id]);
});

test('la réponse au dépôt n\'attend pas l\'indexation', async (t) => {
  const slow = pausedTool(t, 'pdftotext', { closed: true });
  const app = await startApp(t, { env: slow.env });
  const { status, body } = await app.deposit('a.pdf', makePdf({ title: 'A', text: 'ornithorynque' }));
  assert.equal(status, 201);
  assert.equal(body.document.indexed, false);
  await slow.reached();
  slow.open();
  await waitForText(app, 'ornithorynque');
});

test('un dépôt pendant une indexation est indexé à sa suite', async (t) => {
  const slow = pausedTool(t, 'pdftotext', { closed: true });
  const app = await startApp(t, {
    env: slow.env,
    files: {
      'x.pdf': makePdf({ title: 'X', text: 'xylophone' }),
      'y.pdf': makePdf({ title: 'Y', text: 'yourte' }),
    },
  });
  await app.scan();
  await app.api('POST', '/api/documents/index');
  await slow.reached();

  const { body } = await app.deposit('a.pdf', makePdf({ title: 'A', text: 'ornithorynque' }));
  await sleep(300);
  assert.equal(slow.calls(), 1, 'le dépôt attend la fin de l\'indexation en cours');
  slow.open();

  const job = await app.waitForJob('/api/documents/index');
  assert.deepEqual([job.error, job.total, job.indexed, job.failed], [null, 2, 2, 0]);
  await waitForText(app, 'ornithorynque');
  assert.deepEqual(await searchText(app, 'ornithorynque'), [body.document.id]);
});

test('lancer une indexation juste après un dépôt ne provoque pas d\'erreur', async (t) => {
  const slow = pausedTool(t, 'pdftotext', { closed: true });
  const app = await startApp(t, { env: slow.env });
  const { body } = await app.deposit('a.pdf', makePdf({ title: 'A', text: 'ornithorynque' }));
  await slow.reached();

  const { status } = await app.api('POST', '/api/documents/index');
  assert.equal(status, 202);
  slow.open();

  const job = await app.waitForJob('/api/documents/index');
  assert.deepEqual([job.error, job.failed], [null, 0]);
  await waitForText(app, 'ornithorynque');
  assert.deepEqual(await searchText(app, 'ornithorynque'), [body.document.id]);
  assert.equal((await app.api('GET', '/api/documents/index')).body.pending, 0);
});

test('PDF illisible : le dépôt réussit, l\'échec est sur la fiche', async (t) => {
  const app = await startApp(t);
  const { status, body } = await app.deposit('abîmé.pdf', Buffer.from('%PDF-1.4\nrien de lisible'));
  assert.equal(status, 201);
  const doc = await app.waitForIndexing(body.document.id);
  assert.equal(doc.indexed, false);
  assert.ok(doc.text_error);

  // L'échec ne bloque pas les dépôts suivants.
  await app.deposit('a.pdf', makePdf({ title: 'A', text: 'ornithorynque' }));
  await waitForText(app, 'ornithorynque');
});

test('PDF sans texte : le dépôt réussit, le titre se retrouve', async (t) => {
  const app = await startApp(t);
  const { status, body } = await app.deposit('a.pdf', makePdf({ title: 'Ornithorynque' }));
  assert.equal(status, 201);
  await waitForText(app, 'ornithorynque');
  const doc = (await app.api('GET', `/api/documents/${body.document.id}`)).body;
  assert.deepEqual([doc.indexed, doc.text_error], [true, null]);
});

test('sans poppler, le document déposé reste à indexer', async (t) => {
  const app = await startApp(t, { env: { PATH: '/nonexistent' } });
  assert.equal((await app.deposit('a.pdf', makePdf({ text: 'a' }))).status, 201);
  await waitUntil(() => /\[indexation\]/.test(app.output()), 'échec signalé dans le journal');
  assert.equal((await app.api('GET', '/api/documents/index')).body.pending, 1);
});

test('serveur arrêté avant l\'indexation : la suivante reprend le document', async (t) => {
  const slow = pausedTool(t, 'pdftotext', { closed: true });
  const app = await startApp(t, { env: slow.env });
  await app.deposit('a.pdf', makePdf({ title: 'A', text: 'ornithorynque' }));
  await app.deposit('b.pdf', makePdf({ title: 'B', text: 'babouin' }));
  await slow.reached();

  await app.restart();
  slow.open();

  assert.equal((await app.api('GET', '/api/documents/index')).body.pending, 2);
  await app.api('POST', '/api/documents/index');
  const job = await app.waitForJob('/api/documents/index');
  assert.deepEqual([job.error, job.indexed], [null, 2]);
  assert.equal((await searchText(app, 'ornithorynque')).length, 1);
  assert.equal((await searchText(app, 'babouin')).length, 1);
});

// Supprime un document sans passer par l'API : seul compte ici ce que
// l'indexation fait d'une fiche et d'un fichier qui n'existent plus.
function deleteBehindServer(app, doc) {
  fs.rmSync(path.join(app.library, doc.dir, doc.files[0].file_name));
  const db = new DatabaseSync(path.join(path.dirname(app.library), 'library.db'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('DELETE FROM document_files WHERE document_id = ?').run(doc.id);
    db.prepare('DELETE FROM documents WHERE id = ?').run(doc.id);
  } finally {
    db.close();
  }
}

// La recherche ne montre que les documents ayant une fiche : une entrée orpheline
// ne se voit que dans le nombre de documents de l'index.
const indexSize = async (app) => (await app.api('GET', '/api/documents/facets')).body.index.indexed;

// Le fichier peut disparaître avant que pdftotext l'ouvre (l'extraction échoue)
// ou après (elle réussit, et son texte ne doit pas être écrit).
for (const readFirst of [false, true]) {
  const when = readFirst ? 'après' : 'avant';

  test(`déposés puis supprimés, fichier effacé ${when} sa lecture : absents de l'index`, async (t) => {
    const slow = pausedTool(t, 'pdftotext', { closed: true, readFirst });
    const app = await startApp(t, { env: slow.env });
    const during = (await app.deposit('a.pdf', makePdf({ title: 'A', text: 'ornithorynque' }))).body.document;
    await slow.reached();
    const waiting = (await app.deposit('b.pdf', makePdf({ title: 'B', text: 'babouin' }))).body.document;
    await app.deposit('c.pdf', makePdf({ title: 'C', text: 'cachalot' }));

    deleteBehindServer(app, during);
    deleteBehindServer(app, waiting);
    slow.open();

    await waitForText(app, 'cachalot'); // déposé en dernier, donc indexé en dernier
    assert.equal(await indexSize(app), 1);
    assert.doesNotMatch(app.output(), /\[indexation\]/);
  });

  test(`supprimé pendant une indexation lancée à la main, fichier effacé ${when} sa lecture`, async (t) => {
    const slow = pausedTool(t, 'pdftotext', { closed: true, readFirst });
    const app = await startApp(t, {
      env: slow.env, files: { 'x.pdf': makePdf({ title: 'X', text: 'xylophone' }) },
    });
    await app.scan();
    const [{ id }] = await app.documents();
    const doc = (await app.api('GET', `/api/documents/${id}`)).body;
    await app.api('POST', '/api/documents/index');
    await slow.reached();
    deleteBehindServer(app, doc);
    slow.open();

    const job = await app.waitForJob('/api/documents/index');
    assert.deepEqual([job.error, job.indexed, job.failed, job.log], [null, 0, 0, []]);
    assert.equal(await indexSize(app), 0);
  });
}

test('titre corrigé pendant l\'indexation : c\'est le nouveau qui se retrouve', async (t) => {
  const slow = pausedTool(t, 'pdftotext', { closed: true });
  const app = await startApp(t, { env: slow.env });
  const { id } = (await app.deposit('a.pdf', makePdf({ title: 'Brouillon', text: 'ornithorynque' }))).body.document;
  await slow.reached();
  await app.api('PATCH', `/api/documents/${id}`, { title: 'Monotrèmes' });
  slow.open();

  await waitForText(app, 'ornithorynque');
  assert.deepEqual(await searchText(app, 'monotremes'), [id]);
  assert.deepEqual(await searchText(app, 'brouillon'), []);
});
