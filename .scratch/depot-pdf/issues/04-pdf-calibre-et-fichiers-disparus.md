# 04: Reconnaître les PDF de Calibre et les fichiers disparus

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** Déposer un PDF déjà présent via Calibre ouvre sa fiche. Redéposer un PDF dont le fichier a disparu du disque le rattache à sa fiche native, corrections comprises. Déposer pendant un scan est sans risque.

Règles de comparaison : sections « Doublons » et « Cohabitation avec le scan et l'indexation » de la spec.

**Blocked by:** 02 (Déposer un PDF)

**Status:** implemented

- [x] PDF identique à celui d'une fiche Calibre : statut `duplicate`, fiche Calibre renvoyée, aucun fichier ajouté
- [x] PDF de même taille qu'un PDF Calibre mais de contenu différent : ajouté normalement
- [x] Fiche native dont le fichier est absent, déjà marquée manquante ou non : statut `restored`, fichier gardé, fiche à son nouvel emplacement et plus manquante, corrections conservées
- [x] Fiche Calibre dont le fichier est absent : une nouvelle fiche est créée
- [x] Dépôt pendant un scan, y compris d'un contenu que ce scan va rencontrer ailleurs : le scan aboutit, une seule fiche, aucun faux « manquant »
