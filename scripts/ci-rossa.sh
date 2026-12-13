#!/usr/bin/env bash
# ci-rossa.sh <numero-pr> <id-del-run-ci>
# Le prove di una PR sono rosse: nessuna PR resta ferma in silenzio (Fabio, 10/11:
# «non voglio più che si blocchi»). Gira in automerge.yml (versione di
# produzione) quando ci.yml finisce in failure, con GH_TOKEN e GH_REPO.
#   - prove cadute per il runner (Docker, job senza passi) o per la rete (git, curl,
#     pnpm verso GitHub o il registro): rilancia le parti fallite, fino a
#     RILANCI_RUNNER volte, senza correttore (13/12);
#   - fino a MAX_GIRI volte: lancia il correttore (fix.yml, motivo=prove), che
#     legge i log del run, corregge sullo stesso ramo o, se il codice non c'entra
#     (rete, runner, tempo scaduto), rilancia le sole parti fallite;
#   - oltre: serve-fabio e avviso Telegram.
#   - ramo di un thread (dal 27/11, ramo_thread): niente fix.yml, corregge il thread; qui si contano
#     i giri e oltre MAX_GIRI serve-fabio. Se il thread non risponde, la sentinella passa la PR
#     a fix.yml («**Sentinella — correttore al posto del thread**», 13/12): da lì come un ramo qualsiasi.
# Giri contati dai commenti «**Correzione delle prove — giro N**», che scrive fix.yml.
set -Eeuo pipefail
PR="$1"; RUN="$2"
MAX_GIRI=2
# shellcheck disable=SC1091
[[ -f scripts/progetto.env ]] && source scripts/progetto.env
NOME="${NOME_PROGETTO:-${GH_REPO##*/}}"
# Rami dei thread dei Projects di Claude Code (00-metodo, punto 10): quello che dà
# Claude Code (claude/project-thread-…) o thread/…. Lì il correttore è il thread.
ramo_thread() { [[ "$1" == thread/* || "$1" == claude/project-thread-* ]]; }
log() { printf '[ci-rossa #%s] %s\n' "$PR" "$*"; }

pr="$(gh api "repos/$GH_REPO/pulls/$PR")"
[[ "$(jq -r .state <<<"$pr")" == open ]] || { log "PR non aperta"; exit 0; }
# Solo il run del commit di testa: uno vecchio è superato dal commit nuovo.
testa="$(jq -r .head.sha <<<"$pr")"
run_sha="$(gh api "repos/$GH_REPO/actions/runs/$RUN" --jq .head_sha)"
[[ "$run_sha" == "$testa" ]] || { log "run di ${run_sha:0:7}, la PR è a ${testa:0:7}: niente"; exit 0; }
prod="$(jq -r .base.ref <<<"$pr")"
ramo="$(jq -r .head.ref <<<"$pr")"

# Prove cadute per il runner, non per il codice (13/12: Docker del PC che non apre la
# porta di un servizio, «address already in use» in «Initialize containers», o un job
# senza passi). Il correttore non avrebbe niente da correggere e consumerebbe i giri:
# si rilanciano le sole parti fallite, fino a RILANCI_RUNNER volte per run (il tentativo
# lo dice GitHub, run_attempt); oltre, si va avanti come per una CI rossa. Conta il primo
# passo fallito di ogni job, perché dopo un servizio mancato cadono anche le prove; il
# riassunto `test` non conta, ripete l'esito delle altre. Un job con dei passi ma nessuno
# in failure (fermato dal suo tempo massimo) è una prova che si pianta: codice.
RILANCI_RUNNER=2
caduta="$(gh api "repos/$GH_REPO/actions/runs/$RUN/jobs?filter=latest&per_page=100" --jq '
  [.jobs[] | select(.conclusion == "failure" and .name != "test")] as $f
  | if ($f | length) > 0 and ($f | all((.steps // []) as $s | ([$s[] | select(.conclusion == "failure") | .name] | first // "") as $p
      | ($s | length) == 0 or (["Set up job", "Initialize containers", "Set up runner"] | any(. == $p))))
    then "runner \($f[0].run_attempt // 1)" else "codice" end')" || caduta=codice
read -r tipo tentativo <<<"$caduta"
# Prove cadute per la rete di GitHub o del registro (13/12, agenda #155: «RPC failed;
# HTTP 408» in un push, e il correttore non aveva niente da correggere: serve-fabio).
# Se in OGNI job fallito l'ultima riga di errore del passo fallito è uno di questi, vale
# come una caduta del runner: stesso rilancio, stesso limite. Solo errori di git, curl e
# pnpm verso la rete, mai un test rosso (ECONNREFUSED e simili restano «codice»), né un
# errore di rete di un passo prima, già ripreso («Will retry»).
RETE='RPC failed; HTTP (408|429|5[0-9][0-9])|requested URL returned error: (408|429|5[0-9][0-9])|Could not resolve host|ERR_PNPM_(META_)?FETCH_FAIL|ERR_SOCKET_TIMEOUT|early EOF|remote end hung up unexpectedly|unexpected disconnect while reading sideband|TLS handshake timeout|SSL_read: Connection reset|Failed to connect to github.com'
caduta_rete() {
  local ids id t errori volta=1
  ids="$(gh api "repos/$GH_REPO/actions/runs/$RUN/jobs?filter=latest&per_page=100" \
    --jq '.jobs[] | select(.conclusion == "failure" and .name != "test") | "\(.id) \(.run_attempt // 1)"')" || return 1
  [[ -n "$ids" ]] || return 1
  while read -r id t; do
    volta="${t:-1}"
    # Solo il passo fallito (dall'ultimo «##[group]Run» prima di «Process completed»),
    # senza il testo dello script (righe [36;1m), i WARN e i tentativi già ripresi:
    # l'ultima riga di errore prima della fine del passo deve essere di rete.
    errori="$(gh api "repos/$GH_REPO/actions/jobs/$id/logs" 2>/dev/null | awk '
      /##\[group\]Run / { n = 0; next }
      /##\[error\]Process completed with exit code/ { for (i = 1; i <= n; i++) print b[i]; exit }
      { b[++n] = $0 }' | grep -v '\[36;1m' | grep -viE 'WARN|will retry|retrying' \
      | grep -iE '(^|[^a-z])(error|fatal|err!|err_pnpm)' | tail -n 1)" || return 1
    [[ -n "$errori" ]] && grep -qE "$RETE" <<<"$errori" || return 1
  done <<<"$ids"
  echo "rete $volta"
}
if [[ "$tipo" == codice ]] && rete="$(caduta_rete)"; then read -r tipo tentativo <<<"$rete"; fi
if [[ "$tipo" == runner || "$tipo" == rete ]] && (( ${tentativo:-99} <= RILANCI_RUNNER )); then
  log "prove cadute per $([[ "$tipo" == rete ]] && echo "la rete" || echo "il runner") (tentativo $tentativo di $((RILANCI_RUNNER + 1))): rilancio le parti fallite"
  gh api -X POST "repos/$GH_REPO/actions/runs/$RUN/rerun-failed-jobs" >/dev/null || log "rilancio rifiutato (forse già in corso)"
  exit 0
fi
conta() { gh api --paginate "repos/$GH_REPO/issues/$PR/comments" --jq \
  "[.[] | select(.user.type == \"Bot\" and (.body | startswith(\"**Correzione delle prove\")) and (.body | contains(\"$1\")))] | length" \
  | awk '{s+=$1} END {print s+0}'; }

# Ramo di un thread (Projects di Claude Code, dal 27/11): le prove le corregge il thread
# che ha scritto la PR e la segue, non fix.yml (due correttori sullo stesso ramo si
# scriverebbero addosso). Qui si conta il giro con un commento, uno per run (lo script
# lo chiamano sia automerge.yml sia la sentinella), e oltre MAX_GIRI serve-fabio. Se
# il thread non manda un commit, se ne accorge la sentinella (ATTESA_THREAD).
passata="$(gh api --paginate "repos/$GH_REPO/issues/$PR/comments" --jq \
  '[.[] | select(.user.type == "Bot" and (.body | startswith("**Sentinella — correttore al posto del thread**")))] | length' \
  | awk '{s+=$1} END {print s+0}')"
if ramo_thread "$ramo" && (( passata == 0 )); then
  (( $(conta "(run $RUN)") == 0 )) || { log "run $RUN già segnalato al thread"; exit 0; }
  giri="$(conta "— thread")"
  if (( giri < MAX_GIRI )); then
    log "ramo di un thread: corregge il thread, giro $((giri + 1)) di $MAX_GIRI"
    gh pr comment "$PR" --body "**Correzione delle prove — thread, giro $((giri + 1)) di $MAX_GIRI (run $RUN)**
Prove rosse: le corregge il thread che ha scritto questa PR, sullo stesso ramo. Se entro un'ora non arriva un commit nuovo, la sentinella passa la PR al correttore del server (\`fix.yml\`)." >/dev/null
    exit 0
  fi
else
  giri="$(conta "")"
fi
if (( giri < MAX_GIRI )); then
  log "prove rosse: correttore, giro $((giri + 1)) di $MAX_GIRI"
  gh workflow run fix.yml --ref "$prod" -f pr="$PR" -f motivo=prove -f run="$RUN"
  exit 0
fi
labels="$(jq -r '[.labels[].name] | join(",")' <<<"$pr")"
[[ ",$labels," == *",serve-fabio,"* ]] && { log "già serve-fabio"; exit 0; }
log "prove ancora rosse dopo $giri correzioni: serve-fabio"
gh api -X POST "repos/$GH_REPO/issues/$PR/labels" -f "labels[]=serve-fabio" >/dev/null
gh pr comment "$PR" --body "**Ferma: prove ancora rosse dopo $giri correzioni automatiche.** Run: $(gh api "repos/$GH_REPO/actions/runs/$RUN" --jq .html_url). Non è un «mergia»: con le prove rosse il merge non parte. Serve una correzione (chiedila a Claude Code su questa PR): un commit nuovo fa ripartire tutto." >/dev/null
bash scripts/ci-notify.sh "🔴 $NOME: prove rosse anche dopo le correzioni automatiche
#$PR $(jq -r .title <<<"$pr")
$(jq -r .html_url <<<"$pr")"
