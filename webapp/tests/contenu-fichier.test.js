'use strict';

// Le fichier d'une fiche native est celui qui porte son contenu, pas celui qui
// porte son nom : fichier perdu, remplacé, remis en place ou en double.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, makePdf, pausedTool } = require('./harness.js');

const A = makePdf({ title: 'A', text: 'aaaa' });
const B = makePdf({ title: 'B', text: 'bbbb' }); // même taille que A
const LONG = makePdf({ title: 'Long', text: 'un texte nettement plus long' });

const lose = (app, relPath) => fs.unlinkSync(path.join(app.library, relPath));
const depositId = async (app, name, pdf) => (await app.deposit(name, pdf)).body.document.id;
const readFile = async (app, id) => {
  const res = await fetch(`${app.url}/api/documents/${id}/file`);
  return Buffer.from(await res.arrayBuffer());
};

// Emplacement du PDF d'une fiche, et s'il est déclaré manquant.
async function where(app, id) {
  const { body } = await app.api('GET', `/api/documents/${id}`);
  return [path.join(body.dir, body.files[0].file_name), body.files[0].missing];
}

async function scan(app) {
  const job = await app.scan();
  assert.equal(job.error, null);
  return job;
}

// --- Dépôt -------------------------------------------------------------------

for (const [cas, other] of [['plus long', LONG], ['de même taille', B]]) {
  test(`redéposer un PDF perdu dont un autre, ${cas}, a repris le nom le rattache`, async (t) => {
    const app = await startApp(t);
    const id = await depositId(app, 'a.pdf', A);
    lose(app, 'Uploads/a.pdf');
    const otherId = await depositId(app, 'a.pdf', other);

    const { status, body } = await app.deposit('a.pdf', A);

    assert.deepEqual([status, body.status, body.document.id], [200, 'restored', id]);
    assert.deepEqual(app.libraryFiles(), ['Uploads/a (2).pdf', 'Uploads/a.pdf']);
    assert.deepEqual(await readFile(app, id), A);
    assert.deepEqual(await readFile(app, otherId), other);
  });
}

test('redéposer un PDF dont le fichier a été remplacé sur place le rattache', async (t) => {
  const app = await startApp(t);
  const id = await depositId(app, 'a.pdf', A);
  app.writeFile('Uploads/a.pdf', B);

  assert.equal((await app.deposit('a.pdf', A)).body.status, 'restored');

  assert.deepEqual(await readFile(app, id), A);
  assert.deepEqual(fs.readFileSync(path.join(app.library, 'Uploads/a.pdf')), B);
});

test('des dépôts simultanés du même PDF ne font qu\'une fiche et qu\'un fichier', async (t) => {
  const app = await startApp(t);
  const answers = await Promise.all(['a', 'b', 'c', 'd'].map((n) => app.deposit(`${n}.pdf`, A)));

  assert.deepEqual(answers.map(({ body }) => body.status).sort(), ['added', 'duplicate', 'duplicate', 'duplicate']);
  assert.equal(app.libraryFiles().length, 1);
  assert.equal((await app.documents()).length, 1);
});

// --- Scan : fichier perdu ou remplacé ----------------------------------------

for (const [cas, other] of [['plus long', LONG], ['de même taille et de même date', B]]) {
  test(`deux fiches au même emplacement, le PDF présent étant ${cas} : seule celle qui a perdu le sien manque`, async (t) => {
    const app = await startApp(t);
    const file = path.join(app.library, 'Uploads/a.pdf');
    const id = await depositId(app, 'a.pdf', A);
    const { atime, mtime } = fs.statSync(file);
    fs.unlinkSync(file);
    const otherId = await depositId(app, 'a.pdf', other);
    if (other === B) {
      fs.utimesSync(file, atime, mtime);
      await scan(app); // la base prend note de cette date
    }

    for (let i = 0; i < 2; i++) {
      await scan(app);
      assert.deepEqual(await where(app, id), ['Uploads/a.pdf', true]);
      assert.deepEqual(await where(app, otherId), ['Uploads/a.pdf', false]);
    }
    assert.equal((await app.documents()).length, 2);
  });
}

test('un PDF remplacé sur place donne une nouvelle fiche, et l\'ancienne manque', async (t) => {
  const app = await startApp(t, { files: { 'notes/a.pdf': A } });
  await scan(app);
  const [{ id }] = await app.documents();
  app.writeFile('notes/a.pdf', LONG);

  assert.deepEqual([(await scan(app)).added, await where(app, id)], [1, ['notes/a.pdf', true]]);

  // L'ancien contenu réapparaît ailleurs : sa fiche le suit.
  app.writeFile('notes/ancien.pdf', A);
  assert.deepEqual([(await scan(app)).moved, await where(app, id)], [1, ['notes/ancien.pdf', false]]);
  assert.equal((await app.documents()).length, 2);
});

test('deux PDF qui échangent leurs noms gardent chacun leur fiche', async (t) => {
  const app = await startApp(t, { files: { 'a.pdf': A, 'l.pdf': LONG } });
  await scan(app);
  const ids = Object.fromEntries((await app.documents()).map((d) => [d.title, d.id]));
  app.writeFile('a.pdf', LONG);
  app.writeFile('l.pdf', A);

  await scan(app);

  assert.deepEqual(await where(app, ids.A), ['l.pdf', false]);
  assert.deepEqual(await where(app, ids.Long), ['a.pdf', false]);
  assert.equal((await app.documents()).length, 2);
});

// --- Scan : copies -----------------------------------------------------------

test('une copie rangée ailleurs ne déplace pas la fiche, scan après scan', async (t) => {
  const app = await startApp(t);
  const id = await depositId(app, 'a.pdf', A);
  app.writeFile('notes/a.pdf', A);
  app.writeFile('Avant/a.pdf', A);

  for (let i = 0; i < 3; i++) {
    const job = await scan(app);
    assert.deepEqual([job.added, job.moved, job.upToDate, job.missing], [0, 0, 1, 0]);
    assert.deepEqual(await where(app, id), ['Uploads/a.pdf', false]);
  }

  assert.equal((await app.api('DELETE', `/api/documents/${id}`)).status, 204);
  assert.deepEqual(app.libraryFiles(), ['Avant/a.pdf', 'notes/a.pdf']);
});

test('quand le fichier de la fiche disparaît, elle suit la copie restante', async (t) => {
  const app = await startApp(t);
  const id = await depositId(app, 'a.pdf', A);
  app.writeFile('notes/a.pdf', A);
  await scan(app);
  lose(app, 'Uploads/a.pdf');

  assert.equal((await scan(app)).moved, 1);
  assert.deepEqual(await where(app, id), ['notes/a.pdf', false]);
});

// --- Fichier remis en place --------------------------------------------------

// Fiche dont le fichier, déclaré manquant, vient d'être remis tel quel : même
// endroit, même taille, même date.
async function startWithFileBack(t) {
  const pdf = makePdf({ title: 'A', text: 'ornithorynque' });
  const app = await startApp(t, { files: { 'notes/a.pdf': pdf } });
  const file = path.join(app.library, 'notes/a.pdf');
  await scan(app);
  const [{ id }] = await app.documents();
  fs.renameSync(file, `${app.library}.garde`);
  await scan(app);
  assert.deepEqual(await where(app, id), ['notes/a.pdf', true]);
  fs.renameSync(`${app.library}.garde`, file);
  return { app, id, pdf };
}

async function assertIndexable(app, id) {
  assert.equal((await app.api('POST', '/api/documents/index', {})).status, 202);
  assert.equal((await app.waitForJob('/api/documents/index')).indexed, 1);
  assert.equal((await app.api('GET', `/api/documents/${id}`)).body.indexed, true);
}

test('un fichier remis en place n\'est plus manquant après un scan', async (t) => {
  const { app, id } = await startWithFileBack(t);
  const job = await scan(app);
  assert.deepEqual([job.added, job.moved, job.upToDate, job.missing], [0, 0, 1, 0]);
  assert.deepEqual(await where(app, id), ['notes/a.pdf', false]);
  await assertIndexable(app, id);
});

test('redéposer un PDF remis en place répond « duplicate » et lève le marqueur', async (t) => {
  const { app, id, pdf } = await startWithFileBack(t);
  const { body } = await app.deposit('b.pdf', pdf);
  assert.deepEqual([body.status, body.document.id, body.document.missing_count], ['duplicate', id, 0]);
  assert.deepEqual(app.libraryFiles(), ['notes/a.pdf']);
  assert.deepEqual(await where(app, id), ['notes/a.pdf', false]);
  await assertIndexable(app, id);
});

// --- Fichier effacé pendant sa lecture ---------------------------------------

test('une fiche n\'est pas rattachée à un fichier effacé pendant que le scan le lit', async (t) => {
  const tool = pausedTool(t, 'pdfinfo', { closed: true, only: 'pause.pdf' });
  const app = await startApp(t, { env: tool.env, files: { 'notes/pause.pdf': A } });

  assert.equal((await app.api('POST', '/api/documents/scan')).status, 202);
  await tool.reached();
  // Le même contenu est catalogué ailleurs, puis tout disparaît du disque.
  const id = await depositId(app, 'a.pdf', A);
  lose(app, 'Uploads/a.pdf');
  lose(app, 'notes/pause.pdf');
  tool.open();
  const job = await app.waitForJob('/api/documents/scan');

  assert.deepEqual([job.error, job.added, job.moved], [null, 0, 0]);
  assert.equal((await where(app, id))[0], 'Uploads/a.pdf');
});
