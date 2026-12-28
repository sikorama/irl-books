# 05: Page 1 en couverture

**Spec:** `docs/specs/depot-pdf.md`

**What to build:** Tout nouveau document natif, déposé ou trouvé par le scan, a la page 1 de son PDF en couverture. Si elle ne peut pas être rendue, l'image générée la remplace.

**Blocked by:** 02 (Déposer un PDF)

**Status:** implemented

- [x] Document déposé : la couverture servie est le rendu de la page 1
- [x] Nouveau document trouvé par le scan : même résultat
- [x] PDF illisible, délai dépassé ou poppler absent : couverture générée, l'ajout réussit
- [x] Les couvertures des fiches existantes ne changent pas, y compris après un rescan
- [x] La taille de l'image reste adaptée à la grille, quel que soit le format de la page
