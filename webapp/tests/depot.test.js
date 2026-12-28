'use strict';

// Déposer un PDF depuis le site : réponse de l'API, fiche créée, et fichiers
// réellement présents dans la bibliothèque.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { startApp, makePdf } = require('./harness.js');

const FAULTS = path.join(__dirname, 'faults.js');
const withFault = (name) => ({ preload: [FAULTS], env: { FAULT: name } });

async function assertNothingKept(app) {
  assert.deepEqual(app.libraryFiles(), []);
  assert.deepEqual(await app.documents(), []);
}

async function waitUntil(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`toujours pas : ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

// Commence un envoi sans le finir, et rend la main quand le serveur a commencé
// à l'écrire.
async function startUpload(app) {
  const before = app.libraryFiles().length;
  const req = http.request(`${app.url}/api/documents/deposit?name=a.pdf`, {
    method: 'POST', headers: { 'Content-Type': 'application/pdf', 'Content-Length': 1_000_000 },
  });
  req.on('error', () => {}); // la coupure est le sujet du test
  req.write(makePdf({ text: 'a' }));
  await waitUntil(() => app.libraryFiles().length > before, 'fichier temporaire créé');
  return req;
}

test('déposer un PDF le range et crée sa fiche', async (t) => {
  const app = await startApp(t);
  const pdf = makePdf({ title: 'Le Titre', author: 'Zoé', text: 'a', pages: 3 });

  const { status, body } = await app.deposit('Mon été.pdf', pdf);

  assert.equal(status, 201, JSON.stringify(body));
  assert.equal(body.status, 'added');
  const { document: doc } = body;
  assert.equal(doc.title, 'Le Titre');
  assert.deepEqual(doc.authors, ['Zoé']);
  assert.equal(doc.pages, 3);
  assert.equal(doc.meta_source, 'native');
  assert.equal(doc.edited, false);
  assert.equal(doc.has_cover, true);
  assert.equal(doc.dir, 'Uploads');
  assert.deepEqual(app.libraryFiles(), ['Uploads/Mon été.pdf']);

  // Comme les autres : listé, filtré, téléchargé à l'identique, édité.
  assert.deepEqual((await app.api('GET', '/api/documents?format=PDF')).body.map((d) => d.id), [doc.id]);
  const file = await fetch(`${app.url}/api/documents/${doc.id}/file?download=1`);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
  const edited = await app.api('PATCH', `/api/documents/${doc.id}`, { title: 'Corrigé' });
  assert.equal(edited.body.title, 'Corrigé');
});

for (const [cas, title] of [['absent', undefined], ['générique', 'Microsoft Word - doc1.doc']]) {
  test(`titre du PDF ${cas} : le nom du fichier sert de titre`, async (t) => {
    const app = await startApp(t);
    const { body } = await app.deposit('Mode d\'emploi.pdf', makePdf({ title, text: 'a' }));
    assert.equal(body.document.title, 'Mode d\'emploi');
  });
}

test('sans poppler, le dépôt réussit avec le nom du fichier pour titre', async (t) => {
  const app = await startApp(t, { env: { PATH: '/nonexistent' } });
  const { status, body } = await app.deposit('notes.pdf', makePdf({ title: 'Titre', text: 'a' }));
  assert.equal(status, 201);
  assert.equal(body.document.title, 'notes');
  assert.equal(body.document.pages, null);
  assert.equal(body.document.has_cover, true);
});

test('un scan lancé après un dépôt ne change rien', async (t) => {
  const app = await startApp(t);
  const { body } = await app.deposit('a.pdf', makePdf({ title: 'A', text: 'a' }));
  const before = await app.waitForIndexing(body.document.id);

  const job = await app.scan();

  assert.equal(job.error, null);
  assert.deepEqual([job.added, job.moved, job.missing, job.upToDate], [0, 0, 0, 1]);
  assert.deepEqual((await app.api('GET', `/api/documents/${body.document.id}`)).body, before);
});

test('un PDF déjà catalogué par dépôt ou par scan n\'est pas ajouté deux fois', async (t) => {
  const scanned = makePdf({ title: 'Scanné', text: 's' });
  const deposited = makePdf({ title: 'Déposé', text: 'd' });
  const app = await startApp(t, { files: { 'notes/s.pdf': scanned } });
  await app.scan();
  const [known] = await app.documents();
  const first = (await app.deposit('d.pdf', deposited)).body.document;

  const again = await app.deposit('copie.pdf', deposited);
  const fromScan = await app.deposit('copie de s.pdf', scanned);

  assert.deepEqual([again.status, again.body.status, again.body.document.id], [200, 'duplicate', first.id]);
  assert.deepEqual([fromScan.status, fromScan.body.status, fromScan.body.document.id], [200, 'duplicate', known.id]);
  assert.deepEqual(app.libraryFiles(), ['Uploads/d.pdf', 'notes/s.pdf']);
  assert.equal((await app.documents()).length, 2);
});

test('deux dépôts simultanés du même PDF ne font qu\'une fiche', async (t) => {
  const app = await startApp(t);
  const pdf = makePdf({ title: 'A', text: 'a' });
  const results = await Promise.all([app.deposit('a.pdf', pdf), app.deposit('b.pdf', pdf)]);
  assert.deepEqual(results.map((r) => r.body.status).sort(), ['added', 'duplicate']);
  assert.equal(app.libraryFiles().length, 1);
});

test('des PDF différents de même nom coexistent', async (t) => {
  // Le premier est déjà sur le disque sans être catalogué : il compte aussi.
  const original = makePdf({ text: 'original' });
  const app = await startApp(t, { files: { 'Uploads/a.pdf': original } });
  await app.deposit('a.pdf', makePdf({ text: 'deux' }));
  await app.deposit('a.pdf', makePdf({ text: 'trois' }));

  assert.deepEqual(app.libraryFiles(), ['Uploads/a (2).pdf', 'Uploads/a (3).pdf', 'Uploads/a.pdf']);
  const job = await app.scan();
  assert.deepEqual([job.error, job.added, job.upToDate], [null, 1, 2]);
});

test('un nom hostile est réduit à un nom de fichier sûr', async (t) => {
  const app = await startApp(t);
  const cases = [
    ['../../evil.pdf', 'evil.pdf'],
    ['/etc/passwd', 'passwd.pdf'],
    ['C:\\Users\\moi\\livre.PDF', 'livre.PDF'],
    ['...caché.pdf', 'caché.pdf'],
    ['a\u0000b\nc\u007f.pdf', 'abc.pdf'],
    ['..', 'document.pdf'],
    ['.pdf', 'document (2).pdf'],
    [`${'é'.repeat(300)}.pdf`, `${'é'.repeat(100)}.pdf`],
  ];
  for (const [i, [name, expected]] of cases.entries()) {
    const { status, body } = await app.deposit(name, makePdf({ text: `contenu ${i}` }));
    assert.equal(status, 201, `${name} : ${JSON.stringify(body)}`);
    assert.deepEqual([body.document.dir, body.document.files[0].file_name], ['Uploads', expected]);
  }
  assert.deepEqual(app.libraryFiles(), cases.map(([, expected]) => `Uploads/${expected}`).sort());
});

test('un fichier qui n\'est pas un PDF est refusé', async (t) => {
  const app = await startApp(t);
  for (const content of ['<html>pas un PDF</html>', '', 'x'.repeat(200_000)]) {
    const { status, body } = await app.deposit('faux.pdf', content);
    assert.equal(status, 400);
    assert.match(body.error, /not a PDF/i);
  }
  await assertNothingKept(app);
});

test('un type autre que application/pdf, ou un nom absent, est refusé', async (t) => {
  const app = await startApp(t);
  const pdf = makePdf({ text: 'a' });
  // `text/plain` et l'absence de type passent sans contrôle CORS préalable.
  for (const headers of [{ 'Content-Type': 'text/plain' }, {}]) {
    assert.equal((await app.deposit('a.pdf', pdf, { headers })).status, 415);
  }
  assert.equal((await app.deposit(' ', pdf)).status, 400);
  await assertNothingKept(app);
});

test('un PDF au-delà de la limite est refusé, taille annoncée ou non', async (t) => {
  const pdf = makePdf({ text: 'a' });
  const app = await startApp(t, { env: { DEPOSIT_MAX_BYTES: String(pdf.length) } });
  // Assez gros pour que l'envoi soit encore en cours au moment du refus.
  const tooBig = Buffer.concat([pdf, Buffer.alloc(20_000_000)]);

  const announced = await app.deposit('a.pdf', tooBig);
  const streamed = await app.deposit('a.pdf', new Blob([tooBig]).stream());

  for (const { status, body } of [announced, streamed]) {
    assert.equal(status, 413);
    assert.match(body.error, /too large/i);
  }
  await assertNothingKept(app);
  assert.equal((await app.api('GET', '/api/documents/facets')).body.deposit_max_bytes, pdf.length);
  assert.equal((await app.deposit('a.pdf', pdf)).status, 201, 'la limite elle-même est permise');
});

test('la limite par défaut est de 1 Go', async (t) => {
  const app = await startApp(t);
  assert.equal((await app.api('GET', '/api/documents/facets')).body.deposit_max_bytes, 1_073_741_824);
});

test('un envoi coupé ne laisse ni fiche ni fichier', async (t) => {
  const app = await startApp(t);
  const req = await startUpload(app);
  req.destroy();
  await waitUntil(() => app.libraryFiles().length === 0, 'fichier temporaire effacé');
  await assertNothingKept(app);
});

test('un envoi muet, sans coupure franche, finit par être abandonné', async (t) => {
  const app = await startApp(t, withFault('idle'));
  await startUpload(app);
  await waitUntil(() => app.libraryFiles().length === 0, 'fichier temporaire effacé');
  await assertNothingKept(app);
});

test('les restes d\'un arrêt brutal sont effacés au démarrage, et eux seuls', async (t) => {
  const app = await startApp(t, { files: { 'Uploads/.a-moi.part': 'x' } });
  await app.deposit('gardé.pdf', makePdf({ text: 'gardé' }));
  await startUpload(app);

  await app.restart();

  assert.deepEqual(app.libraryFiles(), ['Uploads/.a-moi.part', 'Uploads/gardé.pdf']);
});

test('un dossier de dépôt non accessible en écriture donne une erreur explicite', {
  skip: process.getuid() === 0 && 'root écrit partout',
}, async (t) => {
  const app = await startApp(t);
  const uploads = path.join(app.library, 'Uploads');
  fs.mkdirSync(uploads, { mode: 0o555 });
  const { status, body } = await app.deposit('a.pdf', makePdf({ text: 'a' }));
  assert.equal(status, 500);
  assert.match(body.error, /not writable/i);
  assert.ok(body.error.includes(uploads));
  await assertNothingKept(app);
});

test('une bibliothèque absente n\'est pas créée par un dépôt', async (t) => {
  const app = await startApp(t);
  fs.rmdirSync(app.library);
  const { status, body } = await app.deposit('a.pdf', makePdf({ text: 'a' }));
  assert.equal(status, 500);
  assert.match(body.error, /not found/i);
  assert.equal(fs.existsSync(app.library), false);
});

test('disque plein : 507, sans reste', async (t) => {
  const app = await startApp(t, withFault('disk-full'));
  const { status, body } = await app.deposit('a.pdf', makePdf({ text: 'a' }));
  assert.equal(status, 507);
  assert.match(body.error, /disk is full/i);
  await assertNothingKept(app);
});

test('si la fiche ne peut pas être créée, le fichier est retiré', async (t) => {
  const app = await startApp(t, withFault('insert'));
  assert.equal((await app.deposit('a.pdf', makePdf({ text: 'a' }))).status, 500);
  await assertNothingKept(app);
});

// Le rattachement à une fiche dont le fichier a disparu n'existe pas encore : le
// dépôt est refusé sans rien changer, et le message dit quoi faire.
test('PDF d\'une fiche dont le fichier a disparu : refus explicite, fiche intacte', async (t) => {
  const app = await startApp(t);
  const pdf = makePdf({ title: 'A', text: 'a' });
  const doc = await app.waitForIndexing((await app.deposit('a.pdf', pdf)).body.document.id);
  fs.unlinkSync(path.join(app.library, 'Uploads/a.pdf'));

  const { status, body } = await app.deposit('a.pdf', pdf);

  assert.equal(status, 409);
  assert.match(body.error, /missing from disk/i);
  assert.deepEqual(app.libraryFiles(), []);
  assert.deepEqual((await app.api('GET', `/api/documents/${doc.id}`)).body, doc);
});
