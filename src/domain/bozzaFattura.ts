import type { Fattura, Prisma } from '@prisma/client';

export const contaVincoliDocumento = {
  select: { noteCredito: true, scadenzeIncasso: true, registrazioniIncasso: true, movimentiPrimaNota: true },
} satisfies Prisma.FatturaCountOutputTypeDefaultArgs;

type DocumentoConVincoli = Pick<Fattura, 'stato' | 'statoSdi' | 'tipoDocumento' | 'conservazioneRiferimento' | 'conservazioneDataInvio'> & {
  _count: Record<keyof typeof contaVincoliDocumento.select, number>;
};

export class OperazioneDocumentoNonConsentita extends Error {
  constructor(readonly statoHttp: 404 | 409, messaggio: string) {
    super(messaggio);
  }
}

export function motivoBloccoDocumento(documento: DocumentoConVincoli): string | null {
  const motivi: string[] = [];
  if (documento.statoSdi === 'scartata') {
    motivi.push('Documento scartato da SdI: usa il flusso di ripresentazione, senza riportarlo in bozza.');
  } else if (documento.stato !== 'bozza') {
    const stato = { emessa: 'emesso', incassata: 'saldato', annullata: 'annullato' }[documento.stato];
    motivi.push(`Documento ${stato}: non si modifica né si elimina. Solo le bozze sono modificabili.`);
  } else if (documento.statoSdi !== 'n_a' || documento.conservazioneRiferimento || documento.conservazioneDataInvio) {
    motivi.push('Il documento risulta già trasmesso o inviato in conservazione.');
  }

  const conti = documento._count;
  const collegamenti = [
    conti.noteCredito && `${conti.noteCredito} note di credito`,
    conti.scadenzeIncasso && `${conti.scadenzeIncasso} rate`,
    conti.registrazioniIncasso && `${conti.registrazioniIncasso} incassi o storni`,
    conti.movimentiPrimaNota && `${conti.movimentiPrimaNota} movimenti di Prima Nota`,
  ].filter(Boolean);
  if (collegamenti.length) motivi.push(`${motivi.length ? 'Collegamenti contabili' : 'Bozza bloccata dai collegamenti contabili'}: ${collegamenti.join(', ')}.`);

  return motivi.join(' ') || null;
}

export function verificaBozzaOperabile<T extends DocumentoConVincoli>(documento: T | null): T {
  if (!documento) throw new OperazioneDocumentoNonConsentita(404, 'Documento non trovato.');
  const blocco = motivoBloccoDocumento(documento);
  if (blocco) throw new OperazioneDocumentoNonConsentita(409, blocco);
  return documento;
}
