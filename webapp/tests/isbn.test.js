'use strict';

// Métadonnées par ISBN : détection dans le PDF, recherche de la notice (sur des
// catalogues simulés), enregistrement des champs choisis.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, seedDocument, makePdf } = require('./harness.js');

// Jamais `require` ici : le module remplace le `fetch` du processus.
const CATALOGUES = path.join(__dirname, 'catalogues.js');

// Tout ce que le serveur a envoyé aux catalogues simulés.
function sentToCatalogues(app) {
  const log = path.join(app.library, '..', 'catalogues.jsonl');
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

async function candidates(app, pdfOptions) {
  const { body } = await app.deposit('livre.pdf', makePdf(pdfOptions));
  return app.api('GET', `/api/documents/${body.document.id}/isbn-candidates`);
}

test('un ISBN est trouvé jusqu\'à la dixième page, pas au-delà', async (t) => {
  const app = await startApp(t);
  const blank = Array(9).fill('');
  const { status, body } = await candidates(app, {
    text: [...blank, 'ISBN 978-2-07-036002-4', 'ISBN 978-0-306-40615-7'],
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, { isbns: ['9782070360024'] });
});

// Un même serveur par test, un PDF par cas : le texte de la page 1 et les ISBN
// attendus.
async function checkDetection(t, cases) {
  const app = await startApp(t);
  for (const [text, expected] of cases) {
    const { status, body } = await candidates(app, { text });
    assert.equal(status, 200, text);
    assert.deepEqual(body, { isbns: expected }, text);
  }
}

test('plusieurs ISBN sont tous renvoyés en ISBN-13, sans doublon entre formes 10 et 13', async (t) => {
  await checkDetection(t, [
    ['ISBN 2-07-036002-4\nISBN 978-2-07-036002-4\nISBN 978-0-306-40615-7', ['9782070360024', '9780306406157']],
    ['ISBN-10: 0-8044-2957-X\nISBN-13: 978-0-306-40615-7', ['9780804429573', '9780306406157']],
    ['ISBN 10 0306406152', ['9780306406157']],
    ['isbn : 0 306 40615 2', ['9780306406157']],
    ['ISBN (paperback): 0306406152', ['9780306406157']],
    ['EAN 9782070360024', ['9782070360024']],
    ['ISBN 978-2-07-\n036002-4', ['9782070360024']],
    ['ISBN 979-10-90636-07-1', ['9791090636071']],
  ]);
});

test('une clé fausse ou un nombre sans mention « ISBN » sont ignorés', async (t) => {
  await checkDetection(t, [
    ['ISBN 978-2-07-036002-5', []],
    ['ISBN 2-07-036002-5', []],
    ['Tel. 0306406152', []],
    ['Sans ISBN. Tel. 0306406152', []],
    // 13 chiffres pris dans un nombre plus long.
    ['Ref. 197820703600245', []],
    // Les dix premiers chiffres d'un ISBN-13 ne sont pas un ISBN-10.
    ['ISBN 9782070009023', []],
    // 979-0 est réservé à la musique imprimée (ISMN).
    ['ISMN 979-0-2600-0043-8', []],
  ]);
});

test('un PDF sans ISBN, sans texte ou illisible donne une liste vide', async (t) => {
  const app = await startApp(t);
  const broken = Buffer.from('%PDF-1.4\nrien de lisible');
  const { body } = await app.deposit('abime.pdf', broken);
  const unreadable = await app.api('GET', `/api/documents/${body.document.id}/isbn-candidates`);

  for (const res of [await candidates(app, { text: 'Bonjour' }), await candidates(app, {}), unreadable]) {
    assert.deepEqual([res.status, res.body], [200, { isbns: [] }]);
  }
});

test('sans PDF à lire, la recherche d\'ISBN dit pourquoi elle échoue', async (t) => {
  const app = await startApp(t, {
    seed: (db) => {
      seedDocument(db, { dir: 'a', title: 'EPUB seul' }, [{ format: 'EPUB', file_name: 'a.epub' }]);
      seedDocument(db, { dir: 'b', title: 'Disparu' }, [{ file_name: 'b.pdf' }]);
    },
  });
  for (const doc of await app.documents()) {
    const { status, body } = await app.api('GET', `/api/documents/${doc.id}/isbn-candidates`);
    assert.equal(status, 404, doc.title);
    assert.match(body.error, /No PDF file/);
  }
  assert.equal((await app.api('GET', '/api/documents/999/isbn-candidates')).status, 404);
});

test('sans poppler, la recherche d\'ISBN le signale', async (t) => {
  const app = await startApp(t, { env: { PATH: '/nonexistent' } });
  const { status, body } = await candidates(app, { text: 'ISBN 978-2-07-036002-4' });
  assert.equal(status, 503);
  assert.match(body.error, /poppler/);
});

test('les catalogues ne reçoivent que l\'ISBN', async (t) => {
  const app = await startApp(t, { preload: [CATALOGUES] });
  const { body } = await app.deposit('Fichier secret.pdf', makePdf({
    title: 'Titre secret', author: 'Auteur secret', text: 'Texte secret\nISBN 978-2-07-036002-4',
  }));
  const found = await app.api('GET', `/api/documents/${body.document.id}/isbn-candidates`);
  assert.deepEqual(found.body.isbns, ['9782070360024']);
  assert.deepEqual(sentToCatalogues(app), [], 'déposer et lire le PDF n\'envoient rien');

  const { status, body: record } = await app.api('GET', '/api/isbn-lookup/9782070360024?metadata_only=1');

  assert.equal(status, 200);
  assert.deepEqual(record, {
    found: true,
    title: 'L\'Étranger <b>',
    authors: ['Albert Camus'],
    publisher: 'Gallimard',
    publishing_year: 1972,
  });
  const sent = sentToCatalogues(app);
  // Une requête par catalogue ; la couverture, non proposée, n'est pas cherchée.
  assert.deepEqual(sent.map((r) => new URL(r.url).hostname).sort(), [
    'catalogue.bnf.fr', 'openlibrary.org', 'www.googleapis.com',
  ]);
  for (const { url, method, headers, body: payload } of sent) {
    assert.deepEqual([method, payload], ['GET', null]);
    assert.deepEqual(Object.keys(headers).sort(), ['Accept', 'User-Agent']);
    assert.match(decodeURIComponent(url), /9782070360024/);
    assert.doesNotMatch(decodeURIComponent(url), /secret/i);
  }
});

test('un livre papier de même ISBN ne remplace pas la notice des catalogues', async (t) => {
  const app = await startApp(t, { preload: [CATALOGUES] });
  const book = await app.api('POST', '/api/books', { title: 'Mon exemplaire', isbn: '9782070360024', library: 'Salon' });
  assert.equal(book.status, 201, JSON.stringify(book.body));

  const { body } = await app.api('GET', '/api/isbn-lookup/9782070360024?metadata_only=1');
  assert.equal(body.title, 'L\'Étranger <b>');

  // Sans l'option, l'ajout d'un livre papier signale toujours l'exemplaire connu.
  const known = await app.api('GET', '/api/isbn-lookup/9782070360024');
  assert.equal(known.body.existing.title, 'Mon exemplaire');
});

test('les champs choisis sont enregistrés, les autres restent inchangés', async (t) => {
  const app = await startApp(t);
  const { body } = await app.deposit('a.pdf', makePdf({ title: 'Mon titre', author: 'Moi', text: 'a', pages: 2 }));
  const before = await app.waitForIndexing(body.document.id);

  const { status } = await app.api('PATCH', `/api/documents/${before.id}`, {
    authors: ['Dupont, Jean', 'Camus'], publisher: 'Gallimard', pub_year: 1972, isbn: '9782070360024',
  });

  assert.equal(status, 200);
  const { updated_at: ignored, ...after } = (await app.api('GET', `/api/documents/${before.id}`)).body;
  const { updated_at: ignoredToo, ...expected } = before;
  assert.deepEqual(after, {
    ...expected,
    authors: ['Dupont, Jean', 'Camus'],
    publisher: 'Gallimard',
    pub_year: 1972,
    isbn: '9782070360024',
    edited: true,
  });
});
