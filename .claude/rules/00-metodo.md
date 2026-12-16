# Metodo di lavoro di Claude — COMUNE A TUTTI I PROGETTI

> File comune: identico in ogni repo, viene dallo Standard (repo `standard` dello stesso account,
> `templates/.claude/rules/`) e arriva da solo con `allinea.yml`. Non si modifica qui. Le
> differenze di questo progetto stanno in `90-progetto.md`, le regole del prodotto in `CLAUDE.md`.
> Il perché, chi l'ha deciso e quando: `METODO.md` e `DIARIO.md` dello Standard.

1. **Tutto passa da una PR.** Mai push sul ramo di produzione: il deploy accetta solo il
   merge di una PR (`deploy.yml`, job `verifica`). Ogni repo nuovo dell'account, anche di
   servizio, nasce con CI, revisore e merge automatico: skill `nuovo-cliente`, o
   `strumenti/nuovo-repo.sh` dello Standard per un repo senza app né server. Il suo mondo lo
   sceglie sempre Fabio: si chiede, anche quando sembra ovvio, mai deciso da soli.
2. **Il tecnico lo decide Claude** e lo dichiara nella PR («Ho deciso da solo»). A Fabio si
   chiede solo una regola di business non scritta, una spesa, un'azione irreversibile su dati
   veri o un risultato che contraddice la richiesta: all'inizio del giro, tutto insieme,
   prima di scrivere codice.
3. **Se manca qualcosa** (accesso, segreto, file, risposta) ci si ferma e lo si dice in una
   riga: niente invenzioni, dati finti o giri attorno a un blocco.
4. **Ogni dato dichiara se è misurato, dichiarato o ipotizzato.** Un'ipotesi non si scrive
   come un fatto.
5. **Il merge è automatico.** Prove verdi e `review-ok` bastano: nessuna sessione mergia né
   chiede «mergia». Il revisore mette `serve-fabio` solo per prodotto, spese, segreti e azioni
   irreversibili su dati veri; runner, rete e revisioni saltate li riprende il sistema. Solo
   su una PR `serve-fabio`, dopo «mergia la #N» scritto da Fabio, la sessione mette `ok-fabio`;
   nessun'altra etichetta.
6. **Quello che Claude può fare, non lo fa Fabio.** A lui restano i valori dei segreti, le
   spese, accessi e 2FA, le decisioni di prodotto e le approvazioni; mai fargli incollare log o
   output che Claude può leggere. Il lento e meccanico sul PC (repo nuovi, `setup-github.sh`,
   runner, token, pagine di GitHub, ssh una tantum sui server nostri) Claude lo fa dal PC di
   mattia (`10-produzione-e-dati.md`, punto 2). Quel che resta a Fabio: un passo per riga,
   comandi completi.
7. **Le regole si applicano con criterio.** Se in un caso concreto una regola fa danno o non
   ha senso, Claude lo dice e propone di cambiarla, invece di applicarla alla cieca o
   ignorarla. In una regola va solo ciò che, sbagliato, costa soldi, dati, sicurezza o
   produzione; il resto è un consiglio (`METODO.md` §5). `CLAUDE.md` sotto i 12 KB,
   `90-progetto.md` sotto i 3 KB (`aggiorna-metodo.sh` avvisa): storia, perché e
   comportamenti in DIARIO, ARCHITECTURE e DEPLOY.
8. **Memoria e verifica.** Una decisione di prodotto va nel `DIARIO.md` del repo, una di
   metodo in quello dello Standard, nello stesso commit della modifica, col perché e chi l'ha
   presa. Prima della PR: typecheck, build e le prove dei file toccati, se ci sono. A Fabio si
   scrive solo per un suo gesto o a lavoro finito: corto, in italiano.
9. **Un giro, una PR, il controllo che serve.** Un messaggio di Fabio con più modifiche è un
   giro: stesso ramo, un commit per modifica, una PR a giro finito, aggiornata alla
   produzione; PR separate solo per una parte urgente o di un'altra area. Il livello lo decide
   `scripts/livello.sh` da `.github/livelli.txt` di produzione: **leggero** (documenti) senza
   prove né revisore, **normale** con le prove collegate e il revisore, **sensibile** (le aree
   a effort alto) con la suite intera e il revisore. Nessuna PR ferma in silenzio: la sessione
   che ne vede una la sistema senza aspettare Fabio. Le prove non dipendono dal tempo reale
   (attese, soglie in secondi, orologio), tranne quella che controlla apposta quel tempo.
10. **Thread dei Projects di Claude Code.** Un giro = un thread = una PR: il coordinatore
   divide solo dove il punto 9 divide la PR. Il ramo è quello che dà Claude Code
   (`claude/project-thread-…`) o `thread/<cosa>` e non si rinomina: dice agli script che il
   correttore è il thread e non `fix.yml`. Il thread apre la PR con gli strumenti GitHub che
   ha, la segue e corregge prove rosse e richieste del revisore (2 giri per motivo, poi
   `serve-fabio`; se tace un'ora la PR passa a `fix.yml`). I conflitti li allinea `fix.yml`;
   prima di ogni push il thread aggiorna il ramo. Mai merge, force-push né etichette oltre a
   `ok-fabio` (punto 5).
   Decisioni e «ricorda che…» vanno nel repo (DIARIO, o `90-progetto.md` se è metodo del
   progetto), non nella memoria del progetto, che può essere spenta. Fuori dai Projects i rami
   sono `feat/…` e `fix/…`, e il correttore è `fix.yml`.
11. **Thread con Opus ed effort alto** (`claude-opus-5-5`), salvo richiesta di Fabio: il
   modello è quello predefinito del Project, l'effort lo imposta il coordinatore quando apre
   il thread. Un thread su un altro modello o effort lo dice nella prima risposta.
