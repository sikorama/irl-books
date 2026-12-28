# 07: Recherche plein texte immédiate

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** Un document déposé se retrouve par son contenu peu après le dépôt, sans lancer d'indexation. La fiche s'ouvre sans attendre.

**Blocked by:** 02 (Déposer un PDF)

**Status:** implemented

- [x] Après un dépôt, une recherche sur un mot du texte trouve le document, sans autre action
- [x] La réponse au dépôt n'attend pas l'indexation
- [x] Dépôt pendant une indexation : le document est indexé à sa suite, sans action de l'utilisateur
- [x] Lancer une indexation juste après un dépôt : aucune erreur, document indexé
- [x] PDF illisible : le dépôt réussit, l'échec est enregistré sur la fiche. PDF sans texte : ce n'est pas un échec, il est indexé et se retrouve par son titre
- [x] Document supprimé avant ou pendant son indexation automatique : absent de l'index
- [x] Un document rattaché à sa fiche (`restored`, ticket 04) est lui aussi indexé si nécessaire
