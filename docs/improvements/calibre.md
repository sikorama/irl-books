# Import Calibre

## Bugs

- `import-calibre.js --refresh-meta` écrase les métadonnées des fiches éditées à la main : `updateMetaStmt` (`webapp/lib/calibre-import.js`) ne tient pas compte de la colonne `edited`.
