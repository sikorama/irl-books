# Glossaire — fabula

## Scanner natif (documents)

**Empreinte (fingerprint)**
Hash de contenu (sha256) d'un fichier PDF. C'est l'identité primaire d'un
document scanné nativement — indépendante de son chemin sur disque. Un
renommage ou déplacement du fichier ne change pas son empreinte : le document
reste le même en base. Deux fichiers de contenu identique peuvent porter la
même empreinte (collision assumée, pas un problème à résoudre).
À ne pas confondre avec `calibre_id`, qui identifie une fiche côté Calibre et
ne s'applique qu'aux documents importés par `import-calibre.js`.

**Extraction niveau A**
Lecture du dictionnaire `/Info` d'un PDF via `pdfinfo` (titre, auteur, sujet,
mots-clés). Connu pour être bruité (ex. `Microsoft Word - doc1.doc`) — un
titre qui matche ce genre de motif générique de traitement de texte est
rejeté, avec repli sur le nom de fichier. Ne pas confondre avec l'
**extraction niveau B** (deviner titre/auteurs depuis la mise en page de la
page 1 — heuristique jamais implémentée, hors périmètre du scanner natif).

**Index plein texte**
`docs-fts.db` (FTS5, alimenté par `pdftotext` via `index-text.js`), déjà
existant et déjà branché dans l'UI (`GET /api/documents?q=`). Hors périmètre
du chantier « scanner natif » — reste tel quel, sans dépendre de Calibre.

## Décisions actées

- Le scanner natif est en **lecture seule** sur `LIBRARY_ROOT` : jamais de
  renommage, déplacement ou écriture de fichier utilisateur. Toute donnée
  dérivée (couverture générée, cache) vit dans `library.db` ou un dossier de
  travail séparé, jamais mêlée aux PDF de l'utilisateur.
- Un rescan de routine ne touche jamais un document déjà connu (empreinte
  inchangée ⇒ rien à refaire) : pas de fonction « ré-extraire les
  métadonnées » en v1, la correction manuelle via l'UI suffit.
- Fichier disparu (empreinte introuvable au rescan) ⇒ fiche marquée
  **manquante**, jamais supprimée automatiquement (cohérent avec
  `document_files.missing`). Une purge en masse pourra être ajoutée plus tard
  si le nombre de fiches manquantes le justifie.
- Périmètre v1 : **PDF uniquement**. Un fichier non-PDF sous `LIBRARY_ROOT`
  n'obtient pas de fiche ; il est seulement listé dans le rapport de scan
  (même principe que les documents « sans texte exploitable » côté
  `index-text.js`), pour signaler par exemple un `.docx` à convertir.
- Les PDF scannés nativement vivent dans la **même racine `LIBRARY_ROOT`**
  que ceux gérés par Calibre, rangés librement par l'utilisateur (pas de
  sous-dossier dédié).
- **Cohabitation avec Calibre** : le scanner natif ignore tout chemin déjà
  référencé par une fiche `meta_source='calibre'` (pas de déduplication
  cross-identité, pas de bascule automatique de l'historique — un chantier à
  part si un jour souhaité).
- **Couverture** : placeholder généré (`lib/cover-gen.js`, déjà existant) ;
  pas de miniature de la page 1 en v1.
- **Tags** : jamais créés depuis `/Keywords` du PDF. Seule exception : un
  fragment de `/Keywords` (découpé sur `,`/`;`) qui matche **exactement**
  (insensible à la casse) un tag déjà présent ailleurs dans `documents.tags`
  (Calibre + natif confondus) est repris ; tout fragment sans correspondance
  est jeté silencieusement — jamais de nouveau tag inventé.
- **Index plein texte** (`docs-fts.db`) : existant, déjà branché dans l'UI,
  hors périmètre — non touché par ce chantier.
