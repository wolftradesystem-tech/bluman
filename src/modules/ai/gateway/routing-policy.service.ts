/**
 * Servizio di routing policy per l'instradamento delle richieste AI.
 * Spec v2.3 §4, §14.3 (WP4).
 *
 * Regole:
 * - Se non esiste una policy per (tenantId, taskType), il task è BLOCCATO (default restrittivo).
 * - Nessun degrado silenzioso: se la combinazione sensibilità x provider non è permessa, il task è BLOCCATO con motivo chiaro.
 * - Claude accetta al massimo L2 con pseudonimizzazione obbligatoria. L3 è tassativamente rifiutato su Claude.
 */

import { prisma } from '../../../util/prismaClient.js';
import {
  canProcessWithProvider,
  type SensitivityLevel,
} from './sensitivity.js';
import type { AiProviderType } from '../providers/provider.interface.js';

export interface RoutingDecision {
  allowed: boolean;
  status?: 'ROUTED' | 'BLOCKED';
  provider?: AiProviderType;
  pseudonymize?: boolean;
  requireApproval?: boolean;
  blockedReason?: string;
}

export interface RoutingPolicyStore {
  findPolicy(tenantId: string, taskType: string): Promise<{
    allowedProviders: string[];
    maxSensitivity: string;
    requireApproval: boolean;
  } | null>;
}

export class DefaultRoutingPolicyStore implements RoutingPolicyStore {
  async findPolicy(tenantId: string, taskType: string) {
    const policy = await prisma.aiRoutingPolicy.findUnique({
      where: {
        tenantId_taskType: {
          tenantId,
          taskType,
        },
      },
    });

    if (!policy) return null;

    return {
      allowedProviders: Array.isArray(policy.allowedProviders)
        ? (policy.allowedProviders as string[])
        : [],
      maxSensitivity: policy.maxSensitivity,
      requireApproval: policy.requireApproval,
    };
  }
}

const SENSITIVITY_ORDER: Record<SensitivityLevel, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
};

export class RoutingPolicyService {
  constructor(private readonly store: RoutingPolicyStore = new DefaultRoutingPolicyStore()) {}

  async decide(
    tenantId: string,
    taskType: string,
    requestedSensitivity: SensitivityLevel,
  ): Promise<RoutingDecision> {
    const policy = await this.store.findPolicy(tenantId, taskType);

    // 1. Regola di default restrittiva: se manca la policy, blocco
    if (!policy) {
      return {
        allowed: false,
        status: 'BLOCKED',
        blockedReason: `Nessuna policy di instradamento AI configurata per il tenant «${tenantId}» e il task «${taskType}».`,
      };
    }

    // 2. Controllo tetto massimo di sensibilità autorizzato per la policy
    const policyMaxLevel = (policy.maxSensitivity as SensitivityLevel) || 'L0';
    const policyMaxOrder = SENSITIVITY_ORDER[policyMaxLevel] ?? 0;
    const requestedOrder = SENSITIVITY_ORDER[requestedSensitivity] ?? 99;

    if (requestedOrder > policyMaxOrder) {
      return {
        allowed: false,
        status: 'BLOCKED',
        blockedReason: `Sensibilità richiesta (${requestedSensitivity}) superiore al livello massimo autorizzato dalla policy (${policyMaxLevel}).`,
      };
    }

    // 3. Valutazione provider ammessi
    const allowedProviders = policy.allowedProviders as AiProviderType[];
    if (!allowedProviders || allowedProviders.length === 0) {
      return {
        allowed: false,
        status: 'BLOCKED',
        blockedReason: `Nessun provider abilitato nella policy per il task «${taskType}».`,
      };
    }

    // Priorità: se 'claude' è consentito ed idoneo, si seleziona Claude
    if (allowedProviders.includes('claude')) {
      const needsPseudo = requestedSensitivity === 'L2';
      const check = canProcessWithProvider(requestedSensitivity, 'claude', needsPseudo);

      if (check.allowed) {
        return {
          allowed: true,
          status: 'ROUTED',
          provider: 'claude',
          pseudonymize: needsPseudo,
          requireApproval: policy.requireApproval,
        };
      }
    }

    // Se Claude non è idoneo (es. dati L3) o non ammesso, prova con 'local'
    if (allowedProviders.includes('local')) {
      const check = canProcessWithProvider(requestedSensitivity, 'local', false);
      if (check.allowed) {
        return {
          allowed: true,
          status: 'ROUTED',
          provider: 'local',
          pseudonymize: false,
          requireApproval: policy.requireApproval,
        };
      }
    }

    // Nessun provider conforme ai requisiti di riservatezza
    return {
      allowed: false,
      status: 'BLOCKED',
      blockedReason: `Nessuno dei provider consentiti (${allowedProviders.join(', ')}) soddisfa i requisiti di riservatezza per il livello ${requestedSensitivity}.`,
    };
  }
}
