// Le righe di testo del PDF della fattura che dipendono da dati facoltativi, tenute qui perché si
// possano provare senza disegnare un PDF. Regola unica: il dato che manca non si scrive, e al suo
// posto non compare un valore plausibile.

/**
 * Codice SDI e sede del cliente, solo se ci sono. Prima la riga era sempre
 * «SDI: 0000000 | Sede: Italia»: per un cliente estero o senza codice la fattura dichiarava un
 * codice destinatario e un Paese che nessuno aveva indicato.
 */
export function rigaSdiSedeCliente(dati: { clienteSdiCode?: string | null; clienteSede?: string | null }): string {
  const sdi = dati.clienteSdiCode?.trim();
  const sede = dati.clienteSede?.trim();
  return [sdi ? `SDI: ${sdi}` : null, sede ? `Sede: ${sede}` : null].filter(Boolean).join(' | ');
}

const terminiPagamento: Record<string, string> = {
  immediato: 'a vista',
  bonifico_30gg: 'a 30 giorni',
  bonifico_60gg: 'a 60 giorni',
  bonifico_30_60gg: 'a 30 e 60 giorni',
  bonifico_fine_mese: 'a fine mese',
  personalizzato: 'con scadenze personalizzate',
};

const metodiPagamento: Record<string, string> = {
  bonifico: 'Bonifico',
  carta: 'Carta',
  assegno: 'Assegno',
  contanti: 'Contanti',
  stripe: 'Stripe',
};

const formatoImporto = new Intl.NumberFormat('it-IT', { useGrouping: true, minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formattaEuro(valore: number): string {
  return `${valore < 0 ? '-' : ''}€ ${formatoImporto.format(Math.abs(valore))}`;
}

export function rigaPagamento(condizionePagamento?: string | null, metodoPagamento?: string | null): string {
  const condizione = condizionePagamento?.trim();
  const termine = condizione && Object.hasOwn(terminiPagamento, condizione) ? terminiPagamento[condizione] : undefined;
  if (condizione && !termine) return `Pagamento: ${condizione}`;

  const metodo = metodoPagamento && Object.hasOwn(metodiPagamento, metodoPagamento)
    ? metodiPagamento[metodoPagamento]
    : condizione?.startsWith('bonifico_') ? 'Bonifico' : undefined;
  const testo = [metodo, termine].filter(Boolean).join(' ');
  return testo ? `Pagamento: ${testo}` : '';
}
