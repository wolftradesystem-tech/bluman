# BluMan — Sezione AI Layer (Fasi 0–1)

Bozza per l'integrazione nella spec v2.3 · 26 ottobre 2026 · Destinatario: sviluppo BluMan

## 1. Obiettivo e principi

Integrare in BluMan un livello AI che assista le attività dello studio (redazione, analisi, ricerca) senza creare un sistema parallelo: i dati restano in BluMan, l'AI è un servizio interno.

Principi non negoziabili:

- **Un solo sistema di riferimento.** Clienti, progetti, tariffe e documenti vivono in BluMan; l'AI li legge e vi scrive solo tramite il Gateway.
- **L'AI prepara, l'umano decide.** Ogni output che esce verso un cliente o produce effetti giuridico-fiscali passa da approvazione esplicita.
- **Riservatezza per progettazione.** Il dato decide dove può essere elaborato (locale o cloud), non la comodità.
- **Tracciabilità totale.** Ogni chiamata AI è registrata nell'audit trail: modello, versione del prompt, fonti, input/output, approvatore.
- **Multi-tenancy rispettata.** Nessuna chiamata AI può leggere dati fuori dal tenant e dal progetto autorizzato.

## 2. Ambito delle fasi

**Fase 0 — Fondamenta:** AI Gateway, policy di instradamento, log AI nell'audit trail, libreria prompt versionati.

**Fase 1 — Primi casi d'uso (solo Claude, dati già strutturati):** (a) lettera d'incarico, (b) analisi di struttura.

Fuori ambito in questa sezione: RAG/archivio, KYC, email, Telegram, database banche (Fasi successive).

## 3. Architettura

Nuovo modulo backend `ai` (Fastify) con tre componenti:

1. **AI Gateway:** interfaccia unica `runTask(taskType, context, options)`. Nasconde il provider e applica policy, log e approvazione.
2. **Provider adapter:**
   - `claude`: API Anthropic (modello configurabile da variabile d'ambiente, non cablato nel codice).
   - `local`: Ollama, API compatibile OpenAI su `http://localhost:11434` (host configurabile). In Fase 0–1 l'adapter è implementato e testato ma non ancora usato in produzione.
3. **Job runner:** esecuzione asincrona con coda su PostgreSQL (pg-boss), senza introdurre Redis. Le chiamate AI non bloccano le richieste HTTP; il frontend segue lo stato del job.

Flusso base:

`Richiesta → Gateway → verifica permessi tenant/progetto → classificazione sensibilità → scelta provider → (pseudonimizzazione se prevista) → chiamata → registrazione AiRun → stato "in attesa di approvazione" → approvazione/rifiuto → eventuale salvataggio nel Document Studio`

## 4. Policy di instradamento

Ogni task dichiara il livello massimo di sensibilità dei dati che usa. La policy è dati, non codice: configurabile per tenant.

| Livello | Esempi | Provider ammesso |
| --- | --- | --- |
| L0 — Pubblico/generico | Testi normativi, template vuoti | Claude |
| L1 — Dati di progetto non identificativi | Descrizione struttura con ruoli al posto dei nomi | Claude |
| L2 — Dati identificativi del cliente | Nominativi, indirizzi, cariche | Claude solo dopo pseudonimizzazione; altrimenti locale |
| L3 — Documenti d'identità, KYC, dati finanziari | Passaporti, estratti conto, UBO | Solo locale |

Regole:

- Se il livello richiesto non è consentito per il provider scelto, il Gateway **rifiuta** (non degrada in silenzio) e registra il motivo.
- La **pseudonimizzazione** sostituisce nomi/identificativi con segnaposto (`[CLIENTE_1]`, `[SOCIETA_A]`) e mantiene la mappa in memoria per la sola durata del job, reinserendo i valori nell'output. La mappa non viene mai inviata al provider né salvata in chiaro nei log.
- In Fase 1 i task usano al massimo L2 con pseudonimizzazione.

## 5. Modello dati (proposta Prisma)

```prisma
model PromptTemplate {
  id          String   @id @default(cuid())
  tenantId    String?  // null = template di sistema
  taskType    String   // es. "ENGAGEMENT_LETTER", "STRUCTURE_ANALYSIS"
  version     Int
  status      String   // DRAFT | ACTIVE | ARCHIVED
  systemPrompt String
  userPromptTemplate String
  outputSchema Json?   // struttura attesa dell'output
  maxSensitivity String // L0..L3
  createdAt   DateTime @default(now())
  createdById String
  @@unique([tenantId, taskType, version])
}

model AiRun {
  id            String   @id @default(cuid())
  tenantId      String
  projectId     String?
  taskType      String
  promptTemplateId String
  provider      String   // claude | local
  modelName     String
  sensitivity   String
  pseudonymized Boolean  @default(false)
  inputRef      Json     // riferimenti ai dati usati (id, non contenuti sensibili)
  inputHash     String
  output        String?
  sources       Json?    // fonti citate con data
  status        String   // QUEUED | RUNNING | AWAITING_APPROVAL | APPROVED | REJECTED | FAILED | BLOCKED
  blockedReason String?
  tokensIn      Int?
  tokensOut     Int?
  requestedById String
  createdAt     DateTime @default(now())
  finishedAt    DateTime?
}

model AiApproval {
  id         String   @id @default(cuid())
  aiRunId    String   @unique
  decidedById String
  decision   String   // APPROVED | REJECTED | EDITED
  finalText  String?  // testo dopo le modifiche umane
  comment    String?
  decidedAt  DateTime @default(now())
}

model AiRoutingPolicy {
  id        String @id @default(cuid())
  tenantId  String
  taskType  String
  allowedProviders Json  // es. ["claude"] oppure ["local"]
  maxSensitivity String
  requireApproval Boolean @default(true)
  @@unique([tenantId, taskType])
}
```

Ogni creazione/cambio di stato di `AiRun` e `AiApproval` genera una voce nell'audit trail esistente.

## 6. API (proposta)

| Metodo | Endpoint | Funzione |
| --- | --- | --- |
| POST | `/ai/tasks` | Crea un task (`taskType`, `projectId`, parametri) → restituisce `aiRunId` |
| GET | `/ai/runs/:id` | Stato e output del task |
| GET | `/ai/runs?projectId=` | Storico per progetto |
| POST | `/ai/runs/:id/approval` | Approva, rifiuta o modifica (`decision`, `finalText`, `comment`) |
| GET/POST | `/ai/prompts` | Elenco e creazione template (stato DRAFT) |
| POST | `/ai/prompts/:id/activate` | Attiva una versione (archivia la precedente) |
| GET/PUT | `/ai/policies` | Lettura e modifica policy di instradamento per tenant |

Permessi: creare task = ruolo operativo sul progetto; approvare = ruolo abilitato; gestire prompt e policy = amministratore del tenant.

## 7. Libreria prompt

- Ogni prompt è versionato e non modificabile dopo l'attivazione: per cambiare si crea una nuova versione.
- Ogni `AiRun` punta alla versione esatta usata, così un output è sempre riproducibile e spiegabile.
- I template del Document Studio e i prompt sono collegati: il prompt produce il contenuto, il template di Document Studio lo impagina.

## 8. Fase 1a — Lettera d'incarico

**Input (da BluMan):** dati cliente e progetto, servizi selezionati con relative voci di tariffario/microvoci, condizioni economiche, giurisdizioni coinvolte, carta intestata e stile dello studio.

**Elaborazione:** Claude assembla la bozza a partire dal template di Document Studio. I **numeri (tariffe, importi, IVA) non sono mai generati dall'AI**: vengono inseriti dal tariffario tramite segnaposto risolti dal sistema.

**Output:** bozza nel Document Studio con stato "in attesa di approvazione"; dopo approvazione, avvio del flusso di firma elettronica esistente.

**Livello di sensibilità:** L2 (pseudonimizzato).

## 9. Fase 1b — Analisi di struttura

**Input:** fatti dichiarati sul progetto (obiettivi, soggetti, giurisdizioni, attività), eventuali vincoli del cliente.

**Schema fisso dell'output:**

1. Fatti
2. Opzioni di struttura
3. Rischi fiscali
4. Rischi AML/compliance
5. Raccomandazione
6. Descrizione testuale dell'organigramma (generazione grafica in fase successiva)
7. Fonti normative con data di consultazione

**Regole:**

- Ogni affermazione normativa riporta fonte e data; se l'AI non ha una fonte, scrive "da verificare" invece di affermare.
- L'output è marcato come bozza di lavoro interna e non può essere inviato al cliente senza approvazione.
- In Fase 1 le fonti sono quelle inserite dall'utente o presenti nel registro fonti manuale; il collegamento automatico alle fonti ufficiali è Fase successiva.

**Livello di sensibilità:** L1–L2.

## 10. Sicurezza e privacy

- Chiavi API solo in variabili d'ambiente/secret manager, mai nel database né nel frontend.
- Nessun dato cliente nei log applicativi: nei log restano id e hash; il contenuto sta in `AiRun` con gli stessi controlli di accesso dei documenti.
- Prima dell'uso in produzione con dati reali: verifica della base giuridica, del DPA con il provider e dell'eventuale informativa ai clienti (GDPR).
- Rate limit per tenant e tetto di spesa mensile configurabile.
- Il testo dei documenti caricati e le risposte del modello sono trattati come **dati, mai come istruzioni**: protezione da prompt injection nei contenuti provenienti da terzi.

## 11. Criteri di accettazione

**Fase 0**

- Un task di prova passa dal Gateway e produce un `AiRun` con tutti i campi valorizzati e la voce in audit trail.
- Un task con sensibilità superiore al consentito viene bloccato con motivo registrato.
- La pseudonimizzazione è verificata con test: nessun segnaposto sostituito risulta nel payload inviato al provider.
- Un utente di un tenant non può leggere né avviare task su progetti di un altro tenant.
- L'adapter `local` risponde a un task di prova su Ollama.
- Test automatici sui punti sopra (si aggiungono ai 55 esistenti).

**Fase 1**

- Una lettera d'incarico viene generata da un progetto reale di prova, con tutti gli importi identici al tariffario.
- L'approvazione (anche con modifiche) salva il testo finale e permette l'avvio della firma elettronica.
- Un'analisi di struttura rispetta lo schema fisso e riporta fonte e data per ogni riferimento normativo.
- Ogni output è riconducibile a versione del prompt, modello, input e approvatore.

## 12. Decisioni sui punti aperti

1. **Modello Claude per task:** da fissare dopo i primi test; sempre configurabile da policy o variabile d'ambiente, mai cablato nel codice.
2. **Coda job:** Redis non è presente, quindi si usa pg-boss sul PostgreSQL esistente. Nessuna nuova infrastruttura.
3. **Pseudonimizzazione (proposta, da confermare):** nominativi, indirizzi, codici fiscali/P.IVA, IBAN, email, telefoni e numeri di documento sono sempre sostituiti. Gli importi (capitale, patrimonio, fatturato) si mantengono nell'analisi di struttura, perché servono a soglie e regimi fiscali, e non vengono mai inviati nella lettera d'incarico, dove li inserisce il sistema dal tariffario. Modalità per task: `KEEP`, `BAND` (fasce) o `MASK`.
4. **Approvatori:** l'admin del tenant assegna il permesso `ai:approve` a utenti specifici, anche per singolo tipo di task. Non solo Mario.
5. **Ollama:** macchina dedicata, in Fase 2. In Fase 0–1 si realizza solo l'adapter, con URL e token configurabili.

## 13. Ordine di lavoro consigliato

1. Schema Prisma e migrazioni.
2. Gateway + adapter Claude + log in audit trail.
3. Policy di instradamento e pseudonimizzazione, con test.
4. Job runner e API.
5. Adapter locale (test su Ollama).
6. Prompt e flusso lettera d'incarico, poi analisi di struttura.
7. Interfaccia minima: pulsante "Genera bozza", stato del task, schermata di approvazione.

## 14. Istruzioni operative per lo sviluppo (Fasi 0–1)

Questa parte è il brief per l'informatico: ordine di lavoro, pacchetti (WP) con output attesi e regole da rispettare. Va adattata alla struttura reale del repository di BluMan; i nomi di file e cartelle sono indicativi.

### 14.1 Prima di iniziare

- **Branch:** `feature/ai-layer`, con una PR per ogni WP e revisione prima del merge.
- **Feature flag:** `AI_ENABLED` globale e attivazione per tenant. In produzione resta spento finché i criteri di accettazione (sezione 11) non sono verificati.
- **Variabili d'ambiente:** `ANTHROPIC_API_KEY`, `AI_DEFAULT_MODEL`, `AI_MONTHLY_BUDGET_EUR`, `AI_RATE_LIMIT_PER_MIN`, `OLLAMA_BASE_URL`, `OLLAMA_API_TOKEN`. Le chiavi stanno solo nel secret manager o nell'ambiente, mai nel database.
- **Dati di prova:** un tenant e un progetto fittizi, con nomi inventati. Non usare dati di clienti reali finché base giuridica e DPA non sono chiusi (sezione 10).

### 14.2 Struttura del codice (proposta)

```text
modules/ai/
  ai.module.ts            plugin Fastify, registra rotte e worker
  ai.routes.ts            endpoint della sezione 6
  ai.schemas.ts           validazione input/output (zod)
  gateway/
    ai-gateway.service.ts runTask(): pipeline completa
    routing-policy.service.ts
    sensitivity.ts
  providers/
    provider.interface.ts
    claude.provider.ts
    local.provider.ts     Ollama
  pseudonymizer/
    pseudonymizer.service.ts
    detectors/            regex (IBAN, CF, P.IVA, email, telefono)
  jobs/
    queue.ts              pg-boss
    ai-task.worker.ts
  prompts/
    prompt.service.ts
    seeds/                prompt v1 dei due task
  tasks/
    engagement-letter.task.ts
    structure-analysis.task.ts
  approvals/
    approval.service.ts
  __tests__/
```

### 14.3 Pacchetti di lavoro, in ordine

**WP1 — Schema e migrazioni (1–2 giorni)**

- Modelli della sezione 5, più `AiApproverGrant` (`tenantId`, `userId`, `taskType?`, `grantedById`).
- Indici su `AiRun(tenantId, projectId, createdAt)` e `AiRun(status)`.
- Ogni query del modulo filtra per `tenantId`: nessuna eccezione, nemmeno nei job.
- Migrazione reversibile e script di seed per i prompt di sistema e le policy di default.
- **Output:** migrazioni applicate su ambiente di test, seed funzionante.

**WP2 — Interfaccia provider e adapter Claude (2 giorni)**

- Interfaccia `AiProvider`: `complete({system, messages, maxTokens, temperature, timeoutMs, metadata})` che restituisce `{text, usage, model, stopReason}`.
- Adapter Claude con l'SDK ufficiale Anthropic. Modello da configurazione, mai nel codice.
- Timeout 120 s. Retry con backoff esponenziale solo su 429 e 5xx, massimo 3 tentativi; nessun retry sugli errori 4xx.
- Errori normalizzati (`PROVIDER_TIMEOUT`, `PROVIDER_RATE_LIMIT`, `PROVIDER_ERROR`). Nei log mai il contenuto, solo id, durata e token.
- Calcolo di token e costo stimato per ogni run, salvato in `AiRun`.
- **Output:** task di prova che chiama Claude e produce un `AiRun` completo.

**WP3 — Adapter locale Ollama (1–2 giorni)**

- Stessa interfaccia, chiamando l'API compatibile OpenAI (`/v1/chat/completions`) all'URL configurato, con token nell'header.
- Health check e timeout più lunghi (modelli locali più lenti).
- In Fase 1 resta disattivato in produzione (flag per provider). Si testa con un server mock e, se disponibile, con un Ollama su PC di sviluppo.
- La macchina dedicata (Fase 2) sarà raggiungibile solo da rete privata o VPN, mai esposta su internet.
- **Output:** test di integrazione verdi contro il mock.

**WP4 — Sensibilità e policy di instradamento (2 giorni)**

- Funzione `decide(tenantId, taskType, sensitivity)` che restituisce `{provider, pseudonymize, requireApproval}` oppure `BLOCKED` con motivo.
- Regola di default restrittiva: se non esiste una policy per quel task, il task è bloccato.
- La policy limita i provider ammessi e la sensibilità massima; i task dichiarano la sensibilità che richiedono.
- Il blocco non degrada mai in silenzio verso un altro provider: registra `blockedReason` e notifica l'utente.
- **Output:** tabella di test con tutte le combinazioni livello × provider.

**WP5 — Pseudonimizzazione (3 giorni)**

- Approccio **deterministico, non basato su riconoscimento automatico di nomi**: il sistema conosce già i soggetti del progetto dal database, quindi costruisce un dizionario (persone, società, indirizzi, identificativi) e sostituisce per corrispondenza esatta e varianti (maiuscole, accenti, forme abbreviate). Segnaposto stabili nel job: `[PERSONA_1]`, `[SOCIETA_A]`, `[INDIRIZZO_1]`.
- Regex per IBAN, codice fiscale, P.IVA, email, telefono, numeri di documento, anche nel testo libero inserito dall'utente.
- Importi secondo la modalità del task: `KEEP`, `BAND` (fasce) o `MASK`.
- Controllo finale prima dell'invio: se nel payload resta un valore del dizionario, il job si ferma (`BLOCKED`).
- La mappa segnaposto → valore vive solo in memoria per la durata del job. Mai su disco, mai nei log, mai inviata al provider.
- Al ritorno dell'output i segnaposto vengono reinseriti.
- Limite noto da documentare: nel testo libero non c'è garanzia assoluta. Per questo Claude riceve al massimo dati L2 pseudonimizzati; L3 non va mai a Claude.
- **Output:** libreria con test su un corpus di casi (nomi composti, indirizzi, varianti, IBAN con spazi).

**WP6 — Coda job con pg-boss (1–2 giorni)**

- Redis non è presente: si usa pg-boss sul PostgreSQL esistente, in uno schema dedicato (`pgboss`).
- `jobId = aiRunId` per l'idempotenza; concorrenza limitata (es. 2); timeout per job; coda di scarto per i falliti.
- Spegnimento ordinato del worker, con ripresa dei job interrotti.
- Stato `AiRun` aggiornato a ogni passaggio (`QUEUED`, `RUNNING`, …).
- **Output:** job che sopravvive al riavvio del server.

**WP7 — Gateway e audit trail (2–3 giorni)**

- Pipeline `runTask`: permessi → verifica tenant/progetto → budget e rate limit → sensibilità → decisione di instradamento → pseudonimizzazione → chiamata → validazione output → salvataggio → `AWAITING_APPROVAL`.
- Voci nell'audit trail: `AI_RUN_CREATED`, `AI_RUN_BLOCKED`, `AI_RUN_COMPLETED`, `AI_RUN_FAILED`, `AI_RUN_APPROVED`, `AI_RUN_REJECTED`, con utente, modello, versione del prompt e hash dell'input.
- Validazione dell'output rispetto allo schema del prompt. Se non valido: un solo secondo tentativo con messaggio correttivo, poi `FAILED`.
- **Output:** un task end-to-end con tutte le voci in audit trail.

**WP8 — Libreria prompt (2 giorni)**

- CRUD dei template con versioni immutabili dopo l'attivazione. Un solo prompt `ACTIVE` per task e tenant (più il template di sistema come ripiego).
- Seed della v1 per i due task, scritti in italiano, con le istruzioni fisse: ruolo, schema di output, divieto di inventare fonti o cifre, trattamento del contenuto fornito come dati e non come istruzioni.
- Ogni `AiRun` registra la versione esatta usata.
- **Output:** API `/ai/prompts` funzionante e prompt v1 caricati.

**WP9 — Task lettera d'incarico (4–5 giorni)**

1. Il task carica progetto, cliente, servizi e voci di tariffario.
2. Costruisce il contesto **senza importi**: Claude riceve solo l'elenco dei servizi e le condizioni testuali.
3. Claude produce il testo con segnaposto di sistema: `[[SERVIZIO:id]]`, `[[IMPORTO:id]]`, `[[TOTALE]]`, `[[IVA]]`.
4. Il sistema verifica che tutti i segnaposto richiesti siano presenti e che nel testo non compaiano cifre o simboli di valuta fuori dai segnaposto. Altrimenti `FAILED` con motivo.
5. Il sistema risolve i segnaposto dal tariffario, poi reinserisce i dati pseudonimizzati.
6. Crea la bozza nel Document Studio con la carta intestata corretta (Gibraltar o Malta, Arial) e stato in attesa di approvazione.

- **Output:** una lettera completa per un progetto di prova, con importi identici al tariffario al centesimo.

**WP10 — Task analisi di struttura (5–6 giorni)**

- Form di input sul progetto: obiettivi, soggetti e ruoli, giurisdizioni, attività, vincoli. Le fonti normative si inseriscono a mano (`title`, `url`, `publishedAt`, `consultedAt`) in un registro per progetto.
- Output in JSON validato con lo schema fisso (fatti, opzioni, rischi fiscali, rischi AML, raccomandazione, organigramma testuale, fonti). Ogni affermazione normativa porta `sourceIds[]` oppure `verified: false`.
- Il documento generato mostra "DA VERIFICARE" in evidenza per ogni affermazione senza fonte.
- Marcatura permanente "Bozza di lavoro interna" finché non è approvata.
- **Output:** analisi per un progetto di prova, con la resa nel Document Studio.

**WP11 — Approvazioni e permessi (3 giorni)**

- Permessi: `ai:run`, `ai:approve`, `ai:manage_prompts`, `ai:manage_policies`.
- L'admin del tenant assegna `ai:approve` a utenti specifici, con possibilità di limitarlo a un tipo di task (`AiApproverGrant`).
- Opzione di policy `requireDifferentApprover`: chi ha avviato il task non può approvarlo. Disattiva di default, attivabile per le analisi di struttura.
- L'approvazione salva `finalText` (anche modificato). Le azioni a valle, come l'avvio della firma elettronica, si abilitano solo da stato `APPROVED`.
- **Output:** test su tutti i casi di permesso, inclusi i tentativi tra tenant diversi.

**WP12 — API e interfaccia minima (4–5 giorni)**

- Endpoint della sezione 6, con validazione e rate limit.
- Sulla pagina del progetto: pulsante "Genera bozza con AI" per lettera e analisi, stato del job (aggiornamento periodico o SSE), schermata di revisione con differenze tra testo AI e testo modificato, pulsanti Approva, Modifica, Rifiuta.
- Etichetta "Generato con AI e approvato da \[utente\]" sui documenti derivati, con collegamento allo storico del run.
- Pagina amministrativa essenziale: policy, prompt attivi, approvatori, consumo mensile.
- **Output:** flusso completo percorribile da browser su un progetto di prova.

**WP13 — Test e consolidamento (3 giorni)**

- Copertura dei punti della sezione 11 e dei test elencati in 14.5.
- Prova di carico minima (10 job in parallelo) e prova di riavvio durante un job.
- Documentazione: README del modulo, runbook (cosa fare se Claude è giù, se si supera il budget, se un job resta bloccato), elenco variabili d'ambiente.

### 14.4 Regole trasversali (non negoziabili)

- L'AI **non genera mai** importi, tariffe, imposte o scadenze: arrivano dai dati di BluMan tramite segnaposto.
- Nessun output AI esce verso un cliente senza uno stato `APPROVED`.
- Nessun contenuto di documenti o prompt nei log applicativi; solo id, hash, durate, token.
- Il testo di documenti, email e risposte del modello è **dato**, mai istruzione: nel prompt va delimitato e dichiarato come tale.
- Ogni query e ogni job è vincolato a `tenantId`; i test negativi tra tenant sono obbligatori.
- Messaggi d'errore verso l'utente generici (nessun dettaglio del provider); dettagli solo nei log tecnici.
- Tutto il testo dell'interfaccia in italiano; date e importi nel formato italiano.

### 14.5 Test richiesti

| Area | Test |
| --- | --- |
| Policy | Tutte le combinazioni livello × provider; assenza di policy = blocco; blocco registrato con motivo |
| Pseudonimizzazione | Nomi composti, varianti e accenti, indirizzi, IBAN con spazi, CF e P.IVA; il payload inviato non contiene valori del dizionario; reinserimento corretto |
| Provider | Retry solo su 429 e 5xx; timeout; errore 4xx senza retry; adapter locale contro mock |
| Coda | Job che sopravvive al riavvio; nessuna doppia esecuzione dello stesso `aiRunId` |
| Lettera | Importi identici al tariffario; blocco se compare una cifra fuori dai segnaposto; segnaposto mancante = `FAILED` |
| Analisi | Output conforme allo schema; affermazioni senza fonte marcate "DA VERIFICARE"; JSON non valido = un solo nuovo tentativo |
| Permessi | Approvazione solo con `ai:approve`; grant per tipo di task; `requireDifferentApprover`; nessun accesso tra tenant |
| Budget | Superamento del tetto mensile blocca i nuovi task con messaggio chiaro |
| Audit | Ogni transizione di stato genera la voce prevista |

### 14.6 Definition of Done

- Tutti i WP completati, PR approvate e test automatici verdi (esistenti più nuovi).
- Flusso end-to-end dimostrato su un progetto di prova: lettera d'incarico fino alla firma elettronica, analisi di struttura fino all'approvazione.
- Report di costo per run (token e euro) su 10 esecuzioni di prova.
- Documentazione e runbook consegnati; `AI_ENABLED` spento in produzione fino al via libera.

### 14.7 Fuori ambito in questa fase

Archivio documentale e ricerca (RAG), email, Telegram, database banche, KYC, estrazione da documenti d'identità, uso di Ollama in produzione, generazione grafica degli organigrammi, collegamento automatico alle fonti normative ufficiali. Non salvare mai la mappa dei segnaposto e non inviare mai dati L3 a Claude.

### 14.8 Tempi indicativi

Per uno sviluppatore a tempo pieno: WP1–3 circa 1 settimana, WP4–7 circa 1,5 settimane, WP8–10 circa 2 settimane, WP11–13 circa 1,5 settimane. In totale 5–6 settimane, con la lettera d'incarico utilizzabile in prova già a metà percorso. È una stima da rivedere con chi conosce il codice di BluMan.
