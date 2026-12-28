'use strict';

// Filtres appliqués à la recherche dans le contenu.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, makePdf } = require('./harness.js');

test('« No genre » ne garde que les documents sans genre, et se combine à la série', async (t) => {
  const app = await startApp(t);
  const add = async (title, patch) => {
    const { body } = await app.deposit(`${title}.pdf`, makePdf({ title, text: `girafe ${title}` }));
    await app.waitForIndexing(body.document.id);
    const { status } = await app.api('PATCH', `/api/documents/${body.document.id}`, patch);
    assert.equal(status, 200);
  };
  const { body: facets } = await app.api('GET', '/api/genres');
  const genre = facets.genres[0].value;
  await add('avec genre', { genre });
  await add('sans genre', { genre: null });
  await add('sans genre, en série', { genre: null, series: 'Zoo' });

  const search = async (filters) => {
    const { status, body } = await app.api('GET', `/api/documents?${new URLSearchParams({ in_text: '1', q: 'girafe', ...filters })}`);
    assert.equal(status, 200, JSON.stringify(body));
    return body.map((d) => d.title).sort();
  };

  assert.deepEqual(await search({ genre: '(aucun)' }), ['sans genre', 'sans genre, en série']);
  assert.deepEqual(await search({ genre: '(aucun)', series: 'Zoo' }), ['sans genre, en série']);
  assert.deepEqual(await search({ genre }), ['avec genre']);
});
