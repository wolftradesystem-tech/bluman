import { describe, it, expect } from 'vitest';
import { canProcessWithProvider, SENSITIVITY_MATRIX } from '../gateway/sensitivity.js';

describe('AI Layer — Matrice di Sensibilità (§4)', () => {
  it('L0 e L1 sono ammessi su Claude senza pseudonimizzazione', () => {
    expect(canProcessWithProvider('L0', 'claude', false).allowed).toBe(true);
    expect(canProcessWithProvider('L1', 'claude', false).allowed).toBe(true);
  });

  it('L2 è rifiutato su Claude se non pseudonimizzato, ma consentito se pseudonimizzato', () => {
    const senza = canProcessWithProvider('L2', 'claude', false);
    expect(senza.allowed).toBe(false);
    expect(senza.reason).toContain('pseudonimizzazione preventiva obbligatoria');

    const con = canProcessWithProvider('L2', 'claude', true);
    expect(con.allowed).toBe(true);
  });

  it('L3 (KYC, passaporti, UBO) è TASSATIVAMENTE VIETATO su Claude anche se pseudonimizzato', () => {
    const test1 = canProcessWithProvider('L3', 'claude', false);
    expect(test1.allowed).toBe(false);
    expect(test1.reason).toContain('ammesso solo locale');

    const test2 = canProcessWithProvider('L3', 'claude', true);
    expect(test2.allowed).toBe(false);
    expect(test2.reason).toContain('ammesso solo locale');
  });

  it('Tutti i livelli (L0..L3) sono ammessi sul provider locale', () => {
    expect(canProcessWithProvider('L0', 'local', false).allowed).toBe(true);
    expect(canProcessWithProvider('L1', 'local', false).allowed).toBe(true);
    expect(canProcessWithProvider('L2', 'local', false).allowed).toBe(true);
    expect(canProcessWithProvider('L3', 'local', false).allowed).toBe(true);
  });
});
