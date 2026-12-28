'use strict';

// Refus prévu d'une requête, avec le code HTTP et un message destinés à
// l'utilisateur. Toute autre erreur est une panne.
class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { RequestError };
