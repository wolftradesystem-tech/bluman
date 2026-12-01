// RBAC lato server: la mappa rotta → modulo della Matrice Permessi.
//
// Fino a settembre 2026 la matrice PermessoModulo era consultata solo dal
// frontend (Sidebar e guard di App nascondono le pagine): l'API restava aperta
// a chiunque avesse un JWT valido, e un collaboratore con «invoices: denied»
// poteva chiamare POST /invoices con curl. L'enforcement vive nell'hook
// onRequest di server.ts, che usa questa mappa per tradurre il pattern di
// rotta nella chiave modulo.
//
// Le chiavi sono SOLO quelle che la matrice dello studio gestisce davvero
// (OperatorDetailModal — le stesse elencate nel commento a PermessoModulo in
// schema.prisma, più «reports»): una chiave senza riga su database ricade sul
// default per ruolo (`permessoDefaultPerRuolo`, allineato al frontend), non su
// «accesso pieno», quindi mappare una rotta a una chiave che nessuno può
// configurare non è codice morto — l'advisor passa comunque, i collaboratori
// partono ristretti.
// Le rotte fuori da questa mappa (auth, notifiche, documenti, portale, tenant,
// admin, webhooks, cron, timesheet, search…) non passano dal RBAC
// per modulo: restano protette dall'autenticazione e dai guard di ruolo
// esistenti. Il criterio per allargare la mappa è sempre lo stesso: prima si
// aggiunge la chiave alla matrice lato frontend, poi qui la rotta.

/** Le chiavi modulo che la Matrice Permessi dello studio può configurare. */
export const MODULI_RBAC = [
  'projects',
  'clients',
  'invoices',
  'scadenzario',
  'primanota',
  'banks',
  'retainers',
  'reports',
  'communications',
  'posta',
  'documents',
  'library',
  'audit',
] as const;

export type ModuloChiaveRbac = (typeof MODULI_RBAC)[number];

/**
 * Pattern di rotta → chiave modulo, dal più specifico al più generico: la
 * prima corrispondenza vince. Senza l'ordine, `/invoices/scadenze/:id/incassi`
 * (scadenzario) cadrebbe nel prefisso `/invoices` (fatture).
 */
const ROTTE_MODULO: ReadonlyArray<readonly [prefisso: string, modulo: ModuloChiaveRbac]> = [
  // Scadenzario e solleciti vivono sotto il prefisso /invoices ma appartengono
  // al modulo Scadenzario Incassi, non al registro fatture.
  ['/invoices/scadenzario', 'scadenzario'],
  ['/invoices/scadenze', 'scadenzario'],
  ['/invoices/solleciti', 'scadenzario'],
  // La via adapter per emettere fattura da scheda progetto: muove la
  // contabilità, non il progetto.
  ['/progetti/:id/fatture', 'invoices'],
  // «Segna come letto» è un'azione di servizio sulla scheda progetto, non una lettura della
  // conversazione: resta su `projects`. Così chi ha `communications = read` (vede la chat ma non
  // scrive) può comunque azzerare il contatore dei non letti — altrimenti la campanella non si
  // spegnerebbe mai, perché `read` blocca ogni metodo diverso da GET/HEAD.
  ['/progetti/:id/comunicazioni/segna-lette', 'projects'],
  // Il fascicolo comunicazioni del progetto appartiene al modulo Comunicazioni, non al progetto:
  // dentro ci sono i messaggi dei clienti. Sta PRIMA di `/progetti` perché la prima
  // corrispondenza vince. Vedi la nota su `/comunicazioni` più in basso (voce 4, 09/10/2026).
  ['/progetti/:id/comunicazioni', 'communications'],
  ['/progetti', 'projects'],
  ['/preventivi', 'projects'],
  // La chat della micro-voce è la stessa conversazione del cliente, quindi lo stesso modulo.
  ['/microvoci/:id/comunicazioni', 'communications'],
  ['/microvoci', 'projects'],
  ['/passaggi', 'projects'],
  ['/checklist', 'projects'],
  ['/operatori-suggeriti', 'projects'],
  ['/clienti', 'clients'],
  ['/invoices', 'invoices'],
  ['/fatture', 'invoices'],
  // Ciclo passivo e liquidazione IVA: nell'app stanno dietro la chiave `invoices` (menu e
  // ProtectedModule), ma via API erano aperti a qualunque collaboratore autenticato. Stessa chiave
  // qui: nessuna voce nuova in matrice. L'esterno resta escluso a monte (PREFISSI_VIETATI_ESTERNO).
  ['/fornitori', 'invoices'],
  ['/fatture-ricevute', 'invoices'],
  ['/liquidazione-iva', 'invoices'],
  ['/contratti-ricorrenti', 'retainers'],
  ['/prima-nota', 'primanota'],
  ['/conti-bancari', 'banks'],
  // L'intero modulo Comunicazioni è governato dalla matrice — invio E lettura della casella.
  // L'admin decide, per ogni collaboratore (interno o esterno), chi può scrivere ai clienti
  // (write), chi può solo consultare la conversazione (read → l'invio è bloccato, la lettura no)
  // e chi non vede nulla (denied). Nessuna riga = default per ruolo (vedi `permessoDefaultPerRuolo`).
  //
  // Fino al 09/10/2026 erano mappate le sole quattro rotte `/comunicazioni/invia-*` (voce 4 del
  // piano: la lettura della posta in ingresso resta libera — mentre l'invio no — era una
  // asimmetria che nessuno aveva chiesto). Adesso è un prefisso solo: `/comunicazioni/email-in-arrivo`,
  // `/comunicazioni/poll-imap-allegati` e `/comunicazioni/signal-in-arrivo` leggono la casella
  // dello studio e i messaggi dei clienti, ed è esattamente la materia del modulo.
  // Stanno tutte dietro l'autenticazione (non sono in ROTTE_PUBBLICHE): le chiama il frontend
  // col JWT dell'operatore, non un relay esterno.
  ['/comunicazioni', 'communications'],
  // Accentratore delle mail: la posta dei clienti raccolta dalle loro caselle. Chiave propria e non
  // `communications`, perché lì il default dei collaboratori è «write»: qui dentro c'è tutta la
  // posta di un cliente, non la sua conversazione con lo studio, e di default la vede solo chi
  // risponde dello studio. Ai collaboratori interni la apre l'admin dalla matrice.
  ['/posta', 'posta'],
  // Vault documentale e Document Studio (§01): la matrice vale anche via API, non solo nell'UI. Un
  // collaboratore con documents=read consulta ma non carica/firma/elimina; denied blocca; write pieno.
  // NB: il portale cliente (/portal/documenti) NON è qui (ruolo cliente, gestito a parte).
  ['/documenti-template', 'documents'],
  ['/documenti', 'documents'],
  ['/ai', 'documents'],
  // Libreria: catalogo articoli e moduli template (gestione). GET resta consentito con read; le
  // reference-data condivise (giurisdizioni) restano fuori dalla mappa per non rompere il wizard.
  ['/moduli-template', 'library'],
  ['/articoli', 'library'],
  // I form che il cliente compila per un articolo (titolare, 28/11/2026): sono Libreria.
  ['/form-master', 'library'],
  ['/reports', 'reports'],
  ['/audit-logs', 'audit'],
];

/**
 * La chiave modulo cui appartiene una rotta, o undefined se la rotta non è
 * soggetta al RBAC per modulo. `patternRotta` è il pattern di Fastify
 * (`/clienti/:id`), non l'URL della richiesta: i parametri già risolti non
 * devono influire sul mapping.
 */
export function moduloDellaRotta(patternRotta: string | undefined): ModuloChiaveRbac | undefined {
  if (!patternRotta) return undefined;
  for (const [prefisso, modulo] of ROTTE_MODULO) {
    if (patternRotta === prefisso || patternRotta.startsWith(`${prefisso}/`)) return modulo;
  }
  return undefined;
}

/**
 * Rotte fuori dalla matrice che il collaboratore_esterno non deve raggiungere: dati AML,
 * posta dei clienti, fornitori, ciclo passivo, IVA, fascicolo del commercialista, firme. Non sono chiavi
 * configurabili: è un divieto per ruolo, valutato nell'hook di server.ts prima della matrice.
 */
export const PREFISSI_VIETATI_ESTERNO = [
  '/kyc',
  // La posta dei clienti non si apre a chi è fuori dallo studio, nemmeno dalla matrice.
  '/posta',
  '/fornitori',
  '/fatture-ricevute',
  '/liquidazione-iva',
  '/contabilita/anteprima-fascicolo-commercialista',
  '/contabilita/export-fascicolo-commercialista',
  '/firme',
] as const;

/** Stesso confronto di `moduloDellaRotta`: uguale al prefisso o prefisso seguito da `/`. */
export function rottaVietataAllEsterno(patternRotta: string | undefined): boolean {
  if (!patternRotta) return false;
  return PREFISSI_VIETATI_ESTERNO.some((p) => patternRotta === p || patternRotta.startsWith(`${p}/`));
}

export type LivelloPermesso = 'denied' | 'read' | 'write';

/**
 * Default per ruolo quando NON esiste una riga `PermessoModulo`, allineato a `getUserPermission` del
 * frontend (`frontend/src/utils/rbac.ts`). Chiude il buco «server default permissivo ⇄ UI restrittiva
 * per ruolo»: prima «nessuna riga» = accesso pieno lato API, e un collaboratore_esterno senza matrice
 * configurata poteva leggere via API IBAN/CF/UBO di tutti i clienti (rilievo audit sicurezza, Alta).
 * `super_admin` non passa di qui (bypassa a monte nell'hook); il ruolo `cliente` ha il suo guard.
 * L'advisor resta pieno su tutto tranne l'audit.
 */
export function permessoDefaultPerRuolo(ruolo: string | undefined, modulo: ModuloChiaveRbac): LivelloPermesso {
  if (ruolo === 'advisor') {
    return modulo === 'audit' ? 'denied' : 'write';
  }
  if (ruolo === 'collaboratore_interno' || ruolo === 'operator') {
    if (modulo === 'projects' || modulo === 'communications') return 'write';
    if (modulo === 'clients' || modulo === 'documents' || modulo === 'library') return 'read';
    return 'denied';
  }
  if (ruolo === 'collaboratore_esterno') {
    if (modulo === 'projects' || modulo === 'communications') return 'write';
    if (modulo === 'documents') return 'read';
    return 'denied';
  }
  return 'denied';
}
