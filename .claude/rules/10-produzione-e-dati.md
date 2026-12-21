# Produzione, segreti e dati — COMUNE A TUTTI I PROGETTI

> File comune: identico in ogni repo, viene dallo Standard (repo `standard` dello stesso account,
> `templates/.claude/rules/`) e arriva da solo con `allinea.yml`. Non si modifica qui. Le
> differenze di questo progetto stanno in `90-progetto.md`.

1. **Mai segreti** in file versionati, log, messaggi, PR: uno visto in chiaro si segnala e non
   si copia. Le variabili nuove vanno in `.env.example`, con un commento.
2. **Sui server si passa dai workflow** (deploy, diagnose, backup): una sessione non usa ssh.
   Per leggere la produzione lancia da sola `diagnose.yml` con `gh api` (modi e comandi in testa
   al file; `query` in sola lettura) e ne legge il log, senza PR e senza chiedere; dopo una
   `query` cancella il log della run (`gh api -X DELETE …/actions/runs/<id>/logs`). Uno script
   nuovo solo per ciò che diagnose non sa fare; un passo una tantum va in `scripts/` e lo lancia
   la CI. **Dal PC di mattia** una sessione Remote Control, lanciata da una cartella fuori dai
   repo, fa i passi da persona (repo nuovi, `setup-github.sh`, runner, token, ssh una tantum sui
   server nostri della mappa) con le sue chiavi e il suo `gh`, senza leggere chiavi, token o
   password. Sul server solo i comandi di uno script dello Standard o del progetto, scritti nel
   thread prima di lanciarli; mai sui server di un cliente o del titolare di un prodotto.
3. **Su un server condiviso** non si toccano processi o container di altri progetti: Docker e
   pm2 solo per nome esatto, mai per sottostringa. Cosa gira su un server (gestionali, processi
   pm2 con la cartella, porte occupate) e quali sono i progetti lo dice la mappa: dove c'è il
   connettore Jarvis, il suo strumento `mappa`, letto al momento; altrimenti il repo privato
   `mappa` dello stesso account (`server/<alias>.md`, `progetti.md`), aggiunto alla sessione in
   lettura, che resta la fonte dei workflow e di Sicurezza. La mappa non si scrive a mano; se un
   server manca o la lettura è vecchia, si chiede a Fabio.
4. **Database:** mai il flag che accetta la perdita di dati, in uno script o in un workflow (se
   il push lo chiede, ci si ferma e lo si dice); schema compatibile all'indietro (prima si
   aggiunge, si toglie in una PR dopo), perché il rollback riporta il codice e non lo schema.
5. **Script sui dati:** prima a vuoto, poi `--apply`; sempre ripetibili senza danni.
6. **I divieti valgono anche senza hook.** Thread e sessioni cloud non leggono
   `.claude/settings.json`: ciò che lì è negato resta vietato. Mai leggere o toccare `.env`, né
   leggere `dist/` e `node_modules/`; niente ssh o scp (fuori dal punto 2), force-push,
   `prisma migrate` né `--accept-data-loss`; la suite intera solo in CI. Un divieto che un
   progetto aggiunge in `settings.json` va anche nei «Vincoli assoluti» del suo `CLAUDE.md`.
7. **Librerie = anche falle.** Quando si parla di librerie si guardano anche gli avvisi di
   sicurezza, non solo le versioni nuove: la issue «Sicurezza: librerie vulnerabili (R-10)» del
   repo e, per una lettura fresca, `pnpm audit --prod`. Si correggono con un override sulle sole
   versioni vulnerabili; una maggiore con una PR sua, o resta scritta nella issue col perché.
8. **Dati: Storia o Registro**, uguale ovunque, scritto in `ARCHITECTURE.md` per tabella (o tipo
   di riga). Serve a ricostruire soldi, conti o chi ha fatto cosa? **Storia**: nessun codice o
   script la cancella (solo Fabio), si archivia, e le liste sono paginate dal server. Altrimenti
   **Registro** (log, chiamate API, notifiche, eventi di collegamento, token scaduti o revocati):
   lo cancella il gestionale 60 giorni dopo la scadenza o l'ultimo uso, a lotti, dalla PR che
   crea la tabella; ciò che è ancora in uso non si tocca, e le letture riuscite ripetute non si
   registrano. Prima di pulire si verifica che nessun codice usi quelle righe come prova.
   Eccezioni in `90-progetto.md`, col perché.
