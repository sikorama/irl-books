'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startApp, makePdf } = require('./harness.js');
const { imageSize } = require('../lib/image.js');

async function cover(app, id) {
  const res = await fetch(`${app.url}/api/documents/${id}/cover`);
  assert.equal(res.status, 200);
  return { type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) };
}

async function depositedCover(app, name, pdf) {
  const { status, body } = await app.deposit(name, pdf);
  assert.equal(status, 201, JSON.stringify(body));
  return cover(app, body.document.id);
}

// Remplace `pdftoppm` par un script, le reste de poppler restant disponible.
function fakePdftoppm(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irl-books-bin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'pdftoppm');
  fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { dir, bin, env: { PATH: `${dir}:${process.env.PATH}` } };
}

test('la couverture d\'un document déposé est le rendu de la page 1', async (t) => {
  const app = await startApp(t);
  const first = await depositedCover(app, 'a.pdf', makePdf({ title: 'A', text: ['un', 'deux'] }));
  const samePage1 = await depositedCover(app, 'b.pdf', makePdf({ title: 'B', text: ['un', 'trois'] }));
  const otherPage1 = await depositedCover(app, 'c.pdf', makePdf({ title: 'A', text: ['deux', 'un'] }));

  assert.equal(first.type, 'image/jpeg');
  assert.ok(first.bytes.equals(samePage1.bytes), 'même page 1, même couverture');
  assert.ok(!first.bytes.equals(otherPage1.bytes), 'autre page 1, autre couverture');
});

test('un nouveau document trouvé par le scan a la même couverture que s\'il était déposé', async (t) => {
  const app = await startApp(t, { files: { 'notes/a.pdf': makePdf({ title: 'A', text: 'un' }) } });
  await app.scan();
  const [doc] = await app.documents();

  const scanned = await cover(app, doc.id);
  const deposited = await depositedCover(app, 'b.pdf', makePdf({ title: 'B', text: 'un' }));

  assert.equal(scanned.type, 'image/jpeg');
  assert.ok(scanned.bytes.equals(deposited.bytes));
});

for (const [format, size, expected] of [
  ['A4', [595, 842], [566, 800]],
  ['paysage', [842, 595], [800, 566]],
  ['minuscule', [50, 100], [400, 800]],
  ['immense', [14400, 14400], [800, 800]],
  ['très haut', [1440, 14400], [80, 800]],
  ['très large', [14400, 1440], [800, 80]],
]) {
  test(`page au format ${format} : image de 800 px au plus, proportions gardées`, async (t) => {
    const app = await startApp(t);
    const { type, bytes } = await depositedCover(app, 'a.pdf', makePdf({ text: 'a', size }));
    assert.equal(type, 'image/jpeg');
    const { width, height } = imageSize(bytes);
    assert.ok(Math.max(width, height) <= 800, `${width}×${height}`);
    // Un pixel de marge : l'arrondi dépend de la version de poppler.
    assert.ok(Math.abs(width - expected[0]) <= 1 && Math.abs(height - expected[1]) <= 1, `${width}×${height}`);
  });
}

test('une page réduite à un trait donne une couverture générée', async (t) => {
  const app = await startApp(t);
  const { type } = await depositedCover(app, 'a.pdf', makePdf({ text: 'a', size: [14400, 72] }));
  assert.equal(type, 'image/png');
});

test('un PDF illisible reçoit une couverture générée, par dépôt et par scan', async (t) => {
  const app = await startApp(t, { files: { 'abime.pdf': Buffer.from('%PDF-1.4\nabîmé') } });
  const deposited = await depositedCover(app, 'b.pdf', Buffer.from('%PDF-1.4\nautre'));
  const job = await app.scan();

  assert.equal(job.error, null);
  assert.equal(job.added, 1);
  assert.equal(deposited.type, 'image/png');
  for (const doc of await app.documents()) assert.equal((await cover(app, doc.id)).type, 'image/png');
});

test('sans poppler, la couverture est générée', async (t) => {
  const app = await startApp(t, { env: { PATH: '/nonexistent' } });
  assert.equal((await depositedCover(app, 'a.pdf', makePdf({ text: 'a' }))).type, 'image/png');
});

for (const [cas, script] of [
  ['échoue', 'exit 1'],
  ['ne produit rien', 'exit 0'],
  ['s\'arrête au milieu de l\'image', 'printf "\\377\\330\\377\\340 début"; exit 1'],
]) {
  test(`si le rendu ${cas}, la couverture est générée`, async (t) => {
    const app = await startApp(t, { env: fakePdftoppm(t, script).env });
    const { status, body } = await app.deposit('a.pdf', makePdf({ title: 'A', text: 'a' }));
    assert.equal(status, 201);
    assert.equal(body.document.title, 'A');
    assert.equal((await cover(app, body.document.id)).type, 'image/png');
  });
}

test('un rendu trop long est interrompu et la couverture est générée', async (t) => {
  const fake = fakePdftoppm(t, 'echo $$ > "$0.pid"; exec sleep 60');
  const app = await startApp(t, { env: { ...fake.env, COVER_TIMEOUT_MS: '300' } });

  const started = Date.now();
  const { type } = await depositedCover(app, 'a.pdf', makePdf({ text: 'a' }));

  assert.equal(type, 'image/png');
  assert.ok(Date.now() - started < 10_000);
  const pid = Number(fs.readFileSync(`${fake.bin}.pid`, 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'aucun processus ne survit');
});

test('un rescan ne change pas la couverture d\'une fiche existante, même déplacée', async (t) => {
  // Fiche créée quand le rendu était impossible ; il redevient possible ensuite.
  const fake = fakePdftoppm(t, 'exit 1');
  const app = await startApp(t, { files: { 'a.pdf': makePdf({ text: 'a' }) }, env: fake.env });
  await app.scan();
  const [doc] = await app.documents();
  const before = await cover(app, doc.id);
  assert.equal(before.type, 'image/png');
  fs.rmSync(fake.bin);

  await app.scan();
  assert.deepEqual(await cover(app, doc.id), before);

  fs.renameSync(path.join(app.library, 'a.pdf'), path.join(app.library, 'b.pdf'));
  const job = await app.scan();
  assert.equal(job.moved, 1);
  assert.deepEqual(await cover(app, doc.id), before);
});
