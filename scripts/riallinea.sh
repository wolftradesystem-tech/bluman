#!/usr/bin/env bash
# riallinea.sh --apri | --unisci <ramo> <esito-della-ci>
# Script PROPRIO di BluMan (non dello Standard). Quando il titolare scrive da solo su
# upstream/main, main del fork non discende più da upstream/main e pubblica.sh si ferma
# (uscita 4). Qui si porta upstream/main nel fork con un merge VERO: il merge automatico
# fa squash, che perde proprio la discendenza (successo il 4/12, pubblicazione ferma
# fino al 12/12). mattia, 12/12: «sì, automatico». DEPLOY.md, «Riallineamento».
#
#   --apri    lo lancia deploy.yml quando pubblica.sh esce con 4 (GH_TOKEN = PUBBLICA_TOKEN:
#             una PR aperta con il token del workflow non farebbe partire la CI). Crea il
#             ramo riallinea/<upstream>-<fork> con il merge di upstream/main su main e apre
#             la PR in BOZZA: in bozza il revisore e automerge.sh (squash) non la toccano.
#             Con conflitti non apre niente ed esce con 2: serve una sessione.
#   --unisci  lo lancia riallinea.yml quando la CI del ramo finisce (GH_TOKEN = PUBBLICA_TOKEN,
#             che può unire anche file di .github/workflows/; TOKEN_WORKFLOW = token del workflow,
#             solo per togliere la bozza senza far partire il revisore). Con la CI verde, e solo se la testa del ramo è ESATTAMENTE il merge
#             di main e upstream/main di adesso (niente commit in più, niente file cambiati
#             dentro il merge), toglie la bozza, unisce con merge commit e rilancia deploy.yml.
#             Altrimenti avvisa e si ferma: ricomincia alla pubblicazione dopo.
#
# Il codice che entra è quello del titolare, già in produzione da lui: passa la CI, non il
# revisore (giudicherebbe il suo lavoro con le nostre regole e lo fermerebbe ogni volta).
set -Eeuo pipefail
UP=mariobros1987/bluman
FORK=wolftradesystem-tech/bluman
PREFISSO=riallinea/
URL_FORK="${URL_FORK:-https://github.com/$FORK.git}" # solo le prove lo cambiano
log() { printf '[riallinea] %s\n' "$*"; }
notifica() { bash scripts/ci-notify.sh "$1"; }

git fetch --quiet origin main
git fetch --quiet upstream main
testa="$(git rev-parse origin/main)"; base="$(git rev-parse upstream/main)"

# Le PR di riallineamento aperte (solo rami del fork con il prefisso).
aperte() {
  gh api "repos/$FORK/pulls?state=open&base=main&per_page=100" \
    --jq ".[] | select(.head.repo.full_name == \"$FORK\" and (.head.ref | startswith(\"$PREFISSO\"))) | \"\(.number) \(.head.ref)\""
}

apri() {
  if git merge-base --is-ancestor "$base" "$testa"; then
    log "niente da riallineare: main (${testa:0:7}) discende già da upstream/main (${base:0:7})"
    exit 0
  fi
  local ramo="${PREFISSO}${base:0:7}-${testa:0:7}" n r
  while read -r n r; do
    [[ -n "$n" ]] || continue
    if [[ "$r" == "$ramo" ]]; then log "PR già aperta: https://github.com/$FORK/pull/$n"; exit 0; fi
    # Superata: main o upstream sono andati avanti. Si chiude e si riapre su quelli nuovi.
    gh api -X PATCH "repos/$FORK/pulls/$n" -f state=closed >/dev/null
    gh api -X DELETE "repos/$FORK/git/refs/heads/$r" >/dev/null 2>&1 || true
    log "chiusa la #$n ($r): superata"
  done < <(aperte)

  git checkout --quiet -B "$ramo" "$testa"
  if ! git -c user.name="bluman-riallinea" -c user.email="noreply@github.com" \
      merge --quiet --no-ff --no-edit -m "Porta upstream/main (${base:0:7}) nel fork: il titolare ha pubblicato da solo" "$base"; then
    local conflitti
    conflitti="$(git diff --name-only --diff-filter=U | head -n 10 | tr '\n' ' ')"
    git merge --abort || true
    log "conflitti con upstream/main (${base:0:7}): $conflitti"
    log "serve una sessione: porta upstream/main nel fork a mano, con un merge commit (DEPLOY.md, «Riallineamento»)"
    exit 2
  fi
  # Il token solo dall'ambiente, con un helper: mai nell'URL, mai nel log.
  git -c credential.helper= \
      -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' \
      push --quiet "$URL_FORK" "HEAD:refs/heads/$ramo"

  local commit migr corpo pr
  commit="$(git log --no-merges --format='- %h %s (%an)' "$testa..$base" | head -n 30)"
  migr="$(git diff --name-only "$testa...$base" -- prisma/migrations | sed -nE 's#^prisma/migrations/([^/]+)/.*#\1#p' | sort -u)"
  corpo="$(mktemp)"
  {
    echo "## Piano o richiesta"
    echo "Riallineamento automatico (scripts/riallinea.sh, mattia 12/12): il titolare ha pubblicato su \`$UP\` main (\`${base:0:7}\`) commit che il fork non ha, e la pubblicazione si è fermata. Questa PR porta \`upstream/main\` in \`main\` del fork con un merge vero."
    echo
    echo "## Cosa entra"
    echo "${commit:-"- (solo merge commit)"}"
    if [[ -n "$migr" ]]; then
      echo
      echo "Migrazioni del titolare (già applicate da lui in produzione): $(tr '\n' ' ' <<<"$migr")"
    fi
    echo
    echo "## Come si unisce"
    echo "Da sola, in bozza: con la CI verde \`riallinea.yml\` controlla che la testa sia esattamente il merge di \`main\` e \`upstream/main\` di adesso, la unisce con merge commit (non squash) e rilancia la pubblicazione. Niente revisore: il codice è del titolare ed è già in produzione da lui."
  } > "$corpo"
  pr="$(gh api -X POST "repos/$FORK/pulls" -f title="Riallinea il fork al titolare (${base:0:7})" \
        -f head="$ramo" -f base=main -F draft=true -F body=@"$corpo" --jq .number)"
  rm -f "$corpo"
  log "PR aperta in bozza: https://github.com/$FORK/pull/$pr"
  log "si unisce da sola con la CI verde (riallinea.yml), poi riparte la pubblicazione"
}

unisci() {
  local ramo="$1" esito="$2" pr json sha p1 p2 extra atteso c url
  [[ "$ramo" == "$PREFISSO"* ]] || { log "ramo $ramo: non è un riallineamento"; exit 0; }
  pr="$(aperte | awk -v r="$ramo" '$2 == r { print $1; exit }')"
  [[ -n "$pr" ]] || { log "nessuna PR aperta per $ramo"; exit 0; }
  json="$(gh api "repos/$FORK/pulls/$pr")"
  sha="$(jq -r .head.sha <<<"$json")"
  url="https://github.com/$FORK/pull/$pr"
  [[ "$(jq -r .draft <<<"$json")" == true ]] || { log "#$pr non è più in bozza: la segue chi l'ha tolta"; exit 0; }

  if [[ "$esito" != success ]]; then
    log "CI $esito su #$pr"
    notifica "🔴 bluman: il riallineamento col titolare ha la CI rossa ($esito), la pubblicazione resta ferma. Serve una sessione.
$url"
    exit 0
  fi

  # La testa deve essere ESATTAMENTE il merge di main e upstream/main di adesso.
  git fetch --quiet origin "refs/heads/$ramo"
  read -r _ p1 p2 extra < <(git rev-list --parents -n 1 "$sha")
  if [[ -n "${extra:-}" || "$p1" != "$testa" || "$p2" != "$base" ]]; then
    log "#$pr superata o cambiata: testa ${sha:0:7}, genitori ${p1:0:7} ${p2:0:7}; main ${testa:0:7}, upstream ${base:0:7}"
    notifica "⚠️ bluman: il riallineamento col titolare non corrisponde più a main e upstream di adesso: non lo unisco. Si riapre alla pubblicazione dopo.
$url"
    exit 0
  fi
  atteso="$(git merge-tree --write-tree "$testa" "$base")" || { log "il merge di prova ha conflitti: non unisco"; exit 1; }
  [[ "$(git rev-parse "$sha^{tree}")" == "$atteso" ]] || {
    log "il merge commit cambia dei file rispetto al merge pulito: non unisco"
    notifica "🔴 bluman: il riallineamento col titolare contiene modifiche in più dentro il merge: non lo unisco. Serve una sessione.
$url"
    exit 1
  }
  for c in check test; do
    [[ "$(gh api "repos/$FORK/commits/$sha/check-runs?check_name=$c" --jq '[.check_runs[]] | sort_by(.started_at // "") | last | .conclusion // "pending"')" == success ]] \
      || { log "CI $c non verde su ${sha:0:7}"; exit 0; }
  done
  # File che portano regole o girano coi secret del fork (workflow, script, regole di
  # Claude): se il titolare li ha cambiati, il merge non entra da solo. Senza revisore
  # entrerebbero nel main del fork e girerebbero coi nostri secret (revisore della #34).
  local regole
  regole="$(git diff --name-only "$testa" "$sha" -- .github .claude CLAUDE.md scripts | head -n 10 | tr '\n' ' ')"
  if [[ -n "$regole" ]]; then
    log "il titolare ha cambiato file che portano regole: $regole"
    notifica "⚠️ bluman: il riallineamento col titolare cambia workflow, script o regole ($regole). Non lo unisco da solo: serve una sessione che li guardi.
$url"
    exit 0
  fi

  # Col token del workflow: un evento suo non fa partire altri workflow (il revisore
  # girerebbe a vuoto su una PR che si unisce subito dopo).
  GH_TOKEN="${TOKEN_WORKFLOW:?}" gh pr ready "$pr" -R "$FORK" >/dev/null
  if ! gh api -X PUT "repos/$FORK/pulls/$pr/merge" -f merge_method=merge -f sha="$sha" >/dev/null; then
    notifica "🔴 bluman: il merge del riallineamento col titolare non è riuscito, la pubblicazione resta ferma. Serve una sessione.
$url"
    exit 1
  fi
  gh api -X DELETE "repos/$FORK/git/refs/heads/$ramo" >/dev/null 2>&1 || true
  log "#$pr unita con merge commit: main discende da upstream/main (${base:0:7}); rilancio la pubblicazione"
  gh workflow run deploy.yml -R "$FORK" --ref main
}

case "${1:-}" in
  --apri) apri ;;
  --unisci) unisci "${2:?ramo}" "${3:?esito della CI}" ;;
  *) echo "uso: riallinea.sh --apri | --unisci <ramo> <esito>" >&2; exit 64 ;;
esac
