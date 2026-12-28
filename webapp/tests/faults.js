'use strict';

// Préchargé dans le serveur de test (option `preload` de `startApp`) pour
// provoquer des pannes impossibles à obtenir par l'API. La variable FAULT
// choisit laquelle :
//   disk-full  l'écriture d'un fichier déposé échoue après 100 octets, faute de place
//   insert     l'insertion d'une fiche échoue après l'écriture du fichier
//   move       le rattachement d'une fiche échoue après l'écriture du fichier
//   idle       les délais d'inactivité des requêtes sont ramenés à 200 ms

const fs = require('fs');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');

const faults = {
  'disk-full': () => {
    const { open } = fs.promises;
    fs.promises.open = async (...args) => {
      const handle = await open(...args);
      const { appendFile } = handle;
      handle.appendFile = async (chunk) => {
        await appendFile.call(handle, chunk.subarray(0, 100));
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      };
      return handle;
    };
  },
  insert: () => {
    const { prepare } = DatabaseSync.prototype;
    DatabaseSync.prototype.prepare = function patched(sql) {
      if (/INSERT INTO document_files/.test(sql)) throw new Error('insertion impossible');
      return prepare.call(this, sql);
    };
  },
  move: () => {
    const { prepare } = DatabaseSync.prototype;
    DatabaseSync.prototype.prepare = function patched(sql) {
      if (/UPDATE document_files SET file_name/.test(sql)) throw new Error('rattachement impossible');
      return prepare.call(this, sql);
    };
  },
  idle: () => {
    const { setTimeout: original } = http.IncomingMessage.prototype;
    http.IncomingMessage.prototype.setTimeout = function patched(ms, callback) {
      return original.call(this, Math.min(ms, 200), callback);
    };
  },
};

faults[process.env.FAULT]();
