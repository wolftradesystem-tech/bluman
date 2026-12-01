import type { Prisma } from '@prisma/client';
import type { Ruolo } from '../../../util/authorization.js';
import { vedeTuttiIProgetti } from '../../../util/calendarioVisibilita.js';

export const taskDellaPratica = ['ENGAGEMENT_LETTER', 'STRUCTURE_ANALYSIS'] as const;

export function isTaskDellaPratica(taskType: string) {
  return taskDellaPratica.some((task) => task === taskType);
}

export function progettiAiVisibili(userId: string, tenantId: string, ruolo?: Ruolo): Prisma.ProgettoWhereInput {
  if (ruolo && vedeTuttiIProgetti(ruolo)) return { tenantId };
  // La bozza copre l'intero fascicolo. Un incarico su una singola attività
  // non è sufficiente per accedere a tutti i dati della pratica.
  return { tenantId, accessiRisorsa: { some: { tenantId, userId } } };
}
