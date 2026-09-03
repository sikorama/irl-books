'use strict';

// Scan natif (sans Calibre) : catalogue directement les PDF de `LIBRARY_ROOT`.
//
// Usage:
//   node scan-native.js --root /library
//   node scan-native.js --root /library --dry-run

const path = require('path');
const fs = require('fs');
const { openDb, LIBRARY_ROOT } = require('./lib/db.js');
const { scanNative } = require('./lib/native-scan.js');

function parseArgs(argv) {
  const args = { root: LIBRARY_ROOT, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--root') args.root = argv[++i];
    else if (arg.startsWith('--')) {
      console.error(`Option inconnue : ${arg}`);
      process.exit(1);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root);
  if (!fs.existsSync(root)) {
    console.error(`Racine introuvable : ${root}`);
    console.error('Indiquez-la avec --root, ou via la variable LIBRARY_ROOT.');
    process.exit(1);
  }

  const db = openDb();
  const started = Date.now();
  let lastTick = 0;

  const result = await scanNative(db, {
    root,
    dryRun: args.dryRun,
    onProgress: (event, stats) => {
      if (event.status === 'start') {
        console.log(`${stats.total} PDF trouvé(s) sous ${root}.`);
        return;
      }
      if (stats.processed - lastTick < 20 && stats.processed !== stats.total) return;
      lastTick = stats.processed;
      process.stdout.write(`\r  ${stats.processed}/${stats.total}…`);
    },
  });

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  process.stdout.write('\r');
  console.log(`${args.dryRun ? '[dry-run] ' : ''}Scan terminé en ${elapsed}s`);
  console.log(`  ${result.added} nouveaux, ${result.moved} déplacés/renommés, `
    + `${result.upToDate} déjà à jour, ${result.missing} marqués manquants`);
  if (result.extractionFailed) {
    console.log(`  ${result.extractionFailed} échec(s) d'extraction pdfinfo (repli sur le nom de fichier)`);
  }
  if (result.nonPdf) console.log(`  ${result.nonPdf} fichier(s) non-PDF signalé(s), aucune fiche créée`);

  if (result.report.added.length) {
    console.log('\nNouveaux documents :');
    for (const r of result.report.added.slice(0, 20)) console.log(`  ${r.title} — ${r.file}`);
    if (result.report.added.length > 20) console.log(`  … et ${result.report.added.length - 20} autres`);
  }
  if (result.report.moved.length) {
    console.log('\nDéplacés/renommés :');
    for (const r of result.report.moved.slice(0, 20)) console.log(`  [${r.id}] ${r.from} → ${r.to}`);
    if (result.report.moved.length > 20) console.log(`  … et ${result.report.moved.length - 20} autres`);
  }
  if (result.report.nonPdf.length) {
    console.log('\nFichiers non-PDF (aucune fiche créée, à convertir si pertinent) :');
    for (const f of result.report.nonPdf.slice(0, 20)) console.log(`  ${f}`);
    if (result.report.nonPdf.length > 20) console.log(`  … et ${result.report.nonPdf.length - 20} autres`);
  }
  if (result.report.extractionFailed.length) {
    console.log('\nÉchecs d\'extraction pdfinfo :');
    for (const f of result.report.extractionFailed.slice(0, 20)) console.log(`  ${f.file} — ${f.error}`);
    if (result.report.extractionFailed.length > 20) {
      console.log(`  … et ${result.report.extractionFailed.length - 20} autres`);
    }
  }
}

main();
