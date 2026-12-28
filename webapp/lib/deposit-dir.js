'use strict';

// Le dossier de dépôt : seul endroit sous `LIBRARY_ROOT` où l'application écrit
// (`deposit.js`) et efface (`deletion.js`). Module à part parce que les deux en
// dépendent, et que `documents.js` est entre eux.

const path = require('path');

// Relatif à LIBRARY_ROOT, comme `documents.dir`.
const DEPOSIT_DIR = 'Uploads';

function depositPath(root) {
  return path.join(path.resolve(root), DEPOSIT_DIR);
}

module.exports = { DEPOSIT_DIR, depositPath };
