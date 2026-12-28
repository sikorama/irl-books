'use strict';

// Déposer un PDF dont le contenu est déjà catalogué : par Calibre, ou par une
// fiche native dont le fichier a disparu du disque.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, seedDocument, makePdf } = require('./harness.js');

const CALIBRE_DIR = 'Auteur/Livre (7)';
const CALIBRE_FILE = `${CALIBRE_DIR}/Livre - Auteur.pdf`;

// Bibliothèque avec une fiche Calibre pour `pdf`. `onDisk: false` : le fichier a
// disparu depuis l'import, sans que la base le sache.
function startWithCalibre(t, pdf, { onDisk = true } = {}) {
  return startApp(t, {
    files: onDisk ? { [CALIBRE_FILE]: pdf } : {},
    seed: (db) => seedDocument(db, {
      calibre_id: 7, dir: CALIBRE_DIR, title: 'Livre', meta_source: 'calibre',
    }, [{ file_name: path.basename(CALIBRE_FILE), file_size: pdf.length }]),
  });
}

test('un PDF déjà présent via Calibre ouvre sa fiche et n\'est pas ajouté', async (t) => {
  const pdf = makePdf({ title: 'Livre', text: 'livre' });
  const app = await startWithCalibre(t, pdf);
  const [known] = await app.documents();

  const { status, body } = await app.deposit('copie.pdf', pdf);

  assert.deepEqual([status, body.status, body.document.id], [200, 'duplicate', known.id]);
  assert.equal(body.document.meta_source, 'calibre');
  assert.deepEqual(app.libraryFiles(), [CALIBRE_FILE]);
  assert.equal((await app.documents()).length, 1);
});

test('un PDF de même taille qu\'un PDF Calibre, mais différent, est ajouté', async (t) => {
  const pdf = makePdf({ text: 'aaaa' });
  const other = makePdf({ text: 'bbbb' });
  assert.equal(other.length, pdf.length);
  const app = await startWithCalibre(t, pdf);

  const { status, body } = await app.deposit('b.pdf', other);

  assert.deepEqual([status, body.status], [201, 'added']);
  assert.deepEqual(app.libraryFiles(), [CALIBRE_FILE, 'Uploads/b.pdf']);
  assert.equal((await app.documents()).length, 2);
});

test('le PDF d\'une fiche Calibre dont le fichier a disparu donne une nouvelle fiche', async (t) => {
  const pdf = makePdf({ title: 'Livre', text: 'livre' });
  const app = await startWithCalibre(t, pdf, { onDisk: false });
  const [calibre] = await app.documents();
  const before = (await app.api('GET', `/api/documents/${calibre.id}`)).body;

  const { status, body } = await app.deposit('livre.pdf', pdf);

  assert.deepEqual([status, body.status, body.document.meta_source], [201, 'added', 'native']);
  assert.notEqual(body.document.id, calibre.id);
  assert.deepEqual(app.libraryFiles(), ['Uploads/livre.pdf']);
  assert.deepEqual((await app.api('GET', `/api/documents/${calibre.id}`)).body, before);
});

for (const marked of [false, true]) {
  test(`redéposer un PDF disparu, ${marked ? 'déjà' : 'pas encore'} marqué manquant, le rattache à sa fiche`, async (t) => {
    const pdf = makePdf({ title: 'A', text: 'a' });
    const app = await startApp(t, { files: { 'notes/a.pdf': pdf } });
    await app.scan();
    const [{ id }] = await app.documents();
    await app.api('PATCH', `/api/documents/${id}`, { title: 'A corrigé', notes: 'à relire' });
    fs.unlinkSync(path.join(app.library, 'notes/a.pdf'));
    if (marked) await app.scan();
    assert.equal((await app.documents())[0].missing_count, marked ? 1 : 0);

    const { status, body } = await app.deposit('retrouvé.pdf', pdf);

    assert.deepEqual([status, body.status, body.document.id], [200, 'restored', id]);
    const doc = body.document;
    assert.deepEqual([doc.title, doc.notes, doc.edited], ['A corrigé', 'à relire', true]);
    assert.deepEqual([doc.dir, doc.missing_count], ['Uploads', 0]);
    assert.deepEqual(doc.files.map((f) => [f.file_name, f.missing]), [['retrouvé.pdf', false]]);
    assert.deepEqual(app.libraryFiles(), ['Uploads/retrouvé.pdf']);
    const file = await fetch(`${app.url}/api/documents/${id}/file`);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
    assert.equal((await app.waitForIndexing(id)).indexed, true);
    // Le scan suivant est d'accord : rien à refaire, une seule fiche.
    const job = await app.scan();
    assert.deepEqual([job.error, job.added, job.moved, job.upToDate], [null, 0, 0, 1]);
    assert.deepEqual((await app.documents()).map((d) => [d.id, d.missing_count]), [[id, 0]]);
  });
}

test('si la fiche ne peut pas être rattachée, le fichier est retiré', async (t) => {
  const pdf = makePdf({ title: 'A', text: 'a' });
  const app = await startApp(t, {
    preload: [path.join(__dirname, 'faults.js')], env: { FAULT: 'move' },
  });
  const doc = await app.waitForIndexing((await app.deposit('a.pdf', pdf)).body.document.id);
  fs.unlinkSync(path.join(app.library, 'Uploads/a.pdf'));

  assert.equal((await app.deposit('b.pdf', pdf)).status, 500);

  assert.deepEqual(app.libraryFiles(), []);
  assert.deepEqual((await app.api('GET', `/api/documents/${doc.id}`)).body, doc);
});
