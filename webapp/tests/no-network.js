'use strict';

// Préchargé dans chaque serveur de test : aucun test ne sort sur le réseau. Un
// test qui a besoin des catalogues en ligne précharge en plus son propre module
// (option `preload` de `startApp`), qui remplace ce `fetch`.
globalThis.fetch = async (url) => {
  throw new Error(`accès réseau interdit pendant les tests : ${url}`);
};
