import { describe, it, expect } from 'vitest';
import { generateInvoicePdfBuffer } from './pdfService.js';

function testoPdf(pdf: Buffer): string {
  const grezzo = pdf.toString('latin1');
  const parti: string[] = [];
  for (const m of grezzo.matchAll(/<([0-9a-fA-F]+)>/g)) {
    parti.push(Buffer.from(m[1] ?? '', 'hex').toString('latin1'));
  }
  return parti.join('') + ' ' + grezzo;
}

describe('pdfService — Test Generazione PDF Server-Side', () => {
  it('genera correttamente un buffer PDF valido con intestazione e dettagli', async () => {
    const pdfBuffer = await generateInvoicePdfBuffer({
      numero: 'FT-2026/001',
      data: '16/08/2026',
      tipoDocumento: 'fattura',
      clienteNome: 'Holding Beta Ltd',
      clientePiva: 'MT12345678',
      clienteSede: 'Valletta, Malta',
      tenantNome: 'Bluecode Advisory Studio',
      tenantIban: 'IT99C0306902100100000012345',
      condizionePagamento: 'bonifico_30gg',
      metodoPagamento: 'bonifico',
      scadenze: [{ numeroRata: 1, importoEuro: 6500, dataScadenza: '15/09/2026' }],
      righe: [
        { descrizione: 'Consulenza Strategica Malta Structure', importo: 500000 },
        { descrizione: 'Apertura Conto Corrente Corporate', importo: 150000 },
      ],
      totaleEuro: 6500.0,
    });

    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(100);

    const latinContent = pdfBuffer.toString('latin1');
    expect(latinContent).toContain('%PDF');
    expect(latinContent.match(/\/Type\s+\/Page\b/g)).toHaveLength(1);

    const decoded = testoPdf(pdfBuffer);
    expect(decoded).toContain('BLUECODE ADVISORY STUDIO');
    expect(decoded).toContain('FATTURA');
    expect(decoded).toContain('FT-2026/001');
    expect(decoded).toContain('Holding Beta Ltd');
    expect(decoded).toContain('Pagamento: Bonifico a 30 giorni');
    expect(decoded).toContain('IBAN: IT99C0306902100100000012345');
    expect(decoded).toContain('Rata 1:');
    expect(decoded).toContain('6.500,00');
    expect(decoded).toContain('NETTO A PAGARE:');
    expect(decoded).toContain('Copia PDF generata con BluMan');
    expect(decoded).not.toContain('bonifico_30gg');
    expect(decoded).not.toContain('Conforme tracciato');
    expect(decoded).not.toContain('Art. 21');
  });

  it('gestisce correttamente la generazione di una Nota di Credito', async () => {
    const pdfBuffer = await generateInvoicePdfBuffer({
      numero: 'NC-2026/001',
      data: '16/08/2026',
      tipoDocumento: 'nota_credito',
      fatturaOrigine: { numero: 'FT-2026/001', data: '12/08/2026' },
      clienteNome: 'Holding Beta Ltd',
      tenantNome: 'Bluecode Advisory Studio',
      tenantIban: 'IT99C0306902100100000012345',
      condizionePagamento: 'immediato',
      metodoPagamento: 'bonifico',
      scadenze: [{ numeroRata: 1, importoEuro: 500, dataScadenza: '16/08/2026' }],
      righe: [{ descrizione: 'Storno parziale', importo: 50000 }],
      totaleEuro: 500.0,
      note: 'Motivo personalizzato della rettifica.',
    });

    const latinContent = pdfBuffer.toString('latin1');
    expect(latinContent).toContain('%PDF');
    expect(latinContent.match(/\/Type\s+\/Page\b/g)).toHaveLength(1);

    const decoded = testoPdf(pdfBuffer);
    expect(decoded).toContain('NOTA DI CREDITO');
    expect(decoded).toContain('NC-2026/001');
    expect(decoded).toContain('FATTURA DI RIFERIMENTO');
    expect(decoded).toContain('FT-2026/001');
    expect(decoded).toContain('Data: 12/08/2026');
    expect(decoded).toContain('TOTALE NOTA DI CREDITO:');
    expect(decoded).toContain('NETTO A CREDITO:');
    expect(decoded).toContain('500,00');
    expect(decoded).toContain('Motivo personalizzato della rettifica.');
    for (const testo of ['IBAN', 'Causale: Saldo', 'NETTO A PAGARE', 'Rata 1:', 'Pagamento:', 'DATI DI PAGAMENTO']) {
      expect(decoded).not.toContain(testo);
    }
  });

  it('non indica coordinate o istruzioni per pagare una fattura in contanti', async () => {
    const pdfBuffer = await generateInvoicePdfBuffer({
      numero: 'FT-2026/002',
      data: '16/08/2026',
      tipoDocumento: 'fattura',
      clienteNome: 'Cliente di prova',
      tenantNome: 'Studio di prova',
      tenantIban: 'IT99C0306902100100000012345',
      metodoPagamento: 'contanti',
      condizionePagamento: 'immediato',
      righe: [],
      totaleEuro: 100,
      nettoAPagareEuro: 0,
    });

    const decoded = testoPdf(pdfBuffer);
    expect(decoded).toContain('Pagamento: Contanti a vista');
    expect(decoded).not.toContain('IBAN');
    expect(decoded).not.toContain('Causale:');
    expect(decoded).toMatch(/NETTO A PAGARE:[^0-9]*0,00/);
  });

  it('stampa i dati contabili condivisi senza numero fiscale nella proforma', async () => {
    const dati = {
      numero: 'FT-2026/009', data: '16/08/2026', clienteNome: 'Cliente QA', tenantNome: 'Studio QA',
      tenantIban: 'IT00X0000000000000000000000', condizionePagamento: 'bonifico_30_60gg', metodoPagamento: 'bonifico',
      righe: [{ descrizione: 'Prestazione QA', quantita: 2, prezzoUnitarioCent: 25000, aliquotaIva: 0,
        naturaEsenzione: 'N1', scontoPercentuale: 10, importo: 45000 }],
      totaleImponibileEuro: 450, totaleCassaEuro: 18, totaleIvaEuro: 102.96, totaleBolloEuro: 2,
      totaleEuro: 572.96, totaleRitenutaEuro: 90, nettoAPagareEuro: 380, esigibilitaIva: 'split',
      scadenze: [{ numeroRata: 1, importoEuro: 190, dataScadenza: '15/09/2026' }],
      note: 'Note condivise', notePiePagina: 'Testo finale condiviso',
    };
    const fattura = testoPdf(await generateInvoicePdfBuffer({ ...dati, tipoDocumento: 'fattura' }));
    const proforma = testoPdf(await generateInvoicePdfBuffer({ ...dati, tipoDocumento: 'proforma', scadenzeIndicative: true }));
    for (const atteso of ['Prestazione QA', 'Sconto: 10%', 'Natura IVA: N1', 'IVA split payment:', 'Rivalsa previdenziale:',
      'Bollo Virtuale:', "Ritenuta d'acconto:", '572,96', '380,00', '190,00', 'Note condivise', 'Testo finale condiviso']) {
      expect(fattura).toContain(atteso);
      expect(proforma).toContain(atteso);
    }
    expect(proforma).toContain('Documento non fiscale');
    expect(proforma).toContain('Scadenze indicative:');
    expect(proforma).not.toContain('FT-2026/009');
    expect(proforma).not.toContain('Causale: Fattura');
  });

  it('ripete titolo e tabella sulle pagine della proforma senza perdere le righe', async () => {
    const righe = Array.from({ length: 45 }, (_, indice) => ({
      descrizione: `Prestazione ${indice + 1} con una descrizione estesa che deve poter essere letta per intero.`, importo: 10000,
    }));
    const buffer = await generateInvoicePdfBuffer({
      numero: '', data: '16/08/2026', tipoDocumento: 'proforma', clienteNome: 'Cliente QA', tenantNome: 'Studio QA',
      righe, totaleEuro: 4500, note: 'Ultime note',
    });
    const pagine = buffer.toString('latin1').match(/\/Type\s+\/Page\b/g)?.length ?? 0;
    const estratto = testoPdf(buffer);
    expect(pagine).toBeGreaterThan(1);
    expect(estratto.match(/Proforma - Documento non fiscale/g)).toHaveLength(pagine);
    expect(estratto).toContain('Prestazione 45');
    expect(estratto).toContain('Ultime note');
  });
});
