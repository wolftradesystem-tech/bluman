# 05 · Fatture / Note di Credito & SDI

## 👤 Cosa fa e come si usa
Il registro **Fatture/NC** (`/invoices`) emette e traccia fatture e note di credito, con export del
tracciato **XML SdI** (FatturaPA).
- **Emettere una fattura**: dal registro o da scheda progetto (fattura su **modulo** completo,
  parziale o milestone libera); si scelgono cliente, righe, canale (SdI / standard).
- **Consultare un documento**: clicca il suo numero nel registro, oppure in **Fatturazione** dal
  progetto. La stessa scheda di **Nuova Fattura / Bozza** mostra le righe, i dati
  fiscali, gli importi salvati e le scadenze. Dalla fattura si aprono le note collegate e da ogni
  nota si può tornare alla fattura di riferimento.
- **Modificare una bozza**: nel registro scegli **Gestisci bozza → Modifica bozza**. Salva le
  modifiche prima di emettere. Se ci sono note di credito collegate, rate, incassi o movimenti
  di Prima Nota, la scheda indica il blocco e impedisce anche l’eliminazione. Il collegamento
  al cliente, al progetto o alla fattura d’origine della nota non è di per sé un blocco.
- **Dopo l’emissione**: il documento non si modifica né si elimina. La rettifica di una fattura
  emessa passa da una nota di credito; uno scarto SdI segue il flusso di ripresentazione separato.
- **Nota di Credito**: usa **NC** sulla fattura emessa, anche se saldata. Per una rettifica
  parziale seleziona almeno una riga e indica le quantità. Per chiudere la fattura scegli lo
  storno totale: se ci sono già note di credito, storna solo il residuo. **Salva bozza** non
  assegna un numero definitivo e non tocca rate, incassi o Prima Nota. Verifica gli importi
  nella scheda, poi scegli **Emetti nota di credito**. Se il residuo è cambiato, rivedi e
  risalva la bozza prima dell'emissione.
- **PDF**: la fattura riporta le condizioni di pagamento in chiaro; la nota di credito riporta
  la fattura di riferimento e il **netto a credito**, senza IBAN, rate o istruzioni di pagamento.
  Le note personalizzate restano nel PDF, anche negli allegati email. PDF, XML e invio email
  sono disponibili dopo l'emissione; emettere dal registro non trasmette automaticamente a SdI.
- **Proforma**: apri una fattura o una bozza e scegli **Scarica proforma**. Il PDF usa le stesse
  righe, aliquote, sconti, totali, modalità di pagamento e note del PDF della fattura. È marcato
  **Documento non fiscale**, non usa un numero definitivo e non aggiorna la contabilità.
  Dalla scheda del progetto scegli **Prepara bozza per proforma**, controlla le righe e salvala:
  per conservare gli stessi importi emetti la fattura da quella bozza. Le scadenze della proforma
  in bozza sono indicative; quelle definitive partono dalla data di emissione. Il modello libero
  di Document Studio non legge gli importi della fattura.
- **SdI**: generazione XML e connettore 1-click; il registro mostra lo **stato SdI** e le fatture
  scartate/da ritrasmettere.
- **Filtri**: ricerca, stato, e **periodo** (data di emissione) — che circoscrive anche i totali del
  riepilogo (emesso/incassato/sospeso/NC).

## 📐 Calcoli & logica
- **Importo proposto per ogni voce** nel compositore = **prezzo di listino** del suo articolo
  (etichetta «da listino»). Se il modulo ha un prezzo a pacchetto diverso dalla somma dei listini,
  il prezzo del modulo è ripartito **in proporzione al listino** («in proporzione al listino»), al
  centesimo: la somma delle voci è sempre il prezzo del modulo. Se gli articoli non hanno listino,
  in parti uguali («parti uguali»). Lo calcola il server; l'operatore lo può cambiare. Un modulo
  senza prezzo lascia le voci con «importo mancante», da scrivere a mano prima di emettere.
- **Sconto del progetto** (§01): si toglie da ogni modulo in proporzione al suo prezzo, quindi gli
  importi proposti sono già al netto; la fattura emessa dal progetto porta la nota «Sconto concordato
  sul progetto: X su Y», che esce nel PDF.
- **Numerazione progressiva per serie e per anno**: il progressivo è `max(numeroProgressivoSerie) +
  1` fra le fatture **emesse nell'anno in corso**, quindi riparte da `001` a ogni gennaio (art. 21
  DPR 633/72): la prima fattura del 2027 è `FT-2027/001`, non `FT-2027/043`. Un indice UNIQUE
  parziale su (studio, serie, **anno**, progressivo) protegge dai doppioni, e l'anno è quello
  **stampato nel numero** — data e progressivo vengono dallo stesso istante, così una fattura emessa
  a cavallo della mezzanotte di capodanno non è numerata 2027 e contata nel 2026.
- Nessun contatore separato da tenere allineato: cancellando le fatture, il progressivo riparte da 1.
  È il rovescio della medaglia di «niente stato in più», e vale la pena saperlo prima di cancellare.
- **IVA e totali**: calcolati dal motore (`calcolaTotaliFattura`/`fatturaEngine`); riepilogo IVA SdI
  coerente con arrotondamento **di gruppo** (evita il ±1 cent che l'SdI rifiuta).
- **NC parziale**: non annulla la fattura; riduce il residuo delle rate aperte in proporzione, e
  una rata azzerata senza incassi diventa `stornata`. Non si possono rettificare più quantità o
  importi di quelli rimasti, né emettere una nota di credito su un'altra nota di credito.
- **NC totale**: chiude la fattura e registra in Prima Nota, come uscita, solo quanto risulta già
  incassato. La registrazione contabile non esegue un bonifico.
- **Gate KYC**: l'emissione può essere vincolata alla compliance del cliente (§13).
- **L'XML si compone solo con l'anagrafica dello studio completa**: scaricandolo
  (`GET /invoices/:id/sdi-xml`) con uno dei sei campi obbligatori vuoto la risposta è **409** e il
  messaggio **nomina i campi** («manca il Codice Fiscale Societario»), invece di comporre un XML con
  la P.IVA a zero e l'indirizzo «Via Roma 1» — che non è un documento con un buco, è un documento
  falso. I sei campi e il perché sono in §16.

## 🔗 Collegamenti
- **Progetti** (§01): si fattura sul **modulo**; un progetto con fatture non si elimina (si archivia).
- **Scadenzario** (§06): la fattura genera le **rate** di incasso.
- **Prima Nota** (§07): l'incasso registra il movimento.
- **Clienti** (§02): P.IVA/CF/SDI/IBAN per l'XML.
- **Liquidazione IVA** (§08): una fattura a **esigibilità differita** entra nella liquidazione del
  periodo della fattura, e il prospetto la segnala a parte nominandola — perché per legge la sua IVA
  sarebbe esigibile al pagamento.
- **Impostazioni** (§16): l'anagrafica dello studio — senza i sei dati obbligatori l'XML non si compone.

## ⚠️ Stati limite & errori
- **Mancano i dati del cliente** → la fattura **non si emette** (409), dal progetto, dal registro e dal canone Retainer: il messaggio elenca cosa manca e il pulsante porta alla scheda del cliente. Servono **partita IVA o codice fiscale** (ne basta uno; non richiesti al cliente estero) e un **indirizzo** (sede legale o residenza). Non è stato emesso niente e nessun numero è stato usato. La nota di credito non è bloccata: corregge un documento già uscito.
- Incassare una rata **stornata** → **409**.
- Modifica, cancellazione ed emissione verificano stato e collegamenti nella stessa transazione.
- SdI scartata: verifica l'esito e usa **Ripresenta SdI**, senza riportare il documento in bozza.

## 🔧 Nota tecnica
- Rotte: `src/routes/contabilitaRegistro.ts` (`GET /invoices`, filtri+periodo+riepilogo),
  `contabilitaFatture.ts` (emissione/NC), `contabilitaSdi.ts` (SdI). Motore: `services/fatturaEngine.ts`,
  `mappaturaFatturaSdi.ts`, `sdiXmlGenerator.ts`.
- Dati del cliente per fatturare: `domain/datiFiscaliCliente.ts` (puro, usato dalle tre rotte che emettono);
  in pagina `components/contabilita/DatiClienteMancanti.tsx`.
- Frontend: `pages/InvoicesPage.tsx`.
- Schema: `Fattura` (`tipoDocumento`, `serie`, `numeroProgressivoSerie`, `data`, `statoSdi`,
  `fatturaOrigineId`), `FatturaRiga`, `ScadenzaIncasso`.
- Fonti: `.agents/AGENTS.md`, `docs/storico/AUDIT_2026-09-27/04-contabilita-fatturazione.md`.
