# Produzione, segreti e dati — COMUNE A TUTTI I PROGETTI

> File comune: identico in ogni repo, viene dallo Standard (repo `standard` dello stesso account).
> Non si modifica qui: si cambia nello standard e si riporta con
> `strumenti/aggiorna-metodo.sh`. Le differenze di questo progetto stanno in
> `90-progetto.md`.

1. **Mai segreti** in file versionati, log, messaggi, PR. Se se ne vede uno in
   chiaro, si segnala e non si copia. Il `.env` vero non si tocca da una sessione;
   le variabili nuove vanno in `.env.example` con un commento.
2. **Sui server si passa dai workflow** (deploy, diagnose, backup): una sessione
   non usa SSH. Per leggere la produzione la sessione lancia da sola `diagnose.yml`
   con `gh api` (modi `riepilogo`, `errori`, `cerca`, `query` in sola lettura,
   `container`, `file`; comandi in testa al file) e ne legge il log, senza PR e
   senza chiedere a Fabio; dopo una `query`, letto il risultato, cancella il log
   della run (`gh api -X DELETE …/actions/runs/<id>/logs`): i dati non restano su
   GitHub. Uno script nuovo solo per ciò che diagnose non sa fare (mattia,
   12/12). Un passo una tantum si scrive in `scripts/` e lo lancia la CI, o
   Claude dal PC di mattia. **Dal PC di mattia** (mattia, 16/12): una sessione
   Remote Control lanciata da una cartella fuori dai repo fa i passi che prima
   faceva una persona (repo nuovi, `setup-github.sh`, runner «ci» e delle
   decisioni, token, ssh una tantum sui server nostri della mappa), con le sue
   chiavi e il suo `gh`, senza leggere chiavi, token o password. Sul server solo
   i comandi di uno script dello Standard o del progetto, scritti nel thread prima
   di lanciarli; mai sui server di un cliente o del titolare di un prodotto.
3. **Su un server condiviso** non si toccano processi o container di altri
   progetti. Docker e pm2 solo per nome esatto, mai per sottostringa. Cosa gira
   su un server (gestionali, processi pm2 con la cartella, porte occupate) lo
   dice la mappa: il repo privato `mappa` dello stesso account, `server/<alias>.md`,
   che si aggiunge alla sessione in lettura. La scrive un workflow automatico
   (METODO §0), mai a mano; se un server manca o la lettura è vecchia, si
   chiede a Fabio.
4. **Database:** mai il flag che accetta la perdita di dati in uno script o in
   un workflow (se il push lo chiede, ci si ferma e lo si dice); schema
   compatibile all'indietro (prima si aggiunge, si toglie in una PR successiva),
   perché il rollback riporta il codice e non lo schema.
5. **Script sui dati:** prima a vuoto, poi `--apply`; sempre ripetibili senza danni.
6. **I divieti valgono anche senza hook.** Le sessioni cloud e i thread dei
   Projects non leggono `.claude/settings.json` (permessi e hook): quello che lì è
   negato resta vietato a mano. Non si leggono `.env` né `dist/`/`node_modules/`,
   niente `ssh`/`scp` (fuori dal punto 2), force-push, `prisma migrate` né `--accept-data-loss`, e la
   suite intera non si lancia in locale (la fa la CI). Un divieto che un progetto
   aggiunge in `settings.json` (un file di config vero, una cartella di dati) si
   scrive anche nei «Vincoli assoluti» del suo `CLAUDE.md`.
7. **Librerie = anche falle** (mattia, 13/12). Quando si parla di librerie
   (aggiornamenti, stato, «sono aggiornate?») si guardano sempre anche gli avvisi
   di sicurezza, non solo le versioni nuove: la issue «Sicurezza: librerie
   vulnerabili (R-10)» del repo, che il controllo settimanale di Sicurezza apre e
   chiude da solo, e per una lettura fresca `pnpm audit --prod`. Una libreria
   all'ultima minore può avere una falla, anche in una sotto-dipendenza. Si
   correggono con un override sulle sole versioni vulnerabili; una maggiore con
   una sua PR, o resta scritta nella issue col perché.
