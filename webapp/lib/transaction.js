'use strict';

// Exécute `write` (synchrone) dans une transaction et renvoie son résultat ;
// tout est annulé s'il échoue. `immediate` prend le verrou d'écriture d'entrée,
// donc avant que `write` commence.
function transaction(db, write, { immediate = false } = {}) {
  db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    // Sur disque plein, SQLite a pu annuler la transaction de lui-même : l'échec
    // du ROLLBACK ne doit pas masquer l'erreur d'origine.
    try { db.exec('ROLLBACK'); } catch { /* déjà annulée */ }
    throw e;
  }
}

module.exports = { transaction };
