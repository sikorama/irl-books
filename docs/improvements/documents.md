# Collection numérique

## Questions à trancher

- Changer le genre en masse (`/api/documents/set-genre`, `/api/books/set-genre`, `webapp/server.js`) ne marque pas la fiche « éditée à la main ». Le faut-il ?

## Bugs

- Bilan du scan : le nombre de fichiers manquants reste à 0 dans l'interface. Il est calculé après le dernier événement de progression, et `webapp/server.js` ne recopie pas le résultat final de `scanNative`.
- Bilan d'un dépôt de plusieurs PDF : « Open record » ne fait rien, sans message, si la fiche a été supprimée depuis (`DocDetail.open`, `webapp/public/doc-detail.js`, ignore le 404).
- Fichier du dossier de dépôt remplacé sur place par un autre, sans scan depuis : supprimer l'ancienne fiche effacerait le nouveau fichier, pas encore catalogué. `belongsToAnother` (`webapp/lib/deletion.js`) n'épargne qu'un fichier qui a déjà sa fiche (lu dans le code, non reproduit).
- Doublon natif rangé dans un dossier Calibre : redéposer son contenu efface son marqueur « manquant » jusqu'au scan suivant (`webapp/lib/deposit.js`, lu dans le code, non reproduit).
