'use strict';

// Préchargé dans le serveur de test (option `preload` de `startApp`) : simule
// les catalogues en ligne et note tout ce qui leur est envoyé dans
// `catalogues.jsonl`, dans le dossier temporaire du test.
// Le seul livre connu est 9782070360024.

const fs = require('fs');
const path = require('path');

const LOG = path.join(process.env.HOME, 'catalogues.jsonl');

const BNF = `<srw:numberOfRecords>1</srw:numberOfRecords>
  <dc:title>L'Étranger &lt;b&gt; / Albert Camus</dc:title>
  <dc:creator>Camus, Albert (1913-1960). Auteur du texte</dc:creator>
  <dc:publisher>Gallimard (Paris)</dc:publisher><dc:date>1972</dc:date>`;
const OPEN_LIBRARY = {
  'ISBN:9782070360024': { title: 'The Stranger', cover: { large: 'https://covers.openlibrary.org/b/id/1-L.jpg' } },
};

globalThis.fetch = async (url, { method = 'GET', headers = {}, body = null } = {}) => {
  fs.appendFileSync(LOG, `${JSON.stringify({ url: String(url), method, headers, body })}\n`);
  const { hostname, search } = new URL(url);
  const known = /9782070360024/.test(search);
  if (hostname === 'catalogue.bnf.fr') {
    return new Response(known ? BNF : '<srw:numberOfRecords>0</srw:numberOfRecords>');
  }
  if (hostname === 'openlibrary.org') return Response.json(known ? OPEN_LIBRARY : {});
  if (hostname === 'www.googleapis.com') return Response.json({});
  return new Response(null, { status: 404 });
};
