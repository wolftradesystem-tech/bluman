import { z } from 'zod';
import { LUNGHEZZA_MASSIMA_MOTIVO_STORNO, LUNGHEZZA_MINIMA_MOTIVO_STORNO } from '../domain/stornoIncasso.js';

export const RigaFatturaInputSchema = z.object({
  tipo: z.enum(['modulo_completo', 'modulo_parziale', 'milestone_libera']).default('milestone_libera'),
  moduloProgettoId: z.string().optional().nullable(),
  articoloId: z.string().optional().nullable(),
  descrizione: z.string().min(1, 'Descrizione riga obbligatoria').max(500),
  quantita: z.number().positive().default(1.0),
  unitaMisura: z.string().default('ore').optional(),
  prezzoUnitarioCent: z.number().int().min(0),
  scontoPercentuale: z.number().min(0).max(100).default(0).optional(),
  aliquotaIva: z.number().int().min(0).max(100).default(22).optional(),
  naturaEsenzione: z.string().max(10).optional().nullable(),
  applicaCassa: z.boolean().default(true).optional(),
  applicaRitenuta: z.boolean().default(true).optional(),
  applicaBollo: z.boolean().default(false).optional(),
  percentuale: z.number().min(1).max(100).optional().nullable(),
  importo: z.number().int().optional(),
});

export const EmettiFatturaSchema = z.object({
  clienteId: z.string().min(1, 'Il cliente è obbligatorio'),
  progettoId: z.string().optional().nullable(),
  preventivoId: z.string().optional().nullable(),
  contrattoRicorrenteId: z.string().optional().nullable(),
  tipoDocumento: z.enum(['fattura', 'nota_credito', 'parcella', 'acconto']).default('fattura'),
  tipoClienteFiscale: z.enum(['business_italia', 'privato_italia', 'estero']).optional(),
  canale: z.enum(['sdi', 'standard']).optional(),
  data: z.string().or(z.date()).default(() => new Date()).transform((val) => new Date(val)),
  condizionePagamento: z.enum(['immediato', 'bonifico_30gg', 'bonifico_60gg', 'bonifico_30_60gg', 'bonifico_fine_mese', 'personalizzato']).default('bonifico_30gg'),
  metodoPagamento: z.enum(['bonifico', 'carta', 'assegno', 'contanti', 'stripe']).default('bonifico'),
  contoAccreditoId: z.string().optional().nullable(),
  tipoCassa: z.enum(['nessuna', 'inps_gestione_separata', 'cassa_commercialisti', 'cassa_forense', 'inarcassa']).default('nessuna'),
  aliquotaCassa: z.number().min(0).max(100).default(0).optional(),
  aliquotaRitenuta: z.number().min(0).max(100).default(0).optional(),
  esigibilitaIva: z.enum(['immediata', 'differita', 'split']).default('immediata').optional(),
  note: z.string().max(2000).optional().nullable(),
  notePiePagina: z.string().max(1000).optional().nullable(),
  codiceDestinatario: z.string().max(20).optional().nullable(),
  pecDestinatario: z.string().optional().nullable(),
  serie: z.string().optional(),
  righe: z.array(RigaFatturaInputSchema).min(1, 'È richiesta almeno una riga prestazione/articolo'),
}).passthrough();

export const RegistraIncassoSchema = z.object({
  importoIncassatoCentesimi: z.number().int().positive("L'importo incassato deve essere positivo"),
  dataIncasso: z.string().or(z.date()).default(() => new Date()).transform((val) => new Date(val)).optional(),
  metodoPagamento: z.enum(['bonifico', 'carta', 'assegno', 'contanti', 'stripe']).default('bonifico').optional(),
  contoBancarioId: z.string().optional().nullable(),
  riferimentoTransazione: z.string().max(100).optional().nullable(),
  noteOperatore: z.string().max(1000).optional().nullable(),
}).passthrough();

/** Lo storno di un incasso: il motivo è obbligatorio, è ciò che resta nel registro. */
export const StornaIncassoSchema = z.object({
  motivo: z
    .string('Scrivi il motivo dello storno.')
    .trim()
    .min(LUNGHEZZA_MINIMA_MOTIVO_STORNO, `Scrivi il motivo dello storno (almeno ${LUNGHEZZA_MINIMA_MOTIVO_STORNO} caratteri).`)
    .max(LUNGHEZZA_MASSIMA_MOTIVO_STORNO, `Il motivo dello storno è troppo lungo (massimo ${LUNGHEZZA_MASSIMA_MOTIVO_STORNO} caratteri).`),
});

export const NotaCreditoSchema = z.object({
  modalita: z.enum(['totale', 'parziale'], 'Scegli se la nota di credito è totale o parziale.'),
  motivo: z.enum(['errore_esposizione', 'reso_merce', 'sconto_post_fattura', 'abbuono', 'annullo_totale', 'correzione_dati']),
  bozza: z.boolean().optional(),
  note: z.string().trim().max(2000).optional(),
  righe: z.array(z.object({
    rigaId: z.string().min(1, 'Indica la riga da rettificare.'),
    quantita: z.number().positive('La quantità da rettificare deve essere maggiore di zero.').optional(),
  })).min(1, 'Seleziona almeno una riga per emettere una nota di credito parziale.').optional(),
}).superRefine((dati, ctx) => {
  const { modalita } = dati;
  if (modalita === 'parziale' && !dati.righe) {
    ctx.addIssue({ code: 'custom', path: ['righe'], message: 'Seleziona almeno una riga per emettere una nota di credito parziale.' });
  } else if (modalita === 'totale' && dati.righe) {
    ctx.addIssue({ code: 'custom', path: ['righe'], message: 'Per annullare il documento scegli lo storno totale senza selezionare righe.' });
  } else if (modalita === 'parziale' && dati.motivo === 'annullo_totale') {
    ctx.addIssue({ code: 'custom', path: ['motivo'], message: 'Scegli un motivo compatibile con la nota di credito parziale.' });
  }
});

export type DatiNotaCredito = z.infer<typeof NotaCreditoSchema>;

export const CreaMovimentoPrimaNotaSchema = z.object({
  data: z.string().or(z.date()).default(() => new Date()).transform((val) => new Date(val)).optional(),
  tipo: z.enum(['entrata', 'uscita']),
  categoria: z.enum(['incasso_fattura', 'pagamento_fornitore', 'imposta_tasse', 'stipendi_compensi', 'spese_generali', 'giroconto', 'altro']).default('altro').optional(),
  descrizione: z.string('Descrizione e importo maggiori di 0 sono obbligatori').min(1, 'Descrizione e importo maggiori di 0 sono obbligatori').max(500),
  importoCentesimi: z.number().int('Descrizione e importo maggiori di 0 sono obbligatori').positive('Descrizione e importo maggiori di 0 sono obbligatori'),
  contoBancarioId: z.string().optional().nullable(),
  fatturaId: z.string().optional().nullable(),
  fatturaRicevutaId: z.string().optional().nullable(),
  clienteId: z.string().optional().nullable(),
  fornitoreId: z.string().optional().nullable(),
  metodoPagamento: z.enum(['bonifico', 'carta', 'assegno', 'contanti', 'stripe']).default('bonifico').optional(),
  riferimentoTransazione: z.string().max(100).optional().nullable(),
  note: z.string().max(1000).optional().nullable(),
}).passthrough();

export const CreaContoBancarioSchema = z.object({
  nomeBanca: z.string().min(1, 'Nome banca obbligatorio').max(150),
  intestatario: z.string().min(1, 'Intestatario conto obbligatorio').max(200),
  iban: z.string().min(15, 'IBAN non valido').max(50),
  bic: z.string().max(20).optional().nullable(),
  tipoConto: z.string().default('principale').optional(),
  saldoInizialeCentesimi: z.number().int().default(0).optional(),
  note: z.string().max(1000).optional().nullable(),
}).passthrough();

export const CreaContrattoRicorrenteSchema = z.object({
  clienteId: z.string('clienteId, titolo e importoCentesimi sono obbligatori').min(1, 'clienteId, titolo e importoCentesimi sono obbligatori'),
  progettoId: z.string().optional().nullable(),
  titolo: z.string('clienteId, titolo e importoCentesimi sono obbligatori').min(1, 'clienteId, titolo e importoCentesimi sono obbligatori').max(200),
  descrizione: z.string().max(1000).optional().nullable(),
  frequenza: z.enum(['mensile', 'trimestrale', 'semestrale', 'annuale']).default('mensile').optional(),
  importoCentesimi: z.number().int().positive('clienteId, titolo e importoCentesimi sono obbligatori'),
  note: z.string().optional().nullable(),
  dataInizio: z.string().or(z.date()).default(() => new Date()).transform((val) => new Date(val)).optional(),
  dataFine: z.string().or(z.date()).optional().nullable().transform((val) => (val ? new Date(val) : null)),
  prossimaFatturazione: z.string().or(z.date()).optional().nullable().transform((val) => (val ? new Date(val) : null)),
  giornoFatturazione: z.number().int().min(1).max(31).default(1).optional(),
}).passthrough();
