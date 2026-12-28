# 02: Déposer un PDF

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** Sur la page Documents, « Add PDF » envoie un fichier au serveur. Il est rangé dans le dossier de dépôt sous son nom d'origine, sa fiche est créée avec les métadonnées du PDF, et elle s'ouvre pour correction. Le document se consulte, se télécharge, se filtre et s'édite comme les autres.

Préparation : extraire du scan le catalogage d'un fichier, partagé ensuite par le scan et le dépôt, à comportement constant. La couverture est l'image générée (page 1 : ticket 05).

Contrat de l'API, écriture au fil de l'eau, fichier temporaire caché et nettoyage du nom : section « Dépôt » de la spec.

**Blocked by:** 01 (Éditer une fiche sans casser le scan)

**Status:** implemented

- [x] Déposer un PDF sans ISBN : 201, statut `added`, fichier dans le dossier de dépôt, fiche préremplie (titre, auteur, pages)
- [x] Titre du PDF absent ou générique : le nom du fichier sert de titre
- [x] Un scan lancé ensuite ne crée, ne déplace et ne marque rien
- [x] PDF de même contenu qu'une fiche native présente sur le disque : statut `duplicate`, fiche existante renvoyée, aucun fichier ajouté
- [x] Contenu différent mais même nom : les deux fichiers coexistent, le second avec le suffixe « (2) »
- [x] Nom hostile (`../`, caractères de contrôle, point initial) : le fichier reste dans le dossier de dépôt, sous un nom sûr
- [x] Fichier qui n'est pas un PDF : 400 ; type autre que `application/pdf` : 415 ; aucun reste sur le disque
- [x] Taille annoncée ou reçue au-delà de la limite : 413, aucun reste sur le disque ; limite de 1 Go, réglable par variable d'environnement
- [x] Envoi coupé : ni fiche ni fichier ; les restes d'un arrêt brutal sont effacés au démarrage
- [x] Le corps de la requête n'est jamais gardé entier en mémoire
- [x] Dossier de dépôt non accessible en écriture : erreur explicite ; disque plein : 507
- [x] Sans poppler, le dépôt réussit avec le nom du fichier pour titre
- [x] README : section sur la collection numérique (dépôt, scan, volume monté en écriture, réseau local uniquement)
- [x] Commentaires du code et du Dockerfile sur la lecture seule stricte et l'arborescence Calibre mis à jour
