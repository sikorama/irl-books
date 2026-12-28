'use strict';

// Statistiques de la collection numérique.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedDocument, makePdf } = require('./harness.js');

test('« avec couverture » compte les couvertures en base comme celles sur le disque', async (t) => {
  const app = await startApp(t, {
    files: { 'notes/a.pdf': makePdf({ title: 'Natif', text: 'a' }) },
    seed: (db) => {
      seedDocument(db, {
        calibre_id: 1, dir: 'calibre/1', title: 'Calibre avec', cover_name: 'cover.jpg', meta_source: 'calibre',
      });
      seedDocument(db, {
        calibre_id: 2, dir: 'calibre/2', title: 'Calibre sans', meta_source: 'calibre',
      });
    },
  });
  assert.equal((await app.scan()).added, 1);

  const { status, body } = await app.api('GET', '/api/stats?cloud=1');

  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.documents, 3);
  assert.equal(body.coverage.with_cover, 2);
});
