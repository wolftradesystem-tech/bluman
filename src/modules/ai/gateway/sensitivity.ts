/**
 * Definizione e regole per i livelli di sensibilità dei dati.
 * Spec v2.3 §4.
 */

export type SensitivityLevel = 'L0' | 'L1' | 'L2' | 'L3';

export interface SensitivityRule {
  level: SensitivityLevel;
  description: string;
  allowedCloud: boolean;
  requiresPseudonymizationForCloud: boolean;
  allowedLocal: boolean;
}

export const SENSITIVITY_MATRIX: Record<SensitivityLevel, SensitivityRule> = {
  L0: {
    level: 'L0',
    description: 'Pubblico o generico (testi normativi, template vuoti)',
    allowedCloud: true,
    requiresPseudonymizationForCloud: false,
    allowedLocal: true,
  },
  L1: {
    level: 'L1',
    description: 'Dati di progetto non identificativi (descrizione struttura con ruoli astratti)',
    allowedCloud: true,
    requiresPseudonymizationForCloud: false,
    allowedLocal: true,
  },
  L2: {
    level: 'L2',
    description: 'Dati identificativi del cliente (nominativi, indirizzi, cariche societarie)',
    allowedCloud: true,
    requiresPseudonymizationForCloud: true, // Ammesso su Claude SOLO con pseudonimizzazione deterministica
    allowedLocal: true,
  },
  L3: {
    level: 'L3',
    description: 'Documenti d’identità, KYC, estratti conto, UBO, passaporti',
    allowedCloud: false, // VIETATO ASSOLUTO su Cloud
    requiresPseudonymizationForCloud: false,
    allowedLocal: true, // Solo elaborazione locale
  },
};

export function canProcessWithProvider(
  level: SensitivityLevel,
  provider: 'claude' | 'local',
  isPseudonymized: boolean,
): { allowed: boolean; reason?: string } {
  const rule = SENSITIVITY_MATRIX[level];
  if (!rule) {
    return { allowed: false, reason: `Livello di sensibilità sconosciuto: ${level}` };
  }

  if (provider === 'claude') {
    if (!rule.allowedCloud) {
      return {
        allowed: false,
        reason: `Dati di livello ${level} non possono essere elaborati su provider cloud (ammesso solo locale).`,
      };
    }
    if (rule.requiresPseudonymizationForCloud && !isPseudonymized) {
      return {
        allowed: false,
        reason: `Dati di livello ${level} richiedono pseudonimizzazione preventiva obbligatoria prima dell'invio a Claude.`,
      };
    }
    return { allowed: true };
  }

  if (provider === 'local') {
    if (!rule.allowedLocal) {
      return { allowed: false, reason: `Elaborazione locale non consentita per il livello ${level}.` };
    }
    return { allowed: true };
  }

  return { allowed: false, reason: `Provider non supportato: ${provider}` };
}
