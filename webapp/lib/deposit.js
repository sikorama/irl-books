'use strict';

// Dépôt : un PDF envoyé par le site est rangé dans le dossier de dépôt et sa
// fiche créée aussitôt. C'est le seul module qui écrit sous `LIBRARY_ROOT`.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DEPOSIT_DIR, depositPath } = require('./deposit-dir.js');
const {
  formatMtime, loadTagVocabulary, describePdf, insertNative, relocateNative,
} = require('./native-catalog.js');
const {
  recordFile, recordFileByHash, holdsContent, sameState,
} = require('./record-file.js');
const { RequestError } = require('./request-error.js');

const MAX_BYTES = Number(process.env.DEPOSIT_MAX_BYTES) > 0
  ? Math.trunc(Number(process.env.DEPOSIT_MAX_BYTES))
  : 1024 ** 3;

// Un téléphone qui sort du réseau ne coupe pas la connexion : il se tait. Sans
// ce délai, l'envoi et son fichier temporaire resteraient jusqu'au redémarrage.
const IDLE_TIMEOUT_MS = 2 * 60_000;

// La signature n'est pas toujours au tout début : les lecteurs, poppler
// compris, la cherchent dans le premier kilooctet.
const SIGNATURE = '%PDF-';
const SIGNATURE_WINDOW = 1024;

// Un nom de fichier fait au plus 255 octets sur les systèmes courants. La marge
// laisse la place au suffixe « (n) » et à l'extension.
const MAX_BASE_BYTES = 200;

// Chaque reprise suppose que la fiche ou son fichier a changé pendant la lecture.
// Seul un fichier réécrit en continu épuise ces essais.
const MAX_ATTEMPTS = 10;

// Le point initial cache le fichier au scan. Le motif est assez précis pour que
// le nettoyage du démarrage ne touche jamais un fichier de l'utilisateur.
const partialName = () => `.deposit-${crypto.randomUUID()}.part`;
const PARTIAL_RE = /^\.deposit-[0-9a-f-]{36}\.part$/;

// Le nom vient du réseau : il est ramené à un nom de fichier simple, sans
// chemin (y compris à la Windows) ni caractère de contrôle, jamais caché.
// NFC : macOS envoie des accents décomposés, qu'une recherche ne trouverait pas.
function safeName(raw) {
  const last = raw.normalize('NFC').replace(/\p{Cc}/gu, '').split(/[/\\]/).pop();
  const [, stem, ext] = /^(.*?)(\.pdf)?$/i.exec(last.trim());
  let base = stem.replace(/^[.\s]+/, '');
  if (Buffer.byteLength(base) > MAX_BASE_BYTES) {
    let bytes = 0;
    base = [...base].filter((c) => (bytes += Buffer.byteLength(c)) <= MAX_BASE_BYTES).join('');
  }
  return { base: base.trim() || 'document', ext: ext || '.pdf' };
}

function checkRequest(req, name) {
  // Exiger ce type empêche aussi un autre site web d'écrire ici depuis le
  // navigateur : il déclenche un contrôle CORS préalable, qui échoue.
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/pdf') {
    throw new RequestError(415, 'Only PDF files are accepted (Content-Type: application/pdf).');
  }
  if (!name || !name.trim()) throw new RequestError(400, 'File name missing.');
  if (Number(req.headers['content-length']) > MAX_BYTES) throw tooLarge();
}

function tooLarge() {
  const mb = MAX_BYTES / 1024 ** 2;
  const limit = mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${+mb.toFixed(1)} MB`;
  return new RequestError(413, `File too large (limit: ${limit}).`);
}

function ensureDepositDir(root) {
  try {
    // Pas de `recursive` : si la bibliothèque n'est pas montée, il ne faut pas
    // en créer une vide à sa place.
    fs.mkdirSync(depositPath(root));
  } catch (e) {
    if (e.code === 'ENOENT') throw new RequestError(500, `Library folder not found: ${path.resolve(root)}`);
    if (e.code !== 'EEXIST') throw e;
  }
}

// Écrit le corps au fil de l'eau et renvoie son empreinte. Chaque morceau est
// écrit avant de lire le suivant : la mémoire occupée ne dépend pas de la taille
// du fichier.
async function receive(req, tmpPath) {
  const hash = crypto.createHash('sha256');
  const handle = await fs.promises.open(tmpPath, 'wx');
  let size = 0;
  let head = Buffer.alloc(0);
  try {
    // `destroyOnReturn: false` : un refus en cours d'envoi doit pouvoir répondre,
    // donc garder la connexion ouverte.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > MAX_BYTES) throw tooLarge();
      if (head.length < SIGNATURE_WINDOW) {
        head = Buffer.concat([head, chunk.subarray(0, SIGNATURE_WINDOW - head.length)]);
        if (head.length === SIGNATURE_WINDOW) checkSignature(head);
      }
      hash.update(chunk);
      await handle.appendFile(chunk);
    }
    checkSignature(head);
    // Certains systèmes de fichiers n'annoncent le manque de place qu'ici.
    await handle.sync();
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

function checkSignature(head) {
  if (!head.includes(SIGNATURE)) throw new RequestError(400, 'This file is not a PDF.');
}

// Fiche Calibre dont le PDF, présent sur le disque, a ce contenu, ou null. Ces
// fiches n'ont pas d'empreinte en base : seuls les PDF de même taille sont lus,
// ce qui évite de parcourir toute la collection à chaque dépôt.
async function findCalibre(db, root, { hash, size }) {
  const rows = db.prepare(`
    SELECT d.id FROM documents d JOIN document_files f ON f.document_id = d.id
     WHERE d.meta_source = 'calibre' AND f.format = 'PDF' AND f.file_size = ?
     ORDER BY d.id
  `).all(size);
  for (const { id } of rows) {
    const record = recordFile(db, root, id);
    if (record && await holdsContent(record, hash)) return record;
  }
  return null;
}

// Fiche déjà connue pour ce contenu, ou null. `present` : son fichier est sur le
// disque et porte ce contenu. Le marqueur `missing` de la base date du dernier
// scan, et un autre PDF a pu prendre le nom du fichier : seule la lecture tranche.
async function findKnown(db, root, { hash, size }) {
  const native = recordFileByHash(db, root, hash);
  if (native) return { record: native, native: true, present: await holdsContent(native) };
  const calibre = await findCalibre(db, root, { hash, size });
  return calibre && { record: calibre, native: false, present: true };
}

// Ce que `findKnown` a lu vaut-il encore ?
function isCurrent(db, root, hash, known) {
  const now = recordFileByHash(db, root, hash) || (known && recordFile(db, root, known.record.id));
  return sameState(now, known && known.record);
}

// Donne au fichier temporaire son nom définitif, suffixé « (2) », « (3) »… s'il
// est pris. Le nom est d'abord réservé par une création exclusive : `rename`
// seul écraserait un fichier arrivé entre-temps.
function moveIntoPlace(tmpPath, dirAbs, { base, ext }) {
  for (let n = 1; ; n++) {
    const fileName = n === 1 ? `${base}${ext}` : `${base} (${n})${ext}`;
    const dest = path.join(dirAbs, fileName);
    try {
      fs.closeSync(fs.openSync(dest, 'wx'));
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
    try {
      fs.renameSync(tmpPath, dest);
    } catch (e) {
      fs.rmSync(dest, { force: true });
      throw e;
    }
    return { fileName, dest };
  }
}

// Vérification, renommage et insertion s'enchaînent sans rendre la main : ni un
// autre dépôt ni un scan ne peuvent s'intercaler. `known` vient de `findKnown`,
// trop lent pour être appelé ici ; s'il est périmé, rien n'est fait et le
// résultat est `null`.
function catalogue(db, {
  root, tmpPath, name, hash, known, description,
}) {
  if (!isCurrent(db, root, hash, known)) return null;
  if (known && known.present) {
    const { id, missing, file } = known.record;
    // Le fichier est revenu depuis le scan qui l'a déclaré manquant.
    if (known.native && missing) relocateNative(db, id, file);
    return { status: 'duplicate', id };
  }

  const { fileName, dest } = moveIntoPlace(tmpPath, depositPath(root), name);
  try {
    const stat = fs.statSync(dest);
    const file = { dir: DEPOSIT_DIR, fileName, size: stat.size, mtime: formatMtime(stat.mtime) };
    if (known) {
      relocateNative(db, known.record.id, file);
      return { status: 'restored', id: known.record.id };
    }
    return { status: 'added', id: insertNative(db, { file, hash, description }) };
  } catch (e) {
    fs.rmSync(dest, { force: true });
    throw e;
  }
}

// Traduit une panne du système en message utile à qui administre le serveur.
function explain(e, root) {
  const SQLITE_FULL = 13;
  if (e.code === 'ENOSPC' || e.code === 'EDQUOT' || e.errcode === SQLITE_FULL) {
    return new RequestError(507, 'The server disk is full: the file was not added.');
  }
  if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') {
    return new RequestError(500, `The upload folder is not writable: ${depositPath(root)}`);
  }
  return e;
}

// Reçoit le PDF porté par la requête `req` et le catalogue. Renvoie
// `{ status, id }` : `added`, `duplicate` avec la fiche existante, ou `restored`
// si le fichier manquait à une fiche native et lui a été rattaché. Un refus est
// une `RequestError` ; dans tous les cas d'échec, rien ne reste sur le disque.
async function depositPdf(db, req, { root, name }) {
  let tmpPath = null;
  req.on('error', () => {}); // une coupure est vue par `receive` ; après, elle est sans effet
  req.setTimeout(IDLE_TIMEOUT_MS, () => req.destroy());
  try {
    checkRequest(req, name);
    ensureDepositDir(root);
    tmpPath = path.join(depositPath(root), partialName());
    const hash = await receive(req, tmpPath);
    // Le corps est arrivé : le silence du client est normal pendant la suite.
    req.setTimeout(0);

    const { size } = await fs.promises.stat(tmpPath);
    const safe = safeName(name);
    const description = await describePdf(tmpPath, {
      fileName: safe.base + safe.ext, vocab: loadTagVocabulary(db),
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const known = await findKnown(db, root, { hash, size });
      const result = catalogue(db, {
        root, tmpPath, name: safe, hash, known, description,
      });
      if (result) return result;
    }
    throw new RequestError(503, 'The file of the existing record keeps changing. Try again later.');
  } catch (e) {
    if (req.destroyed && !req.complete) throw new RequestError(400, 'Upload interrupted.');
    // Le reste de l'envoi est lu et jeté : fermer la connexion tout de suite
    // ferait perdre la réponse au navigateur, qui n'afficherait qu'une erreur réseau.
    req.resume();
    throw explain(e, root);
  } finally {
    // Sans effet après un ajout, le fichier ayant changé de nom. Un échec ici est
    // rattrapé au démarrage suivant.
    if (tmpPath) await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
  }
}

// Efface les fichiers temporaires laissés par un arrêt brutal. À n'appeler qu'au
// démarrage : pendant un dépôt, ces fichiers sont ceux en cours d'envoi.
function removePartials(root) {
  let names;
  try {
    names = fs.readdirSync(depositPath(root));
  } catch {
    return; // pas encore de dossier de dépôt
  }
  for (const name of names.filter((n) => PARTIAL_RE.test(n))) {
    try {
      fs.unlinkSync(path.join(depositPath(root), name));
    } catch (e) {
      console.warn(`[dépôt] reste non effacé : ${name} (${e.message})`);
    }
  }
}

module.exports = {
  depositPdf, removePartials, DEPOSIT_DIR, MAX_BYTES,
};
