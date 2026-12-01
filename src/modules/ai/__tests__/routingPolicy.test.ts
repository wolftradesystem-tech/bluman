import { describe, it, expect } from 'vitest';
import { RoutingPolicyService, type RoutingPolicyStore } from '../gateway/routing-policy.service.js';

describe('WP4 — RoutingPolicyService (§4)', () => {
  const createMockStore = (policies: Record<string, any>): RoutingPolicyStore => ({
    async findPolicy(tenantId: string, taskType: string) {
      return policies[`${tenantId}:${taskType}`] || null;
    },
  });

  it('blocca se non esiste una policy per il task (default restrittivo)', async () => {
    const store = createMockStore({});
    const service = new RoutingPolicyService(store);

    const decision = await service.decide('tenant-1', 'ENGAGEMENT_LETTER', 'L1');
    expect(decision.allowed).toBe(false);
    expect(decision.status).toBe('BLOCKED');
    expect(decision.blockedReason).toContain('Nessuna policy');
  });

  it('blocca se la sensibilità richiesta supera il tetto massimo della policy', async () => {
    const store = createMockStore({
      'tenant-1:STRUCTURE_ANALYSIS': {
        allowedProviders: ['claude'],
        maxSensitivity: 'L1',
        requireApproval: true,
      },
    });
    const service = new RoutingPolicyService(store);

    const decision = await service.decide('tenant-1', 'STRUCTURE_ANALYSIS', 'L2');
    expect(decision.allowed).toBe(false);
    expect(decision.status).toBe('BLOCKED');
    expect(decision.blockedReason).toContain('superiore al livello massimo');
  });

  it('istrada verso Claude con pseudonimizzazione obbligatoria per dati L2', async () => {
    const store = createMockStore({
      'tenant-1:ENGAGEMENT_LETTER': {
        allowedProviders: ['claude'],
        maxSensitivity: 'L2',
        requireApproval: true,
      },
    });
    const service = new RoutingPolicyService(store);

    const decision = await service.decide('tenant-1', 'ENGAGEMENT_LETTER', 'L2');
    expect(decision.allowed).toBe(true);
    expect(decision.status).toBe('ROUTED');
    expect(decision.provider).toBe('claude');
    expect(decision.pseudonymize).toBe(true);
    expect(decision.requireApproval).toBe(true);
  });

  it('istrada verso Claude SENZA pseudonimizzazione per dati L0 o L1', async () => {
    const store = createMockStore({
      'tenant-1:ENGAGEMENT_LETTER': {
        allowedProviders: ['claude'],
        maxSensitivity: 'L2',
        requireApproval: true,
      },
    });
    const service = new RoutingPolicyService(store);

    const decision = await service.decide('tenant-1', 'ENGAGEMENT_LETTER', 'L1');
    expect(decision.allowed).toBe(true);
    expect(decision.status).toBe('ROUTED');
    expect(decision.provider).toBe('claude');
    expect(decision.pseudonymize).toBe(false);
  });

  it('rifiuta Claude per dati L3 (KYC) e instrada verso local se presente nei provider ammessi', async () => {
    const store = createMockStore({
      'tenant-1:KYC_ANALYSIS': {
        allowedProviders: ['claude', 'local'],
        maxSensitivity: 'L3',
        requireApproval: true,
      },
    });
    const service = new RoutingPolicyService(store);

    const decision = await service.decide('tenant-1', 'KYC_ANALYSIS', 'L3');
    expect(decision.allowed).toBe(true);
    expect(decision.status).toBe('ROUTED');
    expect(decision.provider).toBe('local');
    expect(decision.pseudonymize).toBe(false);
  });

  it('blocca se dati L3 hanno solo Claude come provider ammesso', async () => {
    const store = createMockStore({
      'tenant-1:KYC_ANALYSIS': {
        allowedProviders: ['claude'],
        maxSensitivity: 'L3',
        requireApproval: true,
      },
    });
    const service = new RoutingPolicyService(store);

    const decision = await service.decide('tenant-1', 'KYC_ANALYSIS', 'L3');
    expect(decision.allowed).toBe(false);
    expect(decision.status).toBe('BLOCKED');
    expect(decision.blockedReason).toContain('Nessuno dei provider consentiti');
  });
});
