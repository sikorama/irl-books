'use strict';

// Déposer pendant qu'un scan tourne : le scan aboutit, sans doublon ni fichier
// déclaré manquant à tort.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startApp, seedDocument, makePdf } = require('./harness.js');

// Démarre l'application avec un `pdfinfo` qui se bloque sur le fichier
// `pause.pdf`. Le scan s'arrête donc à un point connu : l'empreinte de ce fichier
// est calculée, sa fiche pas encore créée. Le vrai `pdfinfo` prend ensuite le relais.
// Un dépôt n'est jamais bloqué : son fichier porte encore un nom temporaire.
async function startPausableApp(t, options) {
  const control = fs.mkdtempSync(path.join(os.tmpdir(), 'irl-books-pause-'));
  const real = process.env.PATH.split(path.delimiter)
    .map((dir) => path.join(dir, 'pdfinfo')).find((file) => fs.existsSync(file));
  assert.ok(real, 'poppler est requis');
  // La boucle s'arrête aussi si le dossier disparaît : rien ne survit au test.
  fs.writeFileSync(path.join(control, 'pdfinfo'), `#!/bin/sh
for last; do :; done
case "$last" in
  */pause.pdf)
    : > '${control}/paused'
    while [ -d '${control}' ] && [ ! -e '${control}/released' ]; do sleep 0.02; done ;;
esac
exec '${real}' "$@"
`, { mode: 0o755 });
  const app = await startApp(t, {
    ...options, env: { PATH: `${control}${path.delimiter}${process.env.PATH}` },
  });
  t.after(() => fs.rmSync(control, { recursive: true, force: true }));

  // Lance un scan, exécute `action` pendant qu'il est arrêté sur `pause.pdf`,
  // puis le laisse finir et renvoie son état final.
  app.scanDuring = async (action) => {
    assert.equal((await app.api('POST', '/api/documents/scan')).status, 202);
    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(path.join(control, 'paused'))) {
      if (Date.now() > deadline) throw new Error('le scan n\'atteint pas pause.pdf');
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    await action();
    assert.equal((await app.api('GET', '/api/documents/scan')).body.running, true);
    fs.writeFileSync(path.join(control, 'released'), '');
    return app.waitForJob('/api/documents/scan');
  };
  return app;
}

const fetchFile = (app, id) => fetch(`${app.url}/api/documents/${id}/file`);

test('déposer le contenu que le scan est en train de cataloguer ne fait qu\'une fiche', async (t) => {
  const pdf = makePdf({ title: 'Même', text: 'même' });
  const app = await startPausableApp(t, { files: { 'notes/pause.pdf': pdf } });

  let deposited;
  const job = await app.scanDuring(async () => { deposited = await app.deposit('a.pdf', pdf); });

  assert.equal(job.error, null);
  assert.equal(deposited.body.status, 'added');
  const docs = await app.documents();
  assert.deepEqual(docs.map((d) => [d.id, d.missing_count]), [[deposited.body.document.id, 0]]);
  assert.equal((await fetchFile(app, docs[0].id)).status, 200);
});

test('déposer un autre PDF pendant un scan : les deux sont catalogués', async (t) => {
  const app = await startPausableApp(t, {
    files: { 'notes/pause.pdf': makePdf({ title: 'Scanné', text: 's' }) },
  });

  const job = await app.scanDuring(async () => {
    assert.equal((await app.deposit('d.pdf', makePdf({ title: 'Déposé', text: 'd' }))).status, 201);
  });

  assert.equal(job.error, null);
  assert.deepEqual((await app.documents()).map((d) => [d.title, d.missing_count]), [['Déposé', 0], ['Scanné', 0]]);
});

// Le scan a vu l'arborescence avant le dépôt : le fichier rattaché lui est inconnu.
for (const [where, name] of [['au même endroit', 'a.pdf'], ['sous un autre nom', 'b.pdf']]) {
  test(`un PDF rattaché ${where} pendant un scan n'est pas déclaré manquant`, async (t) => {
    const app = await startPausableApp(t, { files: { 'notes/pause.pdf': makePdf({ title: 'Z', text: 'z' }) } });
    const pdf = makePdf({ title: 'A', text: 'a' });
    const { id } = (await app.deposit('a.pdf', pdf)).body.document;
    fs.unlinkSync(path.join(app.library, 'Uploads/a.pdf'));

    const job = await app.scanDuring(async () => {
      assert.equal((await app.deposit(name, pdf)).body.status, 'restored');
    });

    assert.equal(job.error, null);
    const { body: doc } = await app.api('GET', `/api/documents/${id}`);
    assert.equal(doc.missing_count, 0);
    assert.deepEqual(doc.files.map((f) => [f.file_name, f.missing]), [[name, false]]);
    assert.equal((await app.documents()).length, 2);
  });
}

// Ces doublons, laissés par d'anciennes éditions, se repèrent au filtre
// « manquants » alors que leur fichier est bien sur le disque.
test('le doublon natif d\'un PDF Calibre reste marqué manquant par le scan', async (t) => {
  const dir = 'Auteur/Livre (7)';
  const pdf = makePdf({ title: 'Livre', text: 'livre' });
  const file = { file_name: 'livre.pdf', file_size: pdf.length };
  const app = await startApp(t, {
    files: { [`${dir}/livre.pdf`]: pdf },
    seed: (db) => {
      seedDocument(db, { calibre_id: 7, dir, title: 'Livre', meta_source: 'calibre' }, [file]);
      seedDocument(db, { dir, title: 'Doublon', meta_source: 'native', content_hash: 'x' }, [file]);
    },
  });

  assert.equal((await app.scan()).error, null);

  assert.deepEqual((await app.documents()).map((d) => [d.title, d.missing_count]), [['Doublon', 1], ['Livre', 0]]);
});
