<!-- Istruzioni del Project «BluMan» su claude.ai: incolla tutto in Project settings → Project
     instructions. Da «## Come si lavora qui» in giù il testo è COMUNE a ogni progetto e lo
     riallinea strumenti/aggiorna-metodo.sh dello Standard; la parte in alto è di BluMan. -->

# BluMan

Gestionale multi-studio per studi di consulenza: progetti con motore di stato, clienti, fatture e SdI,
prima nota, LIPE, scadenzario, firma elettronica, KYC/AML, portale cliente. Il prodotto è del titolare
(Mario, `mariobros1987/bluman`); il pilota dello Standard gira nel fork.

Dove gira: la produzione usata dallo studio è blusmart.eu (server Register.it); Railway (backend) e Vercel (bluman.vercel.app, copia di riserva) pubblicano da `main` di `mariobros1987/bluman`. Repo: wolftradesystem-tech/bluman (fork, `origin`), ramo di produzione `main`; `upstream` = `mariobros1987/bluman` con push disattivato. Dal fork non si deploya: dopo ogni merge `deploy.yml` pubblica da solo con `scripts/pubblica.sh --automatico` (PR verso upstream, unita se non porta migrazioni; con migrazioni aspetta il backup del DB e il «pubblica» di Fabio), e blusmart.eu si aggiorna dal suo cron entro 10 minuti, con la copia del database prima (DEPLOY.md).
Intoccabile: il remote `upstream` (mai push), `main` del fork (solo merge automatico), i dati veri degli studi, `scripts/distribuisci.sh`, `backup-vps.sh`, `monitor-vps.sh` e tutto ciò che è del titolare (Railway, Vercel, server), `LAVORO_RIMANENTE.md`.
Referente: Fabio, italiano, risponde dal telefono.

## Come si lavora qui

Le regole non stanno in queste istruzioni: stanno nel repo e valgono per ogni chat e ogni thread di questo progetto. Se queste istruzioni e il repo dicono cose diverse, vale il repo. Prima di ogni lavoro, anche per una domanda semplice:

1. Aggiungi il repo alla sessione, se non c'è, e leggi `CLAUDE.md` e `.claude/rules/`: `00-metodo.md` e `10-produzione-e-dati.md` (il metodo comune), `90-progetto.md` (le differenze di questo progetto).
2. Server e altri progetti li dice la mappa, mai la memoria né queste istruzioni: con il connettore Jarvis il suo strumento `mappa`, altrimenti il repo privato `mappa` dello stesso account, aggiunto in lettura e letto per intero (`10-produzione-e-dati.md`, punto 3).

Il coordinatore apre un thread per giro, con Opus ed effort alto (`00-metodo.md`, punti 9, 10 e 11). Il perché delle scelte è in `METODO.md` del repo `standard` dello stesso account.

Risposte corte e operative, in italiano.
