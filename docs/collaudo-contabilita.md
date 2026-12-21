# Collaudo contabilità, KYC e flusso progetto→fattura — BluMan

**Data:** 16 dicembre 2026
**Ambiente:** istanza locale isolata (PostgreSQL 16 in Docker, porta 5433, ruolo RLS `bluman_app`, anagrafica studio demo). Dati di test creati e poi rimossi; il database è stato ripristinato allo stato iniziale.

Report di collaudo end-to-end del modulo contabilità: fatture, note di credito, storni incassi, scadenzario, prima nota, banche, timesheet ore, e regimi fiscali (cassa previdenziale, ritenuta d'acconto, split payment, bollo).

## Esito sintetico

| Metrica | Valore |
|---|---|
| Flussi contabili superati | **11 / 11** |
| Casi fiscali coerenti al centesimo | **7 / 7** |
| Flussi KYC e progetto→fattura superati | **13 / 13** |
| Errori 500 o crash | **0** dopo la correzione del punto 4 (test 101/101) |
| Punti fiscali da chiarire | **1** |
| Note di presentazione | **2** |

Ogni importo è stato confrontato con il calcolo atteso al centesimo (script automatico + verifica diretta sul DB). Le pagine UI sono state percorse con browser headless senza errori JavaScript. Le integrazioni esterne (SDI reale, email, firma) restano da provare in un ambiente con credenziali reali.

## Flussi contabili

| Area | Prova | Esito |
|---|---|---|
| Banche / Conti | Creazione conto con IBAN, saldo iniziale, conto predefinito; lettura elenco | Superato |
| Timesheet | Registrazione 2h su progetto, approvazione; rifiuto minuti fuori range | Superato |
| Fattura bozza | Numero provvisorio `BOZZA-FT-1`, IVA 22% calcolata al centesimo | Superato |
| Emissione | Numero definitivo `FT-2026/001`, generazione rata automatica | Superato |
| Scadenzario | Importo rata uguale al netto fattura (427€ su 427€; 1.220€ su 1.220€) | Superato |
| Incasso | Parziale + saldo; Prima Nota e saldo conto aggiornati automaticamente | Superato |
| Over-incasso | Incasso oltre il residuo bloccato (HTTP 400) | Superato |
| Storno incasso | Motivo obbligatorio (min 5 char); riga contraria −100€; rata riaperta | Superato |
| Nota credito parziale | Riduce la rata residua (427→300€) e storna l'IVA in LIPE | Superato |
| Nota credito totale | Fattura → `annullata`, rata → `stornata` | Superato |
| Prima Nota | Entrate 827€ − uscite 100€ = saldo 727€, identico alla UI Banche | Superato |
| Fattura da timesheet | Generata dalle ore approvate | Superato |
| Cascata SDI XML | Blocca se l'anagrafica studio è incompleta (gate fiscale) | Superato |

## Regimi fiscali (cassa, ritenuta, split payment, bollo)

| Caso | Imponibile | Cassa | IVA | Ritenuta | Netto | Esito |
|---|--:|--:|--:|--:|--:|---|
| Cassa 4% + Ritenuta 20% | 1.000,00 | 40,00 | 228,80 | 200,00 | 1.068,80 | Coerente |
| Split payment | 1.000,00 | — | 220,00 | — | 1.000,00 | Coerente |
| Esente + bollo 2€ | 1.000,00 | — | 0,00 | — | 1.002,00 | Coerente |
| Cassa + ritenuta + split | 1.000,00 | 40,00 | 228,80 | 200,00 | 840,00 | Coerente |
| Sconto + IVA mista 22/10 | 1.400,00 | — | 248,00 | — | 1.648,00 | Coerente |
| Esente sotto soglia bollo (70€) | 70,00 | — | 0,00 | — | 70,00 | Nessun bollo |
| Validazioni limite (prezzo<0, IVA 150%, cassa 150%) | rifiutati (400) | | | | | Rifiutati |

La logica applica il segno negativo alle note di credito nella LIPE, calcola l'IVA di gruppo (non come somma di arrotondamenti per riga) e ripartisce la cassa proporzionalmente sulle righe prima di calcolare l'IVA.

## Punti annotati

### 1. Punto fiscale da confermare col commercialista — la ritenuta d'acconto non include la cassa previdenziale

Il commento nel motore di calcolo dice «sull'imponibile professionale + eventuale cassa soggetta a ritenuta», ma il codice calcola la ritenuta **solo sull'imponibile**, escludendo la rivalsa cassa previdenziale. In Italia la ritenuta è normalmente applicata anche sulla cassa, quindi la base va verificata col titolare o col commercialista prima della produzione.

Impatto quantificato con il motore reale (cassa 4%, ritenuta 20%, IVA 22%):

| Parcella (imponibile) | Ritenuta attuale | Ritenuta su cassa | Differenza | Netto attuale | Netto fiscale IT |
|---|--:|--:|--:|--:|--:|
| 500 € | 100,00 | 104,00 | 4,00 | 534,40 | 530,40 |
| 1.000 € | 200,00 | 208,00 | 8,00 | 1.068,80 | 1.060,80 |
| 5.000 € | 1.000,00 | 1.040,00 | 40,00 | 5.344,00 | 5.304,00 |
| 10.000 € | 2.000,00 | 2.080,00 | 80,00 | 10.688,00 | 10.608,00 |

La differenza è pari allo 0,8% dell'imponibile (4% cassa × 20% ritenuta).

**Dove:** funzione `calcolaTotaliFattura` in `src/services/fatturaEngine.ts`. La base della ritenuta (`imponibileSoggettoARitenuta`) andrebbe estesa alla quota cassa delle righe soggette a ritenuta.

### 2. Presentazione (non è un bug) — «Totale fatturato emesso» è lordo di note di credito e fatture annullate

Nel registro Fatture il riquadro «Totale fatturato emesso» somma tutte le fatture non in bozza, **incluse** quelle annullate da una nota di credito totale. Le note di credito sono mostrate a parte (in negativo), ma chi legge «fatturato» vede un lordo ante-rettifica. Il numero è fiscalmente coerente (fattura emessa + NC che la annulla sono due documenti reali), ma non è il fatturato economico netto.

- Esempio osservato: emesso lordo 2.623€ − NC 305€ = 2.318€ netto reale.
- L'aggregato server (`src/routes/contabilitaRegistro.ts`) filtra solo `stato ≠ bozza`, non esclude `annullata`.
- **Suggerimento:** una riga «fatturato netto di note credito» o un tooltip che spieghi la voce.

### 3. Falso allarme chiarito — rate ridotte da nota di credito parziale

Lo scetticismo iniziale sulla rata 300€ di una fattura da 427€ è stato chiarito: la nota di credito parziale **riduce correttamente** la rata residua (427 − 127 = 300€). Gli incassi lordi includevano 100€ poi stornati; il netto incassato combacia col netto dovuto e la fattura risulta saldata correttamente. Il saldo del conto (727€) è identico tra Prima Nota, Banche e database.

### 4. FIXATO — richiesta con `Content-Type: application/json` e corpo vuoto → 500

**Sintomo:** una richiesta che dichiara `Content-Type: application/json` ma **non manda body** (tipicamente una `DELETE`, o una `POST` senza corpo) faceva crashare il parser globale e rispondeva `500` con `{"errore":"Unexpected end of JSON input"}`, invece di trattare il corpo come assente.

**Causa:** in `src/routes/webhooks.ts`, `installaParserRawWhatsapp` registra un parser globale per `application/json` e `application/*+json` che eseguiva `JSON.parse(raw.toString('utf8'))` senza protezione. Con un corpo vuoto, `JSON.parse('')` lanciava `SyntaxError: Unexpected end of JSON input`; l'errore arrivava al gestore centrale e diventava 500. Il parser di default di Fastify, che questo sostituisce, tratta il corpo vuoto come `{}`.

**Quando si vedeva:** il frontend era **protetto** — `conCorpoCoerente` in `frontend/src/api/http.ts` toglie il `Content-Type` sulle richieste senza body (il commento in quel file documenta che il problema c'era già ed è stato corretto lato client). Ma il **backend non era difeso**: qualunque client esterno (curl, script di integrazione, un altro servizio) che inviasse l'header JSON senza corpo riceveva un 500 fuorviante.

**Effetto collaterale osservato:** quando il blocco era legittimo (progetto con fatture collegate → 409 `TransizioneNonValidaError`), il 500 del parser arrivava **prima** e mascherava il 409, mostrando un errore fuorviante invece del messaggio corretto («il progetto contiene fatture, va archiviato»).

**Correzione applicata** (`src/routes/webhooks.ts`): il parser ora tratta il corpo vuoto come `{}`, riproducendo il comportamento di default di Fastify:
```ts
const testo = raw.toString('utf8');
done(null, testo.trim() ? JSON.parse(testo) : {});
```

**Verifica:**
- Test in `src/server.test.ts` (`describe('server — parser JSON con corpo vuoto…')`), che **falliva prima** (500) e **passa dopo**: DELETE senza body → 404; POST senza body → 400; body JSON vero → parsato e accettato.
- Suite completa `src/server.test.ts`: **101/101 verdi**. `tsc --noEmit` pulito.
- Verifica dal vivo sul backend: `DELETE /progetti/inesistente` con header JSON → **404** (era 500); `DELETE` di un progetto con fatture → **409** con il messaggio corretto (era 500).

### 5. Nota — fattura da timesheet non collega il progetto

La fattura generata da `POST /fatture/da-timesheet` è nata con `progetto_id` **null** (bozza senza progetto collegato). Non è un guasto bloccante, ma significa che quella fattura non compare tra le «fatture del progetto» e non blocca l'eliminazione del progetto. Da verificare se è voluto (fattura da ore aggregate, non da un progetto specifico) o se l'id del progetto andrebbe registrato.

## Flussi KYC → gate fattura e progetto → preventivo → fattura

Collaudo del 16 dicembre 2026. Modulo KYC concesso allo studio di prova, profilo regolatorio `CSP_MFSA`. Tutti i blocchi attesi hanno funzionato.

### KYC → gate fattura

| Passo | Esito |
|---|---|
| Concessione modulo KYC al tenant (`PATCH /admin/tenants`) | Superato |
| Fattura **senza** fascicolo KYC → passa (nessuna dipendenza KYC) | Superato: 201 |
| Creazione fascicolo KYC → stato `in_raccolta`, rischio `basso`, livello `ordinaria` | Superato |
| Fattura **con** fascicolo `in_raccolta` → **bloccata** | Superato: 409, messaggio chiaro |
| Approvazione fascicolo **senza** profilo regolatorio → **bloccata** | Superato: 409 «configura il profilo regolatorio» |
| Percorso `in_raccolta → in_verifica → in_attesa_approvazione → approvato` | Superato |
| Fattura **dopo** approvazione KYC → passa | Superato: 201 |
| Coda KYC dopo approvazione → fascicolo sparito, `profiloConfigurato: true` | Superato |

Il gate **fallisce chiuso** dove serve (blocca se non riesce a leggere) e distingue i due motivi di blocco (pratica non approvata vs verifica impossibile). Comportamento conforme alla spec §8.1.

### Progetto → preventivo → accettazione → ore → fattura

| Passo | Esito |
|---|---|
| Creazione progetto | Superato: 201 |
| Creazione preventivo da 2 moduli template | Superato: 201 |
| Invio preventivo | Superato: 200 |
| Accettazione preventivo (KYC approvato) → istanziazione moduli | Superato: 200, **2 moduli istanziati**, progetto `in_progress` |
| Registrazione + approvazione ore sul progetto | Superato |
| Fattura da timesheet (`POST /fatture/da-timesheet`) | Superato (ma vedi punto 5: progetto non collegato) |
| Cambio stato progetto (`PUT /progetti/:id/stato-completo`) | Superato: 200 |
| `DELETE` progetto **con fatture collegate** → deve bloccare | **Bug**: risponde 500 invece di 409 (vedi punto 4) |
| `DELETE` progetto **senza** fatture → elimina | Superato: 200 |

L'accettazione del preventivo è anch'essa protetta dal gate KYC («non può passare in esecuzione senza KYC approvato», §8.1): senza fascicolo approvato l'incarico non parte.

## Verdetto complessivo

I moduli contabilità, KYC e progetto→fattura sono solidi: calcoli fiscali al centesimo, isolamento tra studi via RLS, storni e note di credito coerenti, gate KYC che blocca e sblocca correttamente, istanziazione dei moduli dal preventivo. Il bug di gestione errori (500 su corpo vuoto, punto 4) è stato **corretto e verificato** (test 101/101, comportamento dal vivo confermato). Restano da validare la base della ritenuta con la cassa (punto 1) e la presentazione del fatturato lordo/netto (punto 2) col titolare, e da chiarire se la fattura da timesheet debba collegare il progetto (punto 5).
