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
`docs-fts.db` (FTS5, alimenté par `pdftotext`), interrogé par
`GET /api/documents?q=…&in_text=1`. Un document déposé y entre de lui-même ;
les autres, par une indexation lancée depuis l'UI ou par `index-text.js`.

## Dépôt (documents)

**Dépôt**
Ajout d'un PDF depuis le site : le fichier est envoyé au serveur, rangé dans le
dossier de dépôt, et sa fiche créée aussitôt. À ne pas confondre avec un
**import**, réservé à la reprise d'une base externe (Calibre, Alexandria), ni
avec un **scan**, qui catalogue des fichiers déjà présents sur le disque.

**Dossier de dépôt**
Sous-dossier réservé de `LIBRARY_ROOT` (`Uploads/`), seul endroit où
l'application écrit et supprime des fichiers.

**Origine**
D'où vient la fiche d'un document (Calibre ou natif). Elle ne change jamais ;
qu'une fiche ait été **éditée à la main** est une information distincte.

## Décisions actées

- L'application n'écrit de fichiers que dans le **dossier de dépôt**. Partout
  ailleurs sous `LIBRARY_ROOT`, elle est en **lecture seule** : jamais de
  renommage, déplacement ou écriture de fichier utilisateur. Toute donnée
  dérivée (couverture, cache) vit dans `library.db` ou un dossier de
  travail séparé, jamais mêlée aux PDF de l'utilisateur.
- Un rescan de routine ne touche jamais un document déjà connu (empreinte
  inchangée ⇒ rien à refaire) : pas de fonction « ré-extraire les
  métadonnées » en v1, la correction manuelle via l'UI suffit.
- Fichier disparu (empreinte introuvable au rescan, même si un autre contenu a
  pris son emplacement) ⇒ fiche marquée **manquante**, jamais supprimée
  automatiquement (cohérent avec `document_files.missing`). Une purge en masse
  pourra être ajoutée plus tard si le nombre de fiches manquantes le justifie.
- Plusieurs fichiers de même empreinte ⇒ une seule fiche, qui garde son
  emplacement tant que son fichier y est ; les copies sont ignorées.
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
- **Dépôt** : PDF uniquement (contrôlé sur le contenu), 1 Go au plus par
  fichier, fiche créée dès la fin de l'envoi puis corrigée à la main. Un PDF au
  contenu déjà catalogué, natif ou Calibre, n'est pas gardé : la fiche
  existante s'ouvre. Si cette fiche est native et **manquante**, le fichier est
  gardé et lui est rattaché.
- **Rangement des dépôts** : dossier plat, nom d'origine conservé, suffixe
  « (2) » en cas de collision. Corriger un titre ne renomme pas le fichier.
- **Suppression** : définitive (fiche et fichier), et seulement si le fichier
  est dans le dossier de dépôt. Ailleurs, l'application n'efface rien.
- **Métadonnées par ISBN** : proposées à côté des valeurs actuelles, jamais
  appliquées sans choix de l'utilisateur.
- **Index plein texte des dépôts** : automatique, en arrière-plan, à la suite
  d'une indexation en cours. Un échec est noté sur la fiche (`text_error`). Un
  dépôt encore en attente à l'arrêt du serveur est repris par l'indexation
  suivante, pas au redémarrage.
- Le site n'a **pas d'authentification** : il n'est joignable que depuis le
  réseau local. L'exposer sur Internet demande de revoir ce choix.
- **Couverture** : page 1 du PDF pour tout nouveau document natif (dépôt ou
  scan), placeholder généré (`lib/cover-gen.js`) si le rendu échoue. Les fiches
  existantes gardent la leur.
- **Tags** : jamais créés depuis `/Keywords` du PDF. Seule exception : un
  fragment de `/Keywords` (découpé sur `,`/`;`) qui matche **exactement**
  (insensible à la casse) un tag déjà présent ailleurs dans `documents.tags`
  (Calibre + natif confondus) est repris ; tout fragment sans correspondance
  est jeté silencieusement — jamais de nouveau tag inventé.
