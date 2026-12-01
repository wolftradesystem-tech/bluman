import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { prisma } from '../../../util/prismaClient.js';

const servizio = 'ai_claude';
const select = { segreto: true, extra: true } as const;
type ConfigurazioneSalvata = { segreto: string | null; extra: unknown };

export function modelloClaudePredefinito(): string {
  return process.env.AI_DEFAULT_MODEL?.trim() || 'claude-sonnet-4-6';
}

function materialeCifratura() {
  return process.env.AI_CREDENTIALS_ENCRYPTION_KEY?.trim();
}

function chiaveCifratura(): Buffer {
  const materiale = materialeCifratura();
  if (!materiale || materiale.length < 32) throw new Error('Cifratura delle credenziali AI non configurata.');
  return Buffer.from(hkdfSync('sha256', materiale, '', 'bluman:ai-claude:v1', 32));
}

function cifraChiave(tenantId: string, apiKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', chiaveCifratura(), iv);
  cipher.setAAD(Buffer.from(tenantId));
  const testo = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), testo]).toString('base64');
}

export function decifraChiaveClaude(tenantId: string, segreto: string): string {
  const blob = Buffer.from(segreto, 'base64');
  if (blob.length <= 28) throw new Error('Credenziale Claude illeggibile.');
  const decipher = createDecipheriv('aes-256-gcm', chiaveCifratura(), blob.subarray(0, 12));
  decipher.setAAD(Buffer.from(tenantId));
  decipher.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString('utf8');
}

export function leggiImpostazioniClaude(tenantId: string) {
  return prisma.credenzialeServizioEsterno.findUnique({ where: { tenantId_servizio: { tenantId, servizio } }, select });
}

export function impostazioniClaudePubbliche(riga: ConfigurazioneSalvata | null) {
  const extra = riga?.extra as { model?: unknown } | null | undefined;
  const model = typeof extra?.model === 'string' ? extra.model : null;
  return {
    model,
    defaultModel: modelloClaudePredefinito(),
    configured: Boolean(riga?.segreto),
    encryptionReady: (materialeCifratura()?.length ?? 0) >= 32,
  };
}

export function salvaImpostazioniClaude(
  tenantId: string,
  userId: string,
  { model, apiKey }: { model?: string | null; apiKey?: string | null },
) {
  const dati = {
    aggiornatoDa: userId,
    ...(model !== undefined && { extra: { model } }),
    ...(apiKey !== undefined && { segreto: apiKey === null ? null : cifraChiave(tenantId, apiKey) }),
  };
  return prisma.credenzialeServizioEsterno.upsert({
    where: { tenantId_servizio: { tenantId, servizio } },
    create: { tenantId, servizio, ...dati },
    update: dati,
    select,
  });
}
