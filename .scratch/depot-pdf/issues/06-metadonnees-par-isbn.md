# 06: Métadonnées par ISBN

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** « Find metadata by ISBN », sur toute fiche de document, cherche la notice dans les catalogues en ligne et l'affiche à côté des valeurs actuelles. L'utilisateur coche ce qu'il reprend. Si le champ ISBN est vide, l'ISBN est cherché dans le PDF. Après le dépôt d'un seul fichier, la recherche se lance seule.

Règles de détection et champs proposés : section « Métadonnées par ISBN » de la spec. Les catalogues sont simulés dans les tests.

**Blocked by:** 02 (Déposer un PDF)

**Status:** implemented

- [x] ISBN valide dans les dix premières pages : trouvé et normalisé en ISBN-13
- [x] Plusieurs ISBN : tous renvoyés, sans doublon entre formes 10 et 13
- [x] Clé de contrôle fausse, ou suite de dix chiffres sans mention « ISBN » : ignorée
- [x] PDF sans ISBN ou sans texte : liste vide, sans erreur
- [x] Les catalogues ne reçoivent que l'ISBN
- [x] Les champs choisis sont enregistrés par l'édition existante, les autres restent inchangés
