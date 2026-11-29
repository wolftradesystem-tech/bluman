# E2E Playwright — i sei flussi critici

Suite end-to-end dei flussi che, se si rompono, fermano lo studio e i clienti:
login con cambio password obbligatorio, firma SES della lettera d'incarico dal
portale cliente, emissione fattura dal compositore di microvoci, abbinamento di
un messaggio del cliente alla micro-voce di cui parla, il percorso dei soldi
dall'inizio alla fine (progetto → fattura → incasso → Prima Nota → saldo del conto), e il
percorso del cliente (invito → richiesta compilata → messaggi cifrati con allegati →
approvazione dello studio).

## Architettura: database usa-e-getta, mai produzione

L'unico database che esiste fuori da questi test è quello **reale** su Supabase.
Gli E2E non lo toccano mai: girano su un container Postgres 16 usa-e-getta
(`bluman-e2e-pg`, porta **5433**), creato e popolato da `scripts/e2e/prepara.mjs`.
Se la 5433 è occupata da un altro progetto, la porta si sposta con `E2E_DB_PORT` (stesso valore
per `prepara.mjs` e `avvia-backend.mjs`): in PowerShell `$env:E2E_DB_PORT="5434"`.
Il database va svuotato con `docker rm -f bluman-e2e-pg` quando non serve più.

Le protezioni, in ordine:

- `scripts/e2e/avvia-backend.mjs` cabla le URL di connessione su
  `localhost:5433` prima di avviare il server: il `.env` della root (che punta
  a Supabase) viene caricato dopo, e dotenv non sovrascrive le variabili già
  presenti.
- `playwright.config.ts` usa `reuseExistingServer: false` per il backend: se
  sulla porta 3000 girasse già un processo avviato a mano con l'ambiente di
  produzione, Playwright si rifiuta di partire invece di usarlo.
- `src/scripts/seedE2E.ts` (l'overlay) legge l'URL **solo** dalla variabile
  `E2E_DATABASE_URL`, rifiuta di girare senza, e in più esige che punti a
  `localhost`.

Una deroga dichiarata, e una sola: `avvia-backend.mjs` esporta
`E2E_SENZA_RATE_LIMIT=1`, che spegne il limitatore anti brute-force per la durata
della suite. Non è una comodità, è una tensione fra due regole giuste — l'SMTP di
prova verso Mailpit è un endpoint locale e la policy di rete lo ammette solo con
`NODE_ENV=development`, ma in development il limitatore è acceso e `/auth/login`
ammette **5 richieste al minuto** (`src/routes/auth.ts`), mentre i quattro flussi
ne fanno più di cinque in un minuto appena girano veloci. Prima della deroga la
suite passava o falliva a seconda di quanto ci mettevano i flussi precedenti: il
06/10/2026 il flusso del portale è morto in 556 ms con un `429`, mentre un'ora
prima — stessi test, stesso codice — era passato. La condizione è scritta in
`src/server.ts` accanto a quella di `NODE_ENV=test`, ed è **doppiamente
guardata**: vale solo in development, quindi in produzione la variabile non ha
effetto alcuno. Le protezioni anti brute-force restano verificate dai test
unitari, che è il posto giusto per provarle.

Le email dell'OTP di firma finiscono in **Mailpit** (`bluman-e2e-mailpit`,
SMTP su 1025, API su http://localhost:8025): un SMTP vero, per quanto di test,
perché `/portal/request-otp` annulla il codice e risponde 502 se l'invio
fallisce — un mock della sola chiamata HTTP non eserciterebbe il percorso
reale. L'helper `leggiOtpDaMailpit` (in `e2e/helpers.ts`) riconosce l'email
dall'oggetto «Codice di sicurezza» e legge il codice dallo span monospace
dell'HTML: l'invio è solo HTML (il campo Text di Mailpit è vuoto) e la riga
«Codice di firma BluMan: …» esiste solo nel testo WhatsApp.

## Esecuzione

```bash
npm run test:e2e     # prepara l'ambiente (container, migrazioni, seed) e lancia i test
npm run e2e:prepara  # solo la preparazione, senza eseguire i test
npm run e2e:reset    # riparte da zero: cancella il database di prova e lo ricrea
```

`e2e:reset` serve a chi prova l'app a mano: dopo un po' i dati di prova si riempiono di
progetti, fatture e incassi, e con questo comando si torna al punto di partenza. Chiede
conferma (si salta con `-- --si`) e tocca **un solo container, per nome esatto**:
`bluman-e2e-pg`.

Prerequisiti: Docker Desktop in esecuzione e i browser Playwright
(`npx playwright install chromium`, una volta sola per macchina).

La preparazione è idempotente: riavvia i container fermi, applica
`prisma migrate deploy`, esegue il seed master solo a database vuoto, poi
l'overlay E2E che ridefinisce sempre utenti, SMTP e progetto di test ai valori
noti — **compreso lo stato che la corsa precedente ha lasciato**: fatture, sessioni
OTP e comunicazioni del progetto di test vengono cancellate. È quello che rende la
suite ri-eseguibile: senza, «Tutte da Fatturare» non troverebbe più voci da
selezionare, il modale del primo accesso non comparirebbe più, e la risposta
scritta dal compositore della voce resterebbe abbinata. Per questo si esegue con
`npm run test:e2e`, non con `npx playwright test` da solo — e infine si **svuota la
coda di Mailpit**: i container sopravvivono tra le corse e senza flush le email
della corsa precedente resterebbero leggibili dagli helper. La suite gira con
`workers: 1`: i flussi condividono lo stesso database e quello del portale consuma
magic link e OTP soggetti a anti-abuso.

## Utenti e dati di test (dall'overlay)

| Cosa | Valore |
| :-- | :-- |
| Password staff (mario, lorenzo) | `E2E_PASSWORD` oppure `E2e-BluMan-2026` |
| Utente invitato (flusso login) | `mario.dibenedetto@bluecode.advisory` |
| Advisor attivo (flussi fattura e abbinamento) | `lorenzo.marino@bluecode.advisory` |
| Cliente portale | `cli-03` — Belfort Industries S.A. |
| Progetto di test | «Incarico E2E — Belfort Industries» (mod-m01 + mod-m02) |
| Conto bancario | «Conto operativo (dati di prova)», predefinito se lo studio non ne ha un altro |
| Anagrafica dello studio | completa (regime fiscale di prova `RF01` se mancava): la guida «Dati obbligatori dello studio» non si apre |
| Anagrafica di Belfort | giurisdizione e sede legale presenti |

Conto, regime e anagrafica sono **dati di prova**, scritti solo se mancano: l'overlay non
sovrascrive ciò che una corsa precedente, o chi sta provando l'app, ha cambiato.

I sei flussi:

- `flusso-login.spec.ts` — login dell'invitato, modale «Primo Accesso», cambio
  password, riaccesso con la nuova credenziale.
- `flusso-portale-firma.spec.ts` — magic link emesso via API, sessione
  passwordless nel portale, OTP via email letto da Mailpit, firma SES senza
  firma grafica, sigillo con Signature ID.
- `flusso-fattura.spec.ts` — scheda progetto, tab Fatturazione & SDI,
  compositore con «Tutte da Fatturare», emissione serie FT e verifica sul
  registro `GET /invoices`.
- `flusso-abbinamento-microvoce.spec.ts` — scheda Comunicazioni, selezione di un
  messaggio del portale, «🔗 Abbina a micro-voce», badge con il motivo sulla
  bolla, il messaggio nella scheda «💬 Messaggi» della micro-voce, lo slegamento
  che lo lascia nel fascicolo, e infine **la risposta scritta dal compositore
  dentro la voce**: nasce abbinata (`origine: 'microvoce'`), con il badge «✍
  scritto da qui» in entrambe le viste. È il passo 3 del piano
  `starry-percolating-hearth.md` eseguito dal browser; il messaggio in ingresso
  lo crea l'API e non il compositore, perché la cosa da provare è il **legame**,
  e il canale è il portale perché non ha un passo di consegna dopo la scrittura —
  nessuna riga di questo test contatta Meta o un SMTP.
- `flusso-percorso-completo.spec.ts` — il percorso dei soldi in fila: un progetto nuovo
  avviato come fa il wizard (il **valore** è la somma dei moduli, a database), il
  compositore della fattura con gli **importi già proposti**, la rata nello Scadenzario,
  l'**incasso con data e conto**, la Prima Nota con quel conto e il **lucchetto** (e il 409
  del server a chi prova a eliminarlo), il **saldo del conto** salito esattamente
  dell'importo incassato. Ogni corsa crea un progetto suo, quindi si rilancia senza reset.
  È il test dei passaggi fra una pagina e l'altra: i difetti dell'analisi del 26/11
  stavano tutti lì.

- `flusso-percorso-cliente.spec.ts` — il percorso del cliente in fila, con due sessioni
  separate (studio e cliente): lo studio apre un incarico per un cliente nuovo, gli prepara una
  richiesta di dati e lo avvisa; il cliente entra dal **Magic Link letto nell'email**, trova la
  richiesta in «Tocca a te», la compila con allegato e nota e manda il documento atteso (senza
  file non parte); i due si scrivono nel **canale protetto** con un file per parte, e ciascuno
  riscarica il file dell'altro identico; a riposo **niente è in chiaro** (righe del database,
  campanella, file in `uploads/`, email di avviso); un altro cliente dello studio riceve 404 e chi
  non ha accesso 401; lo studio fa sue le risposte («Usa tutte le risposte del cliente»), chiude
  il passaggio col ✓ e il cliente lo vede fra le «Chiuse» senza poterlo riscrivere (409). Ogni
  corsa crea cliente e incarico suoi. È l'unico flusso che legge il database direttamente
  (`AMBIENTE_E2E.databaseUrl`, cablato su localhost): l'API restituisce il testo decifrato e non
  può dire com'è conservato.

## Senza Docker, e in CI

Dove Docker non c'è (il runner «ci», una sessione cloud) i due servizi li avvia
`scripts/e2e/servizi-locali.mjs`, senza privilegi: il Postgres installato sulla macchina, su una
cartella dati nuova a ogni avvio dentro la cartella temporanea, e `posta-di-prova.mjs`, una casella
in memoria con il poco dell'API di Mailpit che gli helper usano. Poi la preparazione va lanciata con
`E2E_SENZA_DOCKER=1`, che salta solo i container: l'URL del database resta cablato su localhost,
migrazioni e seed sono gli stessi.

```bash
node scripts/e2e/servizi-locali.mjs avvia
E2E_SENZA_DOCKER=1 npm run test:e2e
node scripts/e2e/servizi-locali.mjs ferma    # ferma tutto e butta via il database
```

Serve Postgres installato (`sudo apt-get install -y postgresql` su Debian/Ubuntu: bastano i suoi
programmi, il servizio di sistema non viene usato) e un utente che non sia root. Lo script tocca solo
ciò che ha creato: il Postgres di quella cartella dati e il processo scritto nel suo file pid.

In CI li lancia il job `e2e` di `ci.yml`: solo sulle PR di livello sensibile, solo nel fork, uno alla
volta, con il database sulla porta 5544. È acceso dalla variabile del repo `E2E_IN_CI=si`; a mano si
prova con «Run workflow» su `ci` spuntando `e2e`.

## Pulizia

```bash
docker rm -f bluman-e2e-pg bluman-e2e-mailpit   # cancella tutto l'ambiente
```

I dati vivono solo nei container: nessuna pulizia del database di produzione è
necessaria (è il motivo per cui `cleanupTestData.ts` è diventato superfluo per
questi test).
