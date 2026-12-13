#!/usr/bin/env bash
# review-label.sh <numero-pr> <inizio-revisione-ISO8601> [livello]
# Mette l'etichetta di esito leggendola dal commento del revisore, poi prova il merge.
# Livello «leggero» (scripts/livello.sh, calcolato in review.yml con i file di
# produzione): il revisore non gira e l'esito è review-ok, con un commento che lo
# dice (Fabio, 10/11). Ogni altro livello, o livello vuoto: il commento del revisore.
# Gira nel job `etichetta` di review.yml (pull_request_target: versione di
# produzione) dopo il revisore, con GH_TOKEN e GH_REPO impostati.
#
# Perché uno script e non `gh pr edit` dentro il revisore: il 03/11 (PR #5) il
# revisore ha scritto il commento ma l'etichetta non è arrivata
# (permission_denials_count 2). L'etichetta è una regola fissa, non un giudizio:
# la mette uno script, sempre allo stesso modo.
#
# Dopo l'etichetta:
#   serve-fabio          → avviso Telegram (ci-notify.sh)
#   review-da-correggere → lancia il correttore (fix.yml), al massimo MAX_GIRI volte
#                          per PR; oltre, serve-fabio e avviso
#   ramo di un thread    → (Projects di Claude Code, dal 27/11; ramo_thread) il correttore è il
#                          thread che ha scritto la PR e la segue: fix.yml non parte,
#                          due correttori sullo stesso ramo si scriverebbero addosso.
#                          Il tetto resta qui: oltre MAX_GIRI richieste del revisore,
#                          serve-fabio e avviso.
#
#   ramo passato al correttore → (dal 13/12) la sentinella ha scritto «**Sentinella — correttore
#                          al posto del thread**»: il thread non rispondeva, da lì corregge fix.yml,
#                          con lo stesso tetto delle richieste del revisore (giri del thread compresi).
#
# Il commento valido è l'ultimo di un bot, scritto dopo l'inizio di QUESTA
# revisione, che comincia con «**Revisione automatica — <esito>**».
# Nessun commento valido = la revisione non c'è stata, mai review-ok. Di solito è il
# runner (`dove` fermato dal tempo su un PC carico: due PR del 12/12 finite
# a Fabio senza una decisione da prendere): nessuna etichetta, un commento «**Revisione
# senza esito <commit>**», e la sentinella rilancia la revisione, al massimo
# RILANCI_REVISIONE volte per commit (mattia, 13/12: «i mergia a mano solo se strettamente
# necessari»). Oltre: serve-fabio.
set -Eeuo pipefail
PR="$1"; SINCE="$2"; LIVELLO="${3:-}"
MAX_GIRI=2
RILANCI_REVISIONE=2
# Script COMUNE, identico in ogni progetto. Il nome negli avvisi viene da
# scripts/progetto.env: lo script gira nel checkout del ramo di produzione, mai
# in quello della PR.
# shellcheck disable=SC1091
[[ -f scripts/progetto.env ]] && source scripts/progetto.env
NOME="${NOME_PROGETTO:-${GH_REPO##*/}}"
# Rami dei thread dei Projects di Claude Code (00-metodo, punto 10): quello che dà
# Claude Code (claude/project-thread-…) o thread/…. Lì il correttore è il thread.
ramo_thread() { [[ "$1" == thread/* || "$1" == claude/project-thread-* ]]; }
log() { printf '[review-label #%s] %s\n' "$PR" "$*"; }
conta() { gh api --paginate "repos/$GH_REPO/issues/$PR/comments" --jq \
  "[.[] | select(.user.type == \"Bot\" and (.body | startswith(\"$1\")))] | length" \
  | awk '{s+=$1} END {print s+0}'; }
pr="$(gh api "repos/$GH_REPO/pulls/$PR")"

if [[ "$LIVELLO" == leggero ]]; then
  esito=review-ok
  log "livello leggero: niente revisore, $esito"
  gh pr comment "$PR" --body "**Revisione automatica — review-ok**
Livello leggero (\`scripts/livello.sh\`, \`.github/livelli.txt\` di produzione): solo documenti o file che non portano regole. Niente revisore; build e typecheck li fa la CI." >/dev/null
else
  esito="$(gh api --paginate "repos/$GH_REPO/issues/$PR/comments" --jq \
    ".[] | select(.user.type == \"Bot\" and .created_at >= \"$SINCE\") | .body" \
    | grep -oE '^\*\*Revisione automatica — (review-ok|review-da-correggere|serve-fabio)\*\*' \
    | tail -n1 | sed -E 's/.*— ([a-z-]+)\*\*$/\1/' || true)"

  if [[ -z "$esito" ]]; then
    testa="$(jq -r .head.sha <<<"$pr")"; testa="${testa:0:7}"
    rilanci="$(conta "**Sentinella — revisione rilanciata $testa**")"
    if (( rilanci < RILANCI_REVISIONE )); then
      log "nessun commento del revisore dopo $SINCE: la sentinella rilancia la revisione ($((rilanci + 1)) di $RILANCI_REVISIONE)"
      for l in review-ok review-da-correggere; do
        gh api -X DELETE "repos/$GH_REPO/issues/$PR/labels/$l" >/dev/null 2>&1 || true
      done
      gh pr comment "$PR" --body "**Revisione senza esito $testa**
La revisione non ha lasciato un esito leggibile (job saltato o fermato, di solito un runner carico, o commento senza intestazione). Non serve Fabio: la sentinella la rilancia da sola entro mezz'ora (rilancio $((rilanci + 1)) di $RILANCI_REVISIONE)." >/dev/null
      exit 0
    fi
    esito=serve-fabio
    log "nessun commento del revisore dopo $SINCE, anche dopo $rilanci rilanci: $esito"
    gh pr comment "$PR" --body "**Revisione automatica — serve-fabio**
La revisione non ha lasciato un esito leggibile neanche dopo $rilanci rilanci della sentinella (job fallito, saltato o commento senza intestazione). Guarda il run di \`review\` in Actions; per mergiare comunque serve \`ok-fabio\` (Fabio lo chiede in chat)." >/dev/null
  else
    log "esito del revisore: $esito"
  fi
fi

for l in review-ok review-da-correggere serve-fabio; do
  [[ "$l" == "$esito" ]] && continue
  gh api -X DELETE "repos/$GH_REPO/issues/$PR/labels/$l" >/dev/null 2>&1 || true   # 404 = non c'era
done
gh api -X POST "repos/$GH_REPO/issues/$PR/labels" -f "labels[]=$esito" >/dev/null

titolo="$(jq -r .title <<<"$pr")"; url="$(jq -r .html_url <<<"$pr")"
prod="$(jq -r .base.ref <<<"$pr")"
ramo="$(jq -r .head.ref <<<"$pr")"
avvisa() { bash scripts/ci-notify.sh "$1
#$PR $titolo
$url"; }
ferma() {  # ferma <giri>: correzioni esaurite
  log "già $1 correzioni: serve-fabio"
  gh api -X POST "repos/$GH_REPO/issues/$PR/labels" -f "labels[]=serve-fabio" >/dev/null
  gh pr comment "$PR" --body "**Ferma: dopo $1 correzioni automatiche il revisore trova ancora problemi.** Non è un «mergia»: \`ok-fabio\` non scavalca \`review-da-correggere\`. Serve una correzione (chiedila a Claude Code su questa PR): un commit nuovo fa ripartire la revisione." >/dev/null
  avvisa "🔴 $NOME: correzioni automatiche esaurite"
}

case "$esito" in
  serve-fabio)
    avvisa "🟠 $NOME: una PR aspetta te" ;;
  review-da-correggere)
    if ramo_thread "$ramo"; then
      # Le richieste del revisore su questa PR, compresa questa: la prima è il giro 1.
      # Valgono anche dopo il passaggio a fix.yml (il thread non scrive «Correzione
      # automatica»): thread e correttore insieme, al massimo MAX_GIRI correzioni.
      richieste="$(conta "**Revisione automatica — review-da-correggere**")"
      if (( richieste <= MAX_GIRI )); then
        if (( $(conta "**Sentinella — correttore al posto del thread**") == 0 )); then
          log "ramo di un thread: corregge il thread, giro $richieste di $MAX_GIRI"
        else
          log "ramo passato al correttore: correzione automatica, giro $richieste di $MAX_GIRI"
          gh workflow run fix.yml --ref "$prod" -f pr="$PR"
        fi
      else
        ferma "$((richieste - 1))"
      fi
    else
      giri="$(conta "**Correzione automatica")"
      if (( giri < MAX_GIRI )); then
        log "correzione automatica, giro $((giri + 1)) di $MAX_GIRI"
        gh workflow run fix.yml --ref "$prod" -f pr="$PR"
      else
        ferma "$giri"
      fi
    fi ;;
esac

# Un'etichetta messa con GITHUB_TOKEN non fa partire automerge.yml: il controllo
# del merge si lancia da qui (se la CI non è ancora verde lo rifà ci.yml alla fine).
bash scripts/automerge.sh "$PR"
