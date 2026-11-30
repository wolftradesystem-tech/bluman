import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DettaglioFattura } from '../api/fatturazione';
import { InvoicesPage } from './InvoicesPage';

const api = vi.hoisted(() => ({
  lista: vi.fn(), dettaglio: vi.fn(), crea: vi.fn(), emetti: vi.fn(), pdf: vi.fn(),
  modifica: vi.fn(), elimina: vi.fn(), salvaNota: vi.fn(),
  proforma: vi.fn(),
}));

vi.mock('../api/client', () => ({
  fetchTutteFattureStudioApi: api.lista,
  fetchClienti: async () => [{ id: 'cli-1', nome: 'Cliente prova Srl' }],
  fetchProgetti: async () => [],
  fetchContiBancariApi: async () => [],
  downloadFatturaPdfServerApi: api.pdf,
  downloadProformaPdfApi: api.proforma,
  downloadFatturaXmlApi: vi.fn(),
  inviaFatturaEmailApi: vi.fn(),
  ripresentaSdiApi: vi.fn(),
}));
vi.mock('../api/fatturazione', () => ({
  fetchDettaglioFatturaApi: api.dettaglio,
  createInvoiceApi: api.crea,
  updateInvoiceApi: api.modifica,
  deleteInvoiceApi: api.elimina,
  salvaBozzaNotaCreditoApi: api.salvaNota,
  emettiInvoiceApi: api.emetti,
  downloadFatturaPdfServerApi: api.pdf,
  downloadProformaPdfApi: api.proforma,
  importFromProjectApi: vi.fn(),
  importFromTimesheetApi: vi.fn(),
}));
vi.mock('../context/PeriodoContext', () => ({ usePeriodo: () => ({ dataDa: '', dataA: '' }) }));
vi.mock('../components/ui/ToastProvider', () => ({ useToast: () => ({ successo: vi.fn(), errore: vi.fn(), attenzione: vi.fn() }) }));
vi.mock('../components/contabilita/EsportaFascicoloCommercialistaModal', () => ({ EsportaFascicoloCommercialistaModal: () => null }));

const riferimentoFattura = { id: 'fattura-1', numero: 'FT-2026/001', data: '2026-11-30T12:00:00.000Z' };
const riferimentoNota = { id: 'nota-1', numero: 'NC-2026/001', data: '2026-11-30T12:00:00.000Z' };
const fattura: DettaglioFattura = {
  ...riferimentoFattura,
  stato: 'annullata', tipoDocumento: 'fattura', canale: 'sdi',
  cliente: { nome: 'Cliente prova Srl', piva: '00000000000' }, progetto: { nome: 'Progetto prova' },
  righe: [{ id: 'riga-1', descrizione: 'Consulenza dettagliata', quantita: 1, unitaMisura: 'forfait', prezzoUnitarioCent: 1015, aliquotaIva: 22, totaleRigaCentesimi: 1239 }],
  tipoCassa: 'nessuna', aliquotaCassa: 0, aliquotaRitenuta: 0, esigibilitaIva: 'immediata',
  condizionePagamento: 'bonifico_30gg', metodoPagamento: 'bonifico', contoAccredito: null,
  totaleImponibileCentesimi: 1015, totaleIvaCentesimi: 224, totaleDocumentoCentesimi: 1239, nettoAPagareCentesimi: 1239,
  totaleCassaCentesimi: 0, totaleRitenutaCentesimi: 0, totaleBolloCentesimi: 0,
  note: 'Annotazione salvata', motivoNotaCredito: null, fatturaOrigine: null, noteCredito: [riferimentoNota],
  scadenzeIncasso: [{ id: 'rata-1', numeroRata: 1, importoCentesimi: 1239, dataScadenza: '2026-12-30', stato: 'stornata', registrazioniRegistrate: [] }],
};
const nota: DettaglioFattura = {
  ...fattura, ...riferimentoNota, stato: 'emessa', tipoDocumento: 'nota_credito',
  fatturaOrigine: riferimentoFattura, motivoNotaCredito: 'annullo_totale', note: 'Motivazione personalizzata',
  noteCredito: [], scadenzeIncasso: [],
  auditLogFatture: [{ azione: 'nota_credito', dettagli: { modalita: 'totale' } }],
  righe: [{ ...fattura.righe[0]!, descrizione: 'Storno: Consulenza dettagliata' }],
};

const bozzaFattura: DettaglioFattura = {
  ...fattura, id: 'bozza-1', numero: 'BOZZA-FT-1', stato: 'bozza', noteCredito: [], scadenzeIncasso: [],
  operazioniBozza: { modificabile: true, eliminabile: true, motivoBlocco: null },
};
const bozzaNota: DettaglioFattura = {
  ...nota, id: 'bozza-nc-1', numero: null, stato: 'bozza', motivoNotaCredito: 'errore_esposizione',
  operazioniBozza: bozzaFattura.operazioniBozza,
  righe: [{ ...nota.righe[0]!, quantita: 0.5 }],
  auditLogFatture: [{ azione: 'bozza_nota_credito', dettagli: { modalita: 'parziale', righeOrigineIds: ['riga-1'] } }],
};

function apriRegistro(url = '/invoices') {
  render(<MemoryRouter initialEntries={[url]}><InvoicesPage /></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.lista.mockResolvedValue({ data: [riferimentoFattura, riferimentoNota], meta: { page: 1, limit: 50, totale: 2, pagine: 1 } });
  api.dettaglio.mockImplementation(async id => id === fattura.id ? fattura : nota);
  api.crea.mockResolvedValue({ id: 'bozza-1' });
});

describe('Scheda unica fatture e note di credito', () => {
  it('apre il numero della fattura e mostra dati persistiti senza modificare il documento', async () => {
    apriRegistro();
    fireEvent.click(await screen.findByRole('link', { name: fattura.numero! }));
    const scheda = within(await screen.findByRole('dialog', { name: `Fattura ${fattura.numero}` }));
    expect(api.dettaglio).toHaveBeenCalledWith(fattura.id);
    expect(scheda.getByText('Consulenza dettagliata')).toBeVisible();
    expect(scheda.getByText('Annotazione salvata')).toBeVisible();
    expect(scheda.getByText('Netto fattura').parentElement).toHaveTextContent('€ 12,39');
    expect(scheda.getByRole('row', { name: /Stornata/ })).toHaveTextContent('€ 0,00');
    expect(scheda.queryByRole('textbox')).not.toBeInTheDocument();
    expect(scheda.queryByRole('button', { name: /Salva Bozza|Emetti/ })).not.toBeInTheDocument();
    expect(api.crea).not.toHaveBeenCalled();
    expect(api.emetti).not.toHaveBeenCalled();
  });

  it('collega fattura e nota nei due sensi e scarica il PDF della nota corretta', async () => {
    apriRegistro(`/invoices?documento=${fattura.id}`);
    const schedaFattura = within(await screen.findByRole('dialog', { name: `Fattura ${fattura.numero}` }));
    fireEvent.click(schedaFattura.getByRole('button', { name: nota.numero! }));
    const schedaNota = within(await screen.findByRole('dialog', { name: `Nota di credito ${nota.numero}` }));
    expect(schedaNota.getByText('Motivazione personalizzata')).toBeVisible();
    expect(schedaNota.getByText('Annullo totale')).toBeVisible();
    expect(schedaNota.getByText('Storno totale')).toBeVisible();
    expect(schedaNota.getByText('Netto a credito').parentElement).toHaveTextContent('€ 12,39');
    expect(schedaNota.queryByText('Metodo di pagamento')).not.toBeInTheDocument();
    expect(schedaNota.queryByRole('button', { name: 'Scarica proforma' })).not.toBeInTheDocument();
    fireEvent.click(schedaNota.getByRole('button', { name: 'Scarica PDF' }));
    expect(api.pdf).toHaveBeenCalledWith(nota.id, nota.numero, 'nota_credito');
    fireEvent.click(schedaNota.getByRole('button', { name: fattura.numero! }));
    expect(await screen.findByRole('dialog', { name: `Fattura ${fattura.numero}` })).toBeVisible();
  });

  it('mantiene il compositore scrivibile e salva una nuova bozza senza emetterla', async () => {
    apriRegistro();
    await screen.findByRole('link', { name: fattura.numero! });
    fireEvent.click(screen.getByRole('button', { name: /Nuova Fattura \/ Bozza/i }));
    const scheda = within(screen.getByRole('dialog', { name: /Nuova Fattura/ }));
    fireEvent.change(scheda.getByLabelText(/Cliente Committente/), { target: { value: 'cli-1' } });
    fireEvent.change(scheda.getByLabelText('Descrizione prestazione, riga 1'), { target: { value: 'Nuova prova' } });
    fireEvent.change(scheda.getByLabelText('Note'), { target: { value: 'Solo bozza' } });
    fireEvent.click(scheda.getByRole('button', { name: /Salva Bozza/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.crea).toHaveBeenCalledWith(expect.objectContaining({ clienteId: 'cli-1', note: 'Solo bozza', righe: [expect.objectContaining({ descrizione: 'Nuova prova' })] }));
    expect(api.emetti).not.toHaveBeenCalled();
  });

  it('se il dettaglio non si carica, non mostra un modulo vuoto e consente di riprovare', async () => {
    api.dettaglio.mockRejectedValueOnce(new Error('Dettaglio non raggiungibile'));
    apriRegistro(`/invoices?documento=${nota.id}`);
    const scheda = within(screen.getByRole('dialog', { name: 'Dettaglio documento' }));
    expect(await scheda.findByRole('alert')).toHaveTextContent('Dettaglio non raggiungibile');
    expect(scheda.queryByLabelText(/Cliente Committente/i)).not.toBeInTheDocument();
    fireEvent.click(scheda.getByRole('button', { name: 'Riprova' }));
    expect(await screen.findByRole('dialog', { name: `Nota di credito ${nota.numero}` })).toBeVisible();
  });

  it('modifica la fattura in bozza nella stessa scheda senza creare o emettere un altro documento', async () => {
    api.dettaglio.mockResolvedValueOnce(bozzaFattura).mockResolvedValueOnce({ ...bozzaFattura, note: 'Note aggiornate' });
    apriRegistro(`/invoices?documento=${bozzaFattura.id}`);
    const scheda = within(await screen.findByRole('dialog', { name: `Fattura ${bozzaFattura.numero}` }));
    expect(scheda.queryByRole('button', { name: 'Scarica PDF' })).not.toBeInTheDocument();
    fireEvent.click(scheda.getByRole('button', { name: 'Modifica bozza' }));
    const modifica = within(screen.getByRole('dialog', { name: /Modifica bozza fattura/ }));
    expect(modifica.getByLabelText('Note', { exact: true })).toHaveValue('Annotazione salvata');
    fireEvent.change(modifica.getByLabelText('Note', { exact: true }), { target: { value: 'Note aggiornate' } });
    fireEvent.click(modifica.getByRole('button', { name: 'Salva modifiche' }));
    const salvata = within(await screen.findByRole('dialog', { name: `Fattura ${bozzaFattura.numero}` }));
    expect(await salvata.findByText('Note aggiornate')).toBeVisible();
    expect(api.modifica).toHaveBeenCalledWith(bozzaFattura.id, expect.objectContaining({ note: 'Note aggiornate' }));
    expect(api.crea).not.toHaveBeenCalled();
    expect(api.emetti).not.toHaveBeenCalled();
  });

  it('scarica la proforma di una bozza senza renderla una fattura emessa', async () => {
    api.dettaglio.mockResolvedValueOnce(bozzaFattura);
    apriRegistro(`/invoices?documento=${bozzaFattura.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Scarica proforma' }));
    expect(api.proforma).toHaveBeenCalledWith(bozzaFattura.id);
    expect(api.pdf).not.toHaveBeenCalled();
    expect(api.emetti).not.toHaveBeenCalled();
  });

  it('mostra il collegamento che blocca la bozza e non offre modifiche, emissione o eliminazione', async () => {
    api.dettaglio.mockResolvedValueOnce({ ...bozzaFattura, operazioniBozza: {
      modificabile: false, eliminabile: false, motivoBlocco: 'Bozza bloccata: 1 movimento di Prima Nota.',
    } });
    apriRegistro(`/invoices?documento=${bozzaFattura.id}`);
    const scheda = within(await screen.findByRole('dialog', { name: `Fattura ${bozzaFattura.numero}` }));
    expect(scheda.getByText(/bloccata: 1 movimento di Prima Nota/)).toBeVisible();
    expect(scheda.queryByRole('button', { name: /Modifica bozza|Emetti|Elimina bozza/ })).not.toBeInTheDocument();
  });

  it('riapre una nota in bozza con le quantità già selezionate sulla fattura di origine', async () => {
    api.dettaglio.mockImplementation(async id => id === bozzaNota.id ? bozzaNota : fattura);
    api.salvaNota.mockResolvedValueOnce({ notaCredito: bozzaNota });
    apriRegistro(`/invoices?documento=${bozzaNota.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Modifica bozza' }));
    const editor = within(screen.getByRole('dialog', { name: 'Modifica bozza di nota di credito' }));
    const quantita = await editor.findByLabelText('Quantità da rettificare: Consulenza dettagliata');
    expect(quantita).toHaveValue(0.5);
    fireEvent.change(quantita, { target: { value: '0.75' } });
    fireEvent.click(editor.getByRole('button', { name: 'Salva bozza' }));
    expect(await screen.findByRole('dialog', { name: 'Nota di credito · Bozza' })).toBeVisible();
    expect(api.salvaNota).toHaveBeenCalledWith(fattura.id, expect.objectContaining({
      modalita: 'parziale', righe: [{ rigaId: 'riga-1', quantita: 0.75 }],
    }), bozzaNota.id);
    expect(api.emetti).not.toHaveBeenCalled();
  });
});
