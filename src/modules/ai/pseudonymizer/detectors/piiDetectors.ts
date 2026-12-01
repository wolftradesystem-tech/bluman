/**
 * Rilevatori regex per identificativi e dati sensibili (PII).
 * Spec v2.3 §14.3 (WP5).
 */

export interface PiiDetectorRule {
  type: 'CF' | 'PIVA' | 'IBAN' | 'EMAIL' | 'PHONE' | 'DOC_NUMBER';
  regex: RegExp;
  placeholderPrefix: string;
}

export const PII_DETECTORS: readonly PiiDetectorRule[] = [
  // Email
  {
    type: 'EMAIL',
    regex: /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g,
    placeholderPrefix: 'EMAIL',
  },
  // IBAN (con o senza spazi)
  {
    type: 'IBAN',
    regex: /\b[A-Z]{2}[0-9]{2}(?:[ ]?[A-Z0-9]{4}){4,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g,
    placeholderPrefix: 'IBAN',
  },
  // Codice Fiscale Italiano
  {
    type: 'CF',
    regex: /\b[A-Z]{6}[0-9LMNPQRSTUV]{2}[A-EHLMPR-T][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]\b/gi,
    placeholderPrefix: 'CODICE_FISCALE',
  },
  // Partita IVA (IT12345678901 o 11 cifre numeriche isolate)
  {
    type: 'PIVA',
    regex: /\b(?:IT)?[0-9]{11}\b/gi,
    placeholderPrefix: 'PARTITA_IVA',
  },
  // Numero di Telefono internazionale o nazionale
  {
    type: 'PHONE',
    regex: /(?:\+\d{1,4}[ \t-]?)?(?:\(?\d{2,4}\)?[ \t-]?)?\d{3,4}[ \t-]?\d{3,4}\b/g,
    placeholderPrefix: 'TELEFONO',
  },
  // Numero documento (Passaporto o Carta d'Identità es. CA12345AA o YA1234567)
  {
    type: 'DOC_NUMBER',
    regex: /\b[A-Z]{2}[0-9]{5,7}[A-Z]{0,2}\b/gi,
    placeholderPrefix: 'DOC_NUMERO',
  },
];
