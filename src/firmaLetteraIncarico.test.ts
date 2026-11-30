import { describe, it, expect, vi } from 'vitest';
import { buildServer } from './server.js';
import { InMemoryApp } from './adapters/inMemoryApp.js';
import { prisma } from './util/prismaClient.js';
import { signJwt } from './util/jwt.js';
import { componiLetteraIncarico } from './services/letteraIncarico.js';

const dati = {
  progetto: { id: 'incarico-1', nome: 'Consulenza & analisi', createdAt: new Date('2026-11-30T09:00:00Z'), valoreTotale: 1200, scontoCentesimi: 0 },
  cliente: {
    nome: 'Cliente <prova>', piva: null, codiceFiscale: null, sedeLegale: null, sdiCode: null,
    referentiJson: { legaleRappresentante: 'Giulia Rossi' },
  },
  studio: null,
  moduli: [{ nome: 'Piano patrimoniale', categoria: 'Consulenza', prezzo: 1200 }],
};

describe('Lettera d’incarico: un contenuto per anteprima e copia firmata', () => {
  it('usa i dati risolti e mantiene distinti i riquadri del cliente e dello studio', () => {
    const lettera = componiLetteraIncarico(dati);
    expect(lettera.html).toContain('Cliente &lt;prova&gt;');
    expect(lettera.html).toContain('Consulenza &amp; analisi');
    expect(lettera.html).toContain('Piano patrimoniale');
    expect(lettera.html).not.toMatch(/\[\[firma:|\{\{/);
    expect(lettera.blocchi.find((blocco) => blocco.tipo === 'firma')?.slotColonne).toEqual(['studio', 'cliente']);
    expect(JSON.stringify(lettera.blocchi)).toContain('Piano patrimoniale');
  });

  it('cambia versione quando cambia il preventivo o l’incarico', () => {
    const lettera = componiLetteraIncarico(dati);
    expect(componiLetteraIncarico(dati).hash).toBe(lettera.hash);
    const moduli = dati.moduli.map((modulo) => ({ ...modulo, prezzo: 1500 }));
    expect(componiLetteraIncarico({ ...dati, moduli }).hash).not.toBe(lettera.hash);
    expect(componiLetteraIncarico({ ...dati, progetto: { ...dati.progetto, scontoCentesimi: 100 } }).hash).not.toBe(lettera.hash);
    expect(componiLetteraIncarico({ ...dati, progetto: { ...dati.progetto, id: 'incarico-2' } }).hash).not.toBe(lettera.hash);
  });

  it('converte prezzi e totale da centesimi, applicando lo sconto una sola volta', () => {
    const moduli = [
      { nome: 'Modulo A', categoria: 'Consulenza', prezzo: 350000 },
      { nome: 'Modulo B', categoria: 'Consulenza', prezzo: 1150000 },
    ];
    const piena = componiLetteraIncarico({ ...dati, moduli });
    expect(piena.html).toMatch(/Modulo A[^<]*3\.500,00\s*€/);
    expect(piena.html).toMatch(/Modulo B[^<]*11\.500,00\s*€/);
    expect(piena.html).toMatch(/<strong>15\.000,00\s*€<\/strong>/);
    expect(piena.html).not.toMatch(/350\.000|1\.150\.000|1\.500\.000/);

    const scontata = componiLetteraIncarico({ ...dati, moduli, progetto: { ...dati.progetto, scontoCentesimi: 12345 } });
    expect(scontata.importi).toEqual({ totaleCentesimi: 1487655, scontoApplicatoCentesimi: 12345 });
    expect(scontata.html).toMatch(/Sconto concordato: -123,45\s*€/);
    expect(scontata.html).toMatch(/<strong>14\.876,55\s*€<\/strong>/);
    expect(JSON.stringify(scontata.blocchi)).toMatch(/14\.876,55\s*€/);
  });

  it('mantiene il valore del progetto senza moduli e limita lo sconto al massimo applicabile', () => {
    const senzaModuli = componiLetteraIncarico({ ...dati, moduli: [] });
    expect(senzaModuli.html).toMatch(/<strong>12,00\s*€<\/strong>/);
    const azzerata = componiLetteraIncarico({ ...dati, progetto: { ...dati.progetto, scontoCentesimi: 9999 } });
    expect(azzerata.importi).toEqual({ totaleCentesimi: 0, scontoApplicatoCentesimi: 1200 });
  });
});

const TENANT_TEST = '00000000-0000-0000-0000-000000000001';
const CLIENTE_TEST = 'cli-firma-lettera-incarico';

/** Sessione cliente: come quella emessa da /auth/client-login, userId `client-<id>`. */
const TOKEN_TEST_CLIENTE = signJwt({
  userId: `client-${CLIENTE_TEST}`,
  tenantId: TENANT_TEST,
  email: 'cliente@lettera.example',
  ruolo: 'cliente',
  sessionVersion: 0,
});

const findFirstClienteReale = prisma.cliente.findFirst.bind(prisma.cliente);
vi.spyOn(prisma.cliente as any, 'findFirst').mockImplementation(async (args: any) => {
  if (args?.where?.id === CLIENTE_TEST && args?.select?.sessionVersion) return { sessionVersion: 0 } as any;
  return findFirstClienteReale(args as any);
});

function nuovoServer() {
  const server = buildServer(new InMemoryApp());
  const injectOriginale = server.inject.bind(server);
  (server as any).inject = (opts: any) =>
    injectOriginale({
      ...opts,
      headers: { authorization: `Bearer ${TOKEN_TEST_CLIENTE}`, ...(opts?.headers || {}) },
    });
  return server;
}

describe('§8.4 POST /portal/verify-otp-and-sign — la lettera non dichiara più la sua impronta', () => {
  it("senza documentoHash NON scatena il guard dell'impronta: la calcola il server dai dati dell'incarico", async () => {
    const server = nuovoServer();
    const res = await server.inject({
      method: 'POST',
      url: '/portal/verify-otp-and-sign',
      payload: { otp: '123456', ambito: 'engagement_letter', riferimentoId: 'prj-1' },
    });
    // Supera le validazioni e arriva alla lettura del cliente (500: DB assente nei test).
    // Se il guard dell'impronta fosse ancora attivo per questo ambito arriverebbe il 400
    // "Impronta SHA-256 del documento mancante o non valida".
    expect(res.statusCode).toBe(500);
    expect(res.json().errore).not.toMatch(/Impronta SHA-256/);
  });

  it("senza il progetto rifiuta per l'incarico, non per l'impronta", async () => {
    const server = nuovoServer();
    const res = await server.inject({
      method: 'POST',
      url: '/portal/verify-otp-and-sign',
      payload: { otp: '123456', ambito: 'engagement_letter' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/Manca il progetto da incaricare/);
    expect(res.json().errore).not.toMatch(/Impronta SHA-256/);
  });
});

describe('§8.4 POST /portal/firma-con-file — lo stesso vincolo sull\'altro canale', () => {
  const FILE_FINTO = { filename: 'mandato.pdf', contentBase64: Buffer.from('prova').toString('base64') };

  it("senza documentoHash NON scatena il guard dell'impronta", async () => {
    const server = nuovoServer();
    const res = await server.inject({
      method: 'POST',
      url: '/portal/firma-con-file',
      payload: {
        tipoFirma: 'manuale_scansionata',
        ambito: 'engagement_letter',
        riferimentoId: 'prj-1',
        ...FILE_FINTO,
      },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json().errore).not.toMatch(/Impronta SHA-256/);
  });

  it("senza il progetto rifiuta per l'incarico, non per l'impronta", async () => {
    const server = nuovoServer();
    const res = await server.inject({
      method: 'POST',
      url: '/portal/firma-con-file',
      payload: { tipoFirma: 'manuale_scansionata', ambito: 'engagement_letter', ...FILE_FINTO },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/Manca il progetto da incaricare/);
    expect(res.json().errore).not.toMatch(/Impronta SHA-256/);
  });
});
