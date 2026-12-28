# 03: Supprimer un document déposé

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** Depuis la fiche d'un document déposé, « Delete » efface définitivement le fichier et la fiche, après une confirmation qui le dit. Le bouton n'apparaît pas pour un fichier situé hors du dossier de dépôt, et l'API refuse la demande.

**Blocked by:** 02 (Déposer un PDF)

**Status:** implemented

- [x] Supprimer un document déposé : le fichier, la fiche et l'entrée d'index disparaissent, un scan ne le fait pas revenir
- [x] Fichier rangé dans un sous-dossier du dossier de dépôt : suppression permise
- [x] Fiche Calibre, ou fiche native hors du dossier de dépôt : 403, fichier et fiche intacts
- [x] La fiche expose `deletable`, seul critère d'affichage du bouton
- [x] Fichier déjà absent du disque : la fiche est supprimée sans erreur
- [x] Échec d'effacement du fichier : erreur renvoyée, fiche conservée
- [x] Suppression pendant un scan ou une indexation : ni erreur, ni retour du document dans la base ou dans l'index
- [x] Le même PDF peut être déposé de nouveau après suppression
