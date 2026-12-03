/**
 * Cifra le credenziali dei canali e dei servizi esterni rimaste in chiaro nel database
 * (`services/cifraturaSegretiSalvati.ts`). Di solito non serve: lo fa il server a ogni avvio.
 *
 * Va lanciato SOLO con lo stesso `JWT_SECRET` del server che userà quel database: con un altro,
 * le credenziali risulterebbero illeggibili e andrebbero reinserite.
 *
 *   npx tsx src/scripts/cifraSegretiStudio.ts            # a vuoto: conta, non scrive
 *   npx tsx src/scripts/cifraSegretiStudio.ts --apply    # cifra
 */
import dotenv from 'dotenv';
import { prismaAmministrativo } from '../util/prismaClient.js';
import { cifraSegretiSalvati, descriviRapporto, type ClientSegreti } from '../services/cifraturaSegretiSalvati.js';

dotenv.config();

async function main(): Promise<void> {
  const applica = process.argv.includes('--apply');
  const client = prismaAmministrativo();
  try {
    const rapporto = await cifraSegretiSalvati(client as unknown as ClientSegreti, { applica });
    console.log(descriviRapporto(rapporto, applica));
    if (!applica && rapporto.daCifrare > 0) console.log('A vuoto: niente è stato scritto. Per cifrare: --apply');
    if (rapporto.nonLeggibili.length > 0) process.exitCode = 2;
  } finally {
    await client.$disconnect();
  }
}

main().catch((err) => {
  console.error('Cifratura delle credenziali non riuscita:', err instanceof Error ? err.message : err);
  process.exit(1);
});
