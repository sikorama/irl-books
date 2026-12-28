'use strict';

// Repérage des ISBN dans le texte d'un PDF. Un ISBN-13 se reconnaît seul : son
// préfixe et sa clé suffisent. Un ISBN-10 n'a qu'une clé, qu'un nombre de dix
// chiffres sur onze possède par hasard : il doit suivre la mention « ISBN ».

const { cleanIsbn, isbn10to13, isbn13to10 } = require('./lookup.js');

// Entre deux chiffres d'un ISBN : des espaces ou des tirets, dans toutes les
// variantes qu'une mise en page produit (insécable, demi-cadratin, trait
// conditionnel…), y compris une fin de ligne.
const SEP = '[\\s\\u00AD\\u2010-\\u2015\\u2212-]{0,3}';

// 979-0 est réservé à la musique imprimée (ISMN).
const ISBN13 = `(?:978|979(?!${SEP}0))(?:${SEP}\\d){10}(?!\\d)`;
const ISBN10 = `\\d(?:${SEP}\\d){8}${SEP}[\\dXx](?![\\dXx])`;

// Entre la mention et le numéro : ponctuation, « n° », précision entre
// parenthèses. Pas de mot quelconque, sinon un numéro de téléphone passerait.
// Répétitions bornées : le texte vient d'un PDF quelconque, et une longue suite
// d'espaces ferait sinon tourner la recherche sans fin, serveur bloqué.
const AFTER_MENTION = '[\\s:.#-]{0,4}(?:n[°ºo]\\.?)?[\\s:.-]{0,4}(?:\\([^)\\d]{0,30}\\))?[\\s:.-]{0,4}';

// Les motifs sont dans une anticipation `(?=…)` pour que les recherches se
// chevauchent : un nombre écarté ne cache pas l'ISBN qui commence plus loin.
const PATTERNS = [
  new RegExp(`(?<!\\d)(?=(${ISBN13}))`, 'g'),
  // « ISBN-10 » ou « ISBN 10 » : ce 10 n'appartient pas au numéro. Sans cette
  // étiquette, le motif suivant s'applique ; la clé départage les deux. Le
  // `(?=\d)` en tête évite de relire en arrière à chaque caractère du texte.
  new RegExp(`(?=\\d)(?<=ISBN[\\s-]?10${AFTER_MENTION})(?<!\\d)(?=(${ISBN10}))`, 'gi'),
  new RegExp(`(?=\\d)(?<=ISBNs?${AFTER_MENTION})(?!${ISBN13})(?=(${ISBN10}))`, 'gi'),
];

function checkedIsbn13(raw) {
  const clean = cleanIsbn(raw);
  const isbn13 = clean.length === 10 ? isbn10to13(clean) : clean;
  if (clean.length === 10) return isbn13to10(isbn13) === clean ? isbn13 : null;
  const sum = [...clean].reduce((acc, digit, i) => acc + Number(digit) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0 ? clean : null;
}

// Les ISBN valides, en ISBN-13, sans doublon, dans l'ordre du texte.
function findIsbns(text) {
  const found = PATTERNS
    .flatMap((re) => [...text.matchAll(re)])
    .sort((a, b) => a.index - b.index)
    .map((m) => checkedIsbn13(m[1]))
    .filter(Boolean);
  return [...new Set(found)];
}

module.exports = { findIsbns };
