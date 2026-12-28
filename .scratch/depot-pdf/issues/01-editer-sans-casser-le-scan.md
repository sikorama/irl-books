# 01: Éditer une fiche sans casser le scan

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** L'utilisateur édite n'importe quelle fiche de document, puis lance un scan : ni erreur, ni doublon. L'origine de la fiche (Calibre ou native) ne change plus ; « éditée à la main » devient une information distincte, visible dans le panneau détail. Les fiches déjà touchées par le bug sont réparées au démarrage, sans action de sa part.

Ce ticket pose aussi le socle de tests du dépôt : `node:test`, serveur réel dans un processus séparé, base, index et bibliothèque temporaires, port libre, `--http`. Voir « Testing Decisions » de la spec.

**Blocked by:** None (can start immediately)

**Status:** implemented

- [x] Éditer une fiche native puis scanner : le scan aboutit, la fiche garde ses corrections, aucune fiche n'est ajoutée
- [x] Éditer deux documents natifs du même dossier : les deux éditions sont acceptées
- [x] Éditer une fiche Calibre puis scanner : aucun doublon n'est créé
- [x] Renommer sur le disque le fichier d'une fiche native éditée puis scanner : la fiche suit le fichier
- [x] Au démarrage, une fiche d'origine `manual` redevient `calibre` si elle a un identifiant Calibre, `native` sinon, et est marquée éditée ; un second démarrage ne change rien
- [x] L'API expose l'origine et le marqueur d'édition
- [x] Les tests se lancent par une seule commande, sans dépendance ni accès au réseau, et cette commande est documentée dans le README
