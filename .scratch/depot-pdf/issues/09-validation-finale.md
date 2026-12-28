# 09: Validation finale

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** Rien. Vérifications à la main, regroupées des tickets 01 à 08 (numéro d'origine entre parenthèses).

**Blocked by:** None (can start immediately)

**Status:** ready-for-human

- [ ] (01) le panneau détail affiche l'origine et le marqueur d'édition
- [ ] (02) dépôt depuis un ordinateur et depuis un téléphone, progression affichée, fiche ouverte à la fin, messages d'erreur lisibles
- [ ] (03) confirmation, fermeture du panneau et grille rafraîchie, sur la page Documents et sur le catalogue principal
- [ ] (04) l'interface dit si le fichier était déjà présent ou a été rattaché
- [ ] (05) rendu net et bien proportionné dans la grille et dans le panneau détail
- [ ] (06) comparaison des valeurs, champs vides cochés d'avance et champs remplis non cochés, choix entre plusieurs ISBN
- [ ] (06) après un dépôt sans ISBN, rien ne s'affiche ; sur demande explicite sans résultat, un message l'explique
- [ ] (06) fonctionne sur la page Documents et sur le catalogue principal
- [ ] (08) sélection multiple et glisser-déposer envoient tous les fichiers, l'un après l'autre
- [ ] (08) chaque fichier montre sa progression, puis son résultat (ajouté, déjà présent, rattaché, erreur) avec un lien vers la fiche
- [ ] (08) un fichier en erreur n'arrête pas les suivants
- [ ] (08) un seul fichier glissé-déposé ouvre sa fiche
- [ ] (08) déposer un fichier hors de la zone ne fait pas quitter la page
- [ ] (08) la grille est à jour à la fin du lot
- [ ] (08) quitter la page pendant un envoi demande confirmation

Jamais essayé jusqu'ici, à couvrir en priorité :

- [ ] (02) Dépôt depuis un vrai téléphone, en HTTPS
- [ ] (05) Couvertures de vrais PDF, sur un écran à haute densité
- [ ] (06) Recherche avec les vrais catalogues en ligne
- [ ] (08) Glisser-déposer depuis un gestionnaire de fichiers, sous Firefox ou Safari
