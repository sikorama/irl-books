---
label: implemented
---

# Dépôt de PDF via le site

Vocabulaire et décisions de domaine : `GLOSSARY.md` (dépôt, dossier de dépôt, origine, empreinte).

## Problem Statement

La collection numérique vient d'une base Calibre que l'utilisateur n'utilise plus. Il peut ajouter un livre papier depuis le site en scannant son ISBN, mais pas un PDF : il doit copier le fichier sur le serveur par un autre moyen, puis lancer un scan. Rien ne permet non plus de retirer depuis le site un document ajouté par erreur.

De plus, éditer une fiche à la main efface son origine. Le scan suivant s'arrête alors en erreur (fiche native) ou crée un doublon (fiche Calibre), et éditer deux documents natifs du même dossier est refusé. Corriger une fiche après l'avoir ajoutée est pourtant l'usage normal.

## Solution

Depuis la page Documents, l'utilisateur dépose un ou plusieurs PDF. Chaque fichier est rangé dans le dossier de dépôt du serveur, et sa fiche est créée aussitôt avec ce que le PDF dit de lui-même, la page 1 en couverture. Le document se consulte, s'édite et se recherche comme les autres.

Un ISBN n'est jamais exigé. S'il y en a un, dans le PDF ou saisi à la main, le site propose les métadonnées des catalogues en ligne et l'utilisateur choisit celles à reprendre. Un PDF déjà catalogué ouvre sa fiche au lieu d'être ajouté deux fois. Un document déposé peut être supprimé définitivement.

Éditer une fiche ne change plus son origine. Calibre ne sert plus qu'à amorcer une base neuve.

## User Stories

### Déposer

1. As a utilisateur, I want un bouton « Add PDF » sur la page Documents, so that j'ajoute un PDF sans accéder au serveur.
2. As a utilisateur, I want glisser-déposer des PDF sur la page Documents, so that l'ajout soit rapide depuis un ordinateur.
3. As a utilisateur, I want déposer un PDF depuis mon téléphone, so that je ne dépende pas d'un ordinateur.
4. As a utilisateur, I want choisir plusieurs fichiers à la fois, so that je vide un dossier de documents en une opération.
5. As a utilisateur, I want voir la progression de chaque fichier, so that je sache où en est un gros envoi.
6. As a utilisateur, I want déposer un PDF jusqu'à 1 Go, so that mes plus gros documents passent.
7. As a utilisateur, I want qu'un fichier en erreur n'arrête pas les suivants, so that un lot aille à son terme.
8. As a utilisateur, I want un bilan par fichier (ajouté, déjà présent, rattaché, erreur) avec un lien vers la fiche, so that je sache ce qui s'est passé.
9. As a utilisateur, I want que la fiche s'ouvre après le dépôt d'un seul fichier, so that je la corrige tout de suite.
10. As a utilisateur, I want que la fiche existe dès la fin de l'envoi, so that fermer l'onglet ne perde rien.
11. As a utilisateur, I want que le fichier garde son nom d'origine, so that je le reconnaisse sur le disque.
12. As a utilisateur, I want que deux fichiers différents de même nom coexistent, so that aucun ne soit écrasé.
13. As a utilisateur, I want qu'un fichier qui n'est pas un PDF soit refusé avec un message clair, so that la bibliothèque reste saine.
14. As a utilisateur, I want qu'un fichier trop gros soit refusé avec un message clair, so that je comprenne l'échec.
15. As a utilisateur, I want qu'un envoi interrompu ne laisse ni fiche ni fichier visible, so that je puisse simplement recommencer.
16. As a administrateur, I want une erreur explicite si le dossier de dépôt n'est pas accessible en écriture ou si le disque est plein, so that je corrige le montage ou l'espace.

### Fiche créée

17. As a utilisateur, I want un titre, un auteur et un nombre de pages préremplis depuis le PDF, so that je saisisse le moins possible.
18. As a utilisateur, I want que le nom du fichier serve de titre quand celui du PDF est inexploitable, so that la fiche soit reconnaissable.
19. As a auteur de mes propres PDF, I want déposer un document sans ISBN, so that mes créations soient cataloguées aussi.
20. As a utilisateur, I want la page 1 du PDF en couverture, so that je reconnaisse le document dans la grille.
21. As a utilisateur, I want une couverture générée si la page 1 ne peut pas être rendue, so that la grille reste cohérente.
22. As a utilisateur, I want que les nouveaux documents trouvés par le scan aient aussi la page 1 en couverture, so that les deux voies donnent le même résultat.
23. As a utilisateur, I want que les couvertures existantes ne changent pas, so that ma collection reste stable.
24. As a utilisateur, I want consulter, télécharger, filtrer et éditer un document déposé comme les autres, so that je n'aie qu'une façon de faire.
25. As a utilisateur, I want retrouver un document déposé par son contenu sans lancer d'indexation, so that la recherche soit toujours à jour.
26. As a utilisateur, I want que l'indexation ne retarde pas l'ouverture de la fiche, so that le dépôt reste fluide.

### Doublons et fichiers disparus

27. As a utilisateur, I want qu'un PDF déjà catalogué par dépôt ou par scan ouvre sa fiche, so that je n'aie pas de doublon.
28. As a utilisateur, I want la même chose pour un PDF venu de Calibre, so that l'ancienne collection soit couverte.
29. As a utilisateur, I want que redéposer un PDF disparu du disque le rattache à sa fiche native, so that mes corrections soient conservées.
30. As a utilisateur, I want déplacer moi-même un fichier déposé et que le scan le retrouve, so that je garde la main sur mon rangement.

### Métadonnées par ISBN

31. As a utilisateur, I want un bouton « Find metadata by ISBN » sur toute fiche de document, so that je complète aussi les anciennes.
32. As a utilisateur, I want que l'ISBN soit cherché dans les premières pages quand le champ est vide, so that je n'aie pas à le recopier.
33. As a utilisateur, I want choisir parmi plusieurs ISBN trouvés, so that je prenne la bonne édition.
34. As a utilisateur, I want voir les valeurs trouvées à côté des valeurs actuelles et cocher celles à reprendre, so that rien ne soit écrasé à mon insu.
35. As a utilisateur, I want que cette recherche se lance seule après le dépôt d'un seul fichier, so that l'ajout d'un livre soit presque automatique.
36. As a utilisateur, I want n'être pas dérangé si aucun ISBN n'est trouvé après un dépôt, so that je remplisse la fiche à la main.
37. As a utilisateur, I want un message clair si je demande la recherche et qu'aucun ISBN ou aucune notice n'est trouvé, so that je sache quoi faire.
38. As a utilisateur soucieux de confidentialité, I want que les catalogues ne reçoivent que l'ISBN, so that le contenu de mes documents reste chez moi.

### Supprimer

39. As a utilisateur, I want supprimer un document déposé, so that je corrige une erreur.
40. As a utilisateur, I want une confirmation qui dit que le fichier sera effacé définitivement, so that je ne le fasse pas par mégarde.
41. As a utilisateur, I want que la suppression ne soit pas proposée pour un fichier hors du dossier de dépôt, so that mes fichiers ne risquent rien.
42. As a utilisateur, I want qu'un document supprimé disparaisse de la recherche, so that les résultats soient justes.

### Édition, scan et Calibre

43. As a utilisateur, I want éditer une fiche puis lancer un scan sans erreur ni doublon, so that les deux fonctions cohabitent.
44. As a utilisateur, I want éditer plusieurs documents du même dossier, so that toutes mes corrections soient acceptées.
45. As a utilisateur, I want que les fiches déjà touchées par le bug soient réparées au démarrage, so that je n'aie rien à faire.
46. As a utilisateur, I want déposer un PDF pendant un scan ou une indexation, so that je n'aie pas à attendre.
47. As a utilisateur, I want pouvoir repartir d'une base neuve et importer une base Calibre, so that cette voie reste ouverte.

## Implementation Decisions

### Origine et édition

- L'origine d'une fiche (`calibre` ou `native`) n'est plus jamais modifiée par une édition. Une nouvelle colonne indique que la fiche a été éditée à la main.
- Migration idempotente à l'ouverture de la base : toute fiche d'origine `manual` devient `calibre` si elle porte un identifiant Calibre, `native` sinon, et est marquée éditée.
- La fiche renvoyée par l'API expose l'origine et le marqueur d'édition ; le panneau détail affiche les deux.

### Catalogage d'un fichier

- Cataloguer un PDF natif (empreinte, métadonnées, tags connus, couverture, insertion) est extrait du scan dans un module commun au scan et au dépôt. Les règles existantes ne changent pas : rejet des titres génériques, aucun tag inventé.
- La couverture est le rendu de la page 1 par `pdftoppm`, à une taille adaptée à la grille, stockée en base. En cas d'échec, de délai dépassé ou d'outil absent : couverture générée.
- Sans poppler, un dépôt réussit quand même, avec le nom du fichier pour titre et une couverture générée.

### Dépôt

- `POST /api/documents/deposit?name=<nom>` : un fichier par requête, corps brut. Le type `application/pdf` est exigé, ce qui empêche aussi un autre site web d'écrire sur le serveur depuis le navigateur sans contrôle CORS préalable.
- Le corps est écrit au fil de l'eau sur le disque, jamais gardé en mémoire ; l'empreinte est calculée pendant l'écriture.
- Le fichier est écrit sous un nom temporaire caché dans le dossier de dépôt (le scan ignore les noms commençant par un point), puis renommé. Il est effacé en cas d'erreur ou de coupure ; les restes d'un arrêt brutal le sont au démarrage.
- Renommage et insertion en base s'enchaînent sans rendre la main. Si l'insertion échoue, le fichier est retiré.
- Le contenu doit porter la signature PDF dans ses premiers octets. La limite de 1 Go est appliquée à la taille annoncée et à la taille reçue.
- Le nom reçu est réduit à un nom de fichier simple : aucun chemin, aucun caractère de contrôle, pas de point initial, extension `.pdf` assurée, longueur bornée. En cas de collision : « nom (2).pdf », puis (3)…
- Le dossier de dépôt est `Uploads/` sous `LIBRARY_ROOT`, créé au premier dépôt.
- Réponse : la fiche et un statut, `added` (201), `duplicate` ou `restored` (200). Erreurs : 400 (pas un PDF, nom absent), 413 (trop gros), 415 (type refusé), 507 (disque plein), 500 avec un message explicite si le dossier n'est pas accessible en écriture.

### Doublons

- Fiche native de même empreinte dont le fichier est sur le disque : `duplicate`, le fichier reçu est effacé.
- Fiche native de même empreinte dont le fichier est absent : `restored`, le fichier est gardé et l'emplacement de la fiche mis à jour. La présence est vérifiée sur le disque, pas d'après le marqueur en base, qui date du dernier scan.
- Fiches Calibre : seuls les PDF de même taille et présents sur le disque sont comparés par empreinte. Aucune empreinte n'est enregistrée sur la fiche Calibre.

### Cohabitation avec le scan et l'indexation

- Dépôt et suppression restent possibles pendant un scan ou une indexation. Le scan revérifie l'état en base juste avant d'insérer une fiche, et sur le disque avant de marquer un fichier manquant : il ne se fie pas à la photographie prise à son démarrage.
- Après un dépôt `added` ou `restored`, le document est indexé en arrière-plan. Si une indexation tourne, il est traité à sa suite. Un échec est enregistré sur la fiche et n'affecte pas le dépôt.
- Un document supprimé pendant son indexation n'est pas réintroduit dans l'index.

### Métadonnées par ISBN

- `GET /api/documents/:id/isbn-candidates` lit les dix premières pages et renvoie les ISBN valides trouvés, normalisés en ISBN-13 et sans doublon. La clé de contrôle est vérifiée. Un ISBN-10 n'est retenu que précédé de la mention « ISBN », pour écarter les nombres quelconques.
- La recherche de notice réutilise la route ISBN existante, et l'application des champs choisis l'édition existante. Aucun stockage nouveau.
- Champs proposés : titre, auteurs, éditeur, année et ISBN. La couverture des catalogues n'est pas proposée. Un champ vide est coché d'avance, un champ déjà rempli ne l'est pas.
- Après le dépôt d'un seul fichier `added`, la recherche se lance seule et reste silencieuse si elle ne trouve rien.

### Suppression

- `DELETE /api/documents/:id` : réservé aux fiches natives dont le fichier est dans le dossier de dépôt, sous-dossiers compris. Sinon 403. La fiche expose un booléen `deletable`, seul critère d'affichage du bouton.
- Le fichier est effacé d'abord, puis la fiche et son entrée d'index. Un fichier déjà absent n'est pas une erreur ; tout autre échec laisse la fiche en place.

### Interface

- Libellés en anglais, comme le reste du site. Le bouton « Add PDF » et le glisser-déposer sont sur la page Documents seulement.
- Les envois se suivent un par un. Progression par `XMLHttpRequest`, `fetch` ne donnant pas celle de l'envoi.
- Le panneau détail est partagé avec le catalogue principal : la recherche ISBN et la suppression doivent fonctionner et rafraîchir la grille dans les deux pages.

### Documentation

- README : section sur la collection numérique (dépôt, scan, volume monté en écriture, réseau local uniquement).
- Commentaires du code et du Dockerfile qui parlent de lecture seule stricte ou d'une arborescence Calibre : mis à jour.

## Testing Decisions

- Un bon test vérifie un comportement observable : réponse de l'API, fichiers présents sur le disque, résultat d'un scan ou d'une recherche. Il n'inspecte ni fonctions internes ni requêtes SQL.
- **Une seule couture : l'API HTTP.** Le vrai serveur est lancé dans un processus séparé, avec une base, un index et une bibliothèque temporaires fournis par les variables d'environnement existantes, sur un port libre et avec `--http`.
- Outil : `node:test`, sans dépendance. Le dépôt n'a aucun test existant ; ce chantier pose le socle.
- Les catalogues en ligne sont remplacés par un module préchargé dans le processus serveur, qui substitue `fetch`. Aucun test ne sort sur le réseau.
- Les PDF de test sont petits et produits par les tests. Poppler est requis ; un test vérifie le comportement sans lui, en restreignant le `PATH` du serveur.
- Les états antérieurs (fiche Calibre, fiche `manual` d'avant la migration) sont préparés dans la base avant le démarrage du serveur.
- À couvrir en priorité : édition puis scan (natif et Calibre), réparation des fiches, dépôt nominal, doublon natif et Calibre, rattachement, collision de noms, nom hostile (`../`), faux PDF, dépassement de taille, envoi coupé, dépôt pendant un scan, recherche plein texte après dépôt, détection d'ISBN, suppression permise et refusée.
- La limite de taille est réglable par variable d'environnement, pour tester le dépassement sans envoyer 1 Go.
- L'interface (glisser-déposer, progression, choix des champs, confirmation) est vérifiée à la main.

## Out of Scope

- Authentification et exposition sur Internet.
- Formats autres que PDF, OCR.
- Lien entre un PDF et son exemplaire papier de même ISBN.
- Migration des fiches Calibre et de leurs fichiers ; modification du script d'import Calibre.
- Régénération des couvertures existantes.
- Suppression groupée, corbeille, purge des fiches manquantes.
- Déduction du titre ou de l'auteur depuis la mise en page (extraction niveau B).

## Further Notes

- Le bug d'origine a pu laisser des doublons : une fiche Calibre éditée, puis cataloguée de nouveau par un scan. Après la réparation, le scan ignore à nouveau le dossier Calibre et marque ces doublons natifs « manquants ». Ils sont donc repérables par le filtre existant, mais cette spec ne les supprime pas.
- Ordre conseillé : celui des tickets (`.scratch/depot-pdf/issues/`), où la suppression vient tôt pour pouvoir retirer les essais de dépôt.
- Un volume Docker monté en lecture seule empêche le dépôt.
