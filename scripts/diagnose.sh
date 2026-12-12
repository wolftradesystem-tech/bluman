#!/usr/bin/env bash
# diagnose.sh [righe] [modo] [ore] [cerca] [query]  — fotografia della produzione del progetto su QUESTO server.
# Script COMUNE, identico in ogni progetto.
# Solo lettura. Lo lancia .github/workflows/diagnose.yml sul runner del server.
# Usa lo script del repo come sta sul server, cioè dell'ultimo deploy: un
# diagnose.sh cambiato in una PR vale solo dopo il suo deploy.
#
# Modi (12/12, mattia: i thread leggono la produzione da soli, senza una PR per ogni domanda):
#   riepilogo (predefinito) → commit e ultimi deploy, pm2, health, disco e memoria, ultime <righe> di log;
#   errori → le righe di errore delle ultime <ore>, raggruppate per forma (numeri e
#            orari tolti) con quante volte, prima e ultima; poi le ultime <righe> così come sono;
#   cerca  → le ultime <righe> delle ultime <ore> che contengono <cerca>: testo fisso,
#            non un'espressione (lettere, cifre, spazio e . _ : / @ # = -, da 3 a 60);
#   query  → una SELECT (o WITH) sul database del progetto, al massimo <righe> righe
#            (tetto 500), con l'utente diagnosi_<DB_NAME> che può solo leggere
#            (scripts/diagnosi-db.sh, lo crea il deploy), dentro una transazione READ
#            ONLY, 15 secondi al massimo. Niente «;» né «\»: un comando solo, niente
#            comandi di psql. Le colonne segrete (e quelle di contatto, se progetto.env
#            non dice DIAGNOSI_DATI_PERSONALI=si) l'utente non le può leggere: niente
#            SELECT *, si nominano le colonne. Una riga per campo (colonna=valore); i
#            campi con nomi da segreto escono comunque come ***;
#   container → stato, risorse e log delle ultime <ore> dei container del progetto:
#            DB_CONTAINER e DIAGNOSI_CONTAINER di progetto.env, per nome esatto;
#   file   → le ultime <righe> dei file elencati in DIAGNOSI_FILE di progetto.env
#            (mai .env, chiavi, config.json): la lista è nel repo, non nell'input.
# mattia, 12/12: «voglio poter leggere tutti i dati possibili di produzione quando serve».
# I log sono quelli di pm2 del processo (nome esatto, da `pm2 describe`) più quelli
# ruotati (pm2-logrotate) cambiati nelle ultime <ore>; di ogni file al massimo gli
# ultimi 20 MB. Le righe con l'orario in testa più vecchie di <ore> si scartano;
# quelle senza orario restano. Ogni riga passa dal filtro dei segreti.
set -uo pipefail
export LC_ALL=C
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
[[ -f "$REPO_DIR/scripts/progetto.env" ]] && source "$REPO_DIR/scripts/progetto.env"
# shellcheck disable=SC1091
source "$REPO_DIR/scripts/deploy.env"
RIGHE="${1:-200}"; MODO="${2:-riepilogo}"; ORE="${3:-24}"; CERCA="${4:-}"; QUERY="${5:-}"
[[ "$RIGHE" =~ ^[0-9]+$ ]] || RIGHE=200
(( RIGHE > 2000 )) && RIGHE=2000
[[ "$ORE" =~ ^[0-9]+$ ]] && (( ORE >= 1 )) || ORE=24
(( ORE > 168 )) && ORE=168
MAX_BYTE=20000000

# Toglie dal testo ciò che somiglia a un segreto: chiave=valore, Bearer, URL con
# utente:password, token di Telegram, chiavi di 32+ caratteri esadecimali.
pulisci() {
  sed -E \
    -e 's/((Bearer|Basic)[[:space:]]+)[A-Za-z0-9._~+\/=-]+/\1***/Ig' \
    -e 's/((password|passwd|secret|token|apikey|api_key|adminkey|authorization|cookie|key)["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"']?)[^"'"'"'[:space:],}]+/\1***/Ig' \
    -e 's#(://)[^/@[:space:]]+:[^/@[:space:]]+@#\1***:***@#g' \
    -e 's/[0-9]{8,10}:[A-Za-z0-9_-]{30,}/***telegram***/g' \
    -e 's/\b[0-9a-fA-F]{32,}\b/***/g' \
    -e 's/\$argon2[a-z]*\$[^[:space:]"'"'"'}]+/***argon2***/g' \
    -e 's#\$2[aby]?\$[0-9]{2}\$[./A-Za-z0-9]{53}#***bcrypt***#g'
}
titolo() { printf '\n===== %s =====\n' "$*"; }
# Le graffe doppie dei formati di docker, scritte a metà: un file comune non deve
# contenere la sequenza dei segnaposto (aggiorna-metodo.sh la rifiuta).
A='{''{'; Z='}''}'

# I file di log del processo: <error|out> → percorsi, i ruotati prima, il corrente per ultimo.
file_log() {
  local tipo="$1" p dir base
  pm2 describe "$PM2_NAME" 2>/dev/null \
    | sed -nE "s#.*${tipo} log path[^/]*(/[^ │|]+).*#\1#p" | sort -u \
    | while IFS= read -r p; do
        dir="$(dirname "$p")"; base="$(basename "${p%.log}")"
        find "$dir" -maxdepth 1 -type f -name "${base}__*" -mmin "-$(( ORE * 60 ))" -printf '%T@ %p\n' 2>/dev/null \
          | sort -n | cut -d' ' -f2-
        [[ -f "$p" ]] && printf '%s\n' "$p"
      done
}
# Le righe dei log <error|out>, già pulite, senza colori e solo nella finestra di <ore>.
DA="$(date -d "-${ORE} hours" '+%Y-%m-%dT%H:%M:%S')"
leggi() {
  local f
  while IFS= read -r f; do
    case "$f" in
      *.gz) zcat -f -- "$f" 2>/dev/null | tail -c "$MAX_BYTE" ;;
      *) tail -c "$MAX_BYTE" -- "$f" 2>/dev/null ;;
    esac
  done < <(file_log "$1") \
    | sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g' | pulisci \
    | awk -v da="$DA" '
        match($0, /^\[?[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]/) {
          t = substr($0, RSTART, RLENGTH); sub(/^\[/, "", t); sub(/ /, "T", t)
          if (t < da) next
        }
        { print }'
}
ERRORE_RE='error|errore|exception|fatal|uncaught|unhandled|econnrefused|etimedout|panic'

titolo "Server $(hostname) · $(date -Is) · modo $MODO"

case "$MODO" in
  errori)
    titolo "Errori di $PM2_NAME nelle ultime $ORE ore, per forma (orario del server, da $DA)"
    errori="$(mktemp)"; trap 'rm -f "$errori"' EXIT
    { leggi error; leggi out | grep -iE "$ERRORE_RE"; } > "$errori"
    if [[ ! -s "$errori" ]]; then
      echo "nessuna riga di errore nella finestra (o log non trovati: vedi «File letti»)"
    else
      awk '
        {
          t = "-"
          if (match($0, /^\[?[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]/)) {
            t = substr($0, RSTART, RLENGTH); sub(/^\[/, "", t); sub(/ /, "T", t)
          }
          f = $0
          sub(/^\[?[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9:.,]+(Z|[+-][0-9:]+)?\]?:?[ ]*/, "", f)
          gsub(/0x[0-9a-fA-F]+/, "<hex>", f); gsub(/[0-9]+/, "#", f); gsub(/[ \t]+/, " ", f)
          f = substr(f, 1, 240)
          if (!(f in n)) prima[f] = t
          n[f]++; ultima[f] = t
        }
        END { for (f in n) printf "%d\t%s\t%s\t%s\n", n[f], prima[f], ultima[f], f }' "$errori" \
        | sort -t "$(printf '\t')" -k1,1nr | head -n 40 \
        | awk -F '\t' '{ printf "%5d volte · prima %s · ultima %s\n      %s\n", $1, $2, $3, $4 }'
      titolo "Ultime $RIGHE righe di errore, così come sono"
      tail -n "$RIGHE" "$errori"
    fi
    ;;
  cerca)
    CERCA_RE='^[A-Za-z0-9 ._:/@#=-]{3,60}$'
    if ! [[ "$CERCA" =~ $CERCA_RE ]]; then
      echo "cerca non valido: da 3 a 60 tra lettere, cifre, spazio e . _ : / @ # = -"
      exit 1
    fi
    for tipo in error out; do
      titolo "«$CERCA» nel log $tipo di $PM2_NAME, ultime $ORE ore (al massimo $RIGHE righe)"
      trovate="$(leggi "$tipo" | grep -iF -- "$CERCA")"
      if [[ -z "$trovate" ]]; then echo "nessuna riga"; else
        echo "righe trovate: $(printf '%s\n' "$trovate" | wc -l)"
        printf '%s\n' "$trovate" | tail -n "$RIGHE"
      fi
    done
    ;;
  query)
    [[ -n "${DB_CONTAINER:-}" ]] || { echo "n/d: questo progetto non ha un database in un container (DB_CONTAINER vuoto)"; exit 1; }
    RUOLO="diagnosi_$(printf '%s' "$DB_NAME" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9_' '_')"
    q="$(printf '%s' "$QUERY" | tr '\r\n\t' '   ' | sed -E 's/^[[:space:]]+//; s/[[:space:];]+$//')"
    LIMITE="$RIGHE"; (( LIMITE > 500 )) && LIMITE=500
    if (( ${#q} < 8 || ${#q} > 4000 )); then echo "query vuota o troppo lunga (al massimo 4000 caratteri)"; exit 1; fi
    if [[ "$q" == *";"* || "$q" == *"\\"* ]]; then echo "query rifiutata: niente «;» né «\\» (un comando solo, niente comandi di psql)"; exit 1; fi
    if ! printf '%s' "$q" | grep -qiE '^(select|with)[[:space:](]'; then echo "query rifiutata: deve cominciare con SELECT o WITH"; exit 1; fi
    titolo "Query sul database $DB_NAME come $RUOLO (sola lettura, al massimo $LIMITE righe)"
    printf '%s\n' "$q"
    titolo "Risultato (una riga per campo, i record separati da una riga vuota)"
    docker exec "$DB_CONTAINER" psql -X -q -A -x -F '=' -v ON_ERROR_STOP=1 -U "$RUOLO" -d "$DB_NAME" \
        -c "BEGIN READ ONLY" -c "SET LOCAL statement_timeout = '15s'" \
        -c "SELECT * FROM ( $q
) AS diagnosi LIMIT $LIMITE" -c "ROLLBACK" 2>&1 \
      | sed -E 's/^([^=]*(passw|secret|token|hash|salt|apikey|api_key|chiave|cookie|otp|cid|seed|mnemonic|(^|_)pin|(^|_)puk|cvv|fingerprint|enc$)[^=]*)=.*/\1=***/I' \
      | cut -c1-1000 | pulisci
    esito="${PIPESTATUS[0]}"
    (( esito == 0 )) || { echo "(psql è uscito con $esito. «permission denied»: la query tocca una colonna esclusa (segreta o di contatto), una tabella di DIAGNOSI_TABELLE_ESCLUSE o usa SELECT *, quindi nomina le colonne; «role … does not exist»: manca un deploy con scripts/diagnosi-db.sh)"; exit 1; }
    ;;
  container)
    nomi="${DB_CONTAINER:-} ${DIAGNOSI_CONTAINER:-}"
    [[ -n "${nomi// /}" ]] || { echo "n/d: nessun container del progetto (DB_CONTAINER e DIAGNOSI_CONTAINER vuoti)"; exit 0; }
    set -f; read -r -a nomi_c <<<"$nomi"; set +f
    for c in "${nomi_c[@]}"; do
      [[ "$c" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || { echo "nome di container non valido: $c"; continue; }
      titolo "Container $c"
      docker inspect -f "stato ${A}.State.Status${Z} · avviato ${A}.State.StartedAt${Z} · riavvii ${A}.RestartCount${Z} · health ${A}if .State.Health${Z}${A}.State.Health.Status${Z}${A}else${Z}-${A}end${Z} · immagine ${A}.Config.Image${Z}" "$c" 2>&1 | pulisci
      docker stats --no-stream --format "cpu ${A}.CPUPerc${Z} · memoria ${A}.MemUsage${Z} (${A}.MemPerc${Z})" "$c" 2>&1
      titolo "Log di $c, ultime $ORE ore (al massimo $RIGHE righe)"
      docker logs --since "${ORE}h" --tail "$RIGHE" "$c" 2>&1 | pulisci
    done
    ;;
  file)
    [[ -n "${DIAGNOSI_FILE:-}" ]] || { echo "n/d: nessun file in DIAGNOSI_FILE di progetto.env"; exit 0; }
    cd "$REPO_DIR" || exit 1
    set -f; read -r -a schemi <<<"$DIAGNOSI_FILE"; set +f
    shopt -s nullglob
    for schema in "${schemi[@]}"; do
      trovati=($schema)
      (( ${#trovati[@]} )) || { titolo "$schema"; echo "nessun file"; continue; }
      (( ${#trovati[@]} > 10 )) && trovati=("${trovati[@]:${#trovati[@]}-10}")
      for f in "${trovati[@]}"; do
        case "$(basename "$f")" in
          .env*|*.env|*.pem|*.key|id_*|config.json|*credential*|*secret*) titolo "$f"; echo "escluso: può contenere segreti"; continue ;;
        esac
        [[ -f "$f" ]] || continue
        titolo "$f · $(stat -c '%s byte, cambiato %y' -- "$f" 2>/dev/null) · ultime $RIGHE righe"
        tail -n "$RIGHE" -- "$f" | cut -c1-2000 | pulisci
      done
    done
    ;;
  *)
    [[ "$MODO" == riepilogo ]] || echo "modo sconosciuto «$MODO»: faccio il riepilogo"
    titolo "Codice in produzione"
    git -C "$REPO_DIR" log --oneline -1
    echo "ultimi deploy: $(git -C "$REPO_DIR" tag -l 'deploy/*' | sort | tail -n 3 | tr '\n' ' ')"

    titolo "Processo pm2 $PM2_NAME"
    pm2 describe "$PM2_NAME" 2>&1 | grep -E 'status|uptime|restarts|memory|cpu|unstable|exec mode|created at' | pulisci

    titolo "Health http://127.0.0.1:$PORT$HEALTH_PATH"
    curl -sS --max-time 10 "http://127.0.0.1:$PORT$HEALTH_PATH" 2>&1 | head -c 2000 | pulisci; echo

    titolo "Disco e memoria"
    df -h / | tail -n 1
    free -h | head -n 2

    set -f; read -r -a nomi_c <<<"${DB_CONTAINER:-} ${DIAGNOSI_CONTAINER:-}"; set +f
    for c in "${nomi_c[@]}"; do
      [[ "$c" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || continue
      echo "container $c: $(docker inspect -f "${A}.State.Status${Z}, riavvii ${A}.RestartCount${Z}" "$c" 2>&1 | head -n 1)"
    done

    titolo "Ultime $RIGHE righe di log di $PM2_NAME"
    pm2 logs "$PM2_NAME" --lines "$RIGHE" --nostream --raw 2>&1 | pulisci
    ;;
esac

if [[ "$MODO" == errori || "$MODO" == cerca ]]; then
  titolo "File letti (ultime $ORE ore)"
  { file_log error; file_log out; } | while IFS= read -r f; do
    printf '%s  %s byte\n' "$f" "$(stat -c %s -- "$f" 2>/dev/null || echo n/d)"
  done
fi

titolo "Fine"
exit 0
