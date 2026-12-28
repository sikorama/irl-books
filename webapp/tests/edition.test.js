'use strict';

// Éditer une fiche puis scanner : ni erreur, ni doublon, ni correction perdue.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, seedDocument, makePdf } = require('./harness.js');

async function edit(app, id, patch) {
  const { status, body } = await app.api('PATCH', `/api/documents/${id}`, patch);
  assert.equal(status, 200, JSON.stringify(body));
  return body;
}

test('une fiche native éditée survit au scan', async (t) => {
  const app = await startApp(t, {
    files: { 'notes/a.pdf': makePdf({ title: 'Titre du PDF', author: 'Zoé', text: 'a', pages: 2 }) },
  });
  assert.equal((await app.scan()).added, 1);
  const [doc] = await app.documents();
  assert.equal(doc.title, 'Titre du PDF');
  assert.deepEqual(doc.authors, ['Zoé']);
  assert.equal(doc.pages, 2);

  await edit(app, doc.id, { title: 'Titre corrigé' });
  const job = await app.scan();

  assert.equal(job.error, null);
  assert.equal(job.added, 0);
  assert.deepEqual((await app.documents()).map((d) => [d.id, d.title]), [[doc.id, 'Titre corrigé']]);
});

test('deux documents natifs du même dossier peuvent être édités', async (t) => {
  const app = await startApp(t, {
    files: {
      'notes/a.pdf': makePdf({ title: 'A', text: 'a' }),
      'notes/b.pdf': makePdf({ title: 'B', text: 'b' }),
    },
  });
  await app.scan();
  const [a, b] = await app.documents();

  await edit(app, a.id, { title: 'A corrigé' });
  await edit(app, b.id, { title: 'B corrigé' });

  const job = await app.scan();
  assert.equal(job.error, null);
  assert.deepEqual((await app.documents()).map((d) => d.title), ['A corrigé', 'B corrigé']);
});

test('une fiche Calibre éditée n\'est pas cataloguée une seconde fois par le scan', async (t) => {
  const dir = 'Auteur/Livre (7)';
  const pdf = makePdf({ title: 'Livre', text: 'livre' });
  const app = await startApp(t, {
    files: { [`${dir}/Livre - Auteur.pdf`]: pdf },
    seed: (db) => seedDocument(db, {
      calibre_id: 7, dir, title: 'Livre', meta_source: 'calibre',
    }, [{ file_name: 'Livre - Auteur.pdf', file_size: pdf.length }]),
  });
  const [doc] = await app.documents();

  await edit(app, doc.id, { title: 'Livre corrigé' });
  const job = await app.scan();

  assert.equal(job.error, null);
  assert.equal(job.added, 0);
  assert.deepEqual((await app.documents()).map((d) => [d.id, d.title]), [[doc.id, 'Livre corrigé']]);
});

test('une fiche native éditée suit son fichier renommé', async (t) => {
  const app = await startApp(t, { files: { 'avant.pdf': makePdf({ title: 'T', text: 't' }) } });
  await app.scan();
  const [doc] = await app.documents();
  await edit(app, doc.id, { title: 'T corrigé' });

  fs.mkdirSync(path.join(app.library, 'rangé'));
  fs.renameSync(path.join(app.library, 'avant.pdf'), path.join(app.library, 'rangé/après.pdf'));
  const job = await app.scan();

  assert.equal(job.error, null);
  assert.equal(job.moved, 1);
  assert.equal((await app.documents()).length, 1);
  const { body } = await app.api('GET', `/api/documents/${doc.id}`);
  assert.equal(body.title, 'T corrigé');
  assert.equal(body.dir, 'rangé');
  assert.deepEqual(body.files.map((f) => [f.file_name, f.missing]), [['après.pdf', false]]);
});

test('l\'API expose l\'origine, inchangée par une édition, et le marqueur d\'édition', async (t) => {
  const app = await startApp(t, {
    files: { 'a.pdf': makePdf({ title: 'A' }) },
    seed: (db) => seedDocument(db, {
      calibre_id: 7, dir: 'Auteur/Livre (7)', title: 'Livre', meta_source: 'calibre',
    }),
  });
  await app.scan();
  const state = async () => (await app.documents()).map((d) => [d.title, d.meta_source, d.edited]);
  assert.deepEqual(await state(), [['A', 'native', false], ['Livre', 'calibre', false]]);

  for (const { id } of await app.documents()) {
    const edited = await edit(app, id, { notes: 'relu' });
    assert.equal(edited.edited, true);
  }
  assert.deepEqual(await state(), [['A', 'native', true], ['Livre', 'calibre', true]]);
});
