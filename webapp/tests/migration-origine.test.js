'use strict';

// Réparation au démarrage des fiches dont l'origine a été écrasée par `manual`.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedDocument, makePdf } = require('./harness.js');

test('les fiches d\'origine « manual » sont réparées au démarrage, une fois pour toutes', async (t) => {
  const calibreDir = 'Auteur/Livre (7)';
  const pdf = makePdf({ title: 'Livre', text: 'livre' });
  const app = await startApp(t, {
    files: { [`${calibreDir}/Livre - Auteur.pdf`]: pdf },
    seed: (db) => {
      seedDocument(db, {
        calibre_id: 7, dir: calibreDir, title: '1 Calibre éditée', meta_source: 'manual',
      }, [{ file_name: 'Livre - Auteur.pdf', file_size: pdf.length }]);
      seedDocument(db, {
        dir: 'notes', title: '2 native éditée', meta_source: 'manual', content_hash: 'h2',
      }, [{ file_name: 'b.pdf', file_size: 1 }]);
      seedDocument(db, {
        calibre_id: 8, dir: 'Auteur/Autre (8)', title: '3 Calibre intacte', meta_source: 'calibre',
      });
      seedDocument(db, {
        dir: 'notes', title: '4 native intacte', meta_source: 'native', content_hash: 'h4',
      }, [{ file_name: 'd.pdf', file_size: 1 }]);
      // Une base d'avant la migration n'a pas la colonne du marqueur.
      db.exec('ALTER TABLE documents DROP COLUMN edited');
    },
  });

  const repaired = await app.documents();
  assert.deepEqual(repaired.map((d) => [d.title, d.meta_source, d.edited]), [
    ['1 Calibre éditée', 'calibre', true],
    ['2 native éditée', 'native', true],
    ['3 Calibre intacte', 'calibre', false],
    ['4 native intacte', 'native', false],
  ]);

  await app.restart();
  assert.deepEqual(await app.documents(), repaired);

  // Le dossier Calibre est de nouveau reconnu : le scan n'y crée pas de doublon.
  const job = await app.scan();
  assert.equal(job.error, null);
  assert.equal(job.added, 0);
});
