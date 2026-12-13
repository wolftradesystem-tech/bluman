#!/usr/bin/env bash
# setup-github.sh <owner/repo> <ramo-di-produzione> [mondo]
# Prepara il repo su GitHub per il pilota automatico (METODO.md §7). Idempotente.
# Si lancia dal PC con `gh` autenticato come proprietario del repo.
#   - mondo (13/12): topic `mondo-<id>` (uno solo); dice quale token del correttore
#     usa il repo. Senza argomento si legge il topic che c'è.
#   - etichette di esito: review-ok, review-da-correggere, serve-fabio, ok-fabio
#   - ramo predefinito = ramo di produzione (serve a review.yml)
#   - cancellazione automatica dei rami dopo il merge, merge squash ammesso
#   - avvisi e aggiornamenti di sicurezza di Dependabot accesi (12/12): le PR di
#     sicurezza arrivano subito, fuori dal giro del sabato di .github/dependabot.yml
#   - secret (13/12, mattia: «non ci sia tutto questo casino di token»): controlla
#     quelli che servono e per quelli che mancano stampa i comandi, con il token che
#     c'è già (TOKEN.md dello Standard): mai un token nuovo per un repo nuovo.
#     I secret non li scrive: il valore lo ha solo Fabio.
set -Eeuo pipefail
REPO="$1"; PROD="$2"; MONDO="${3:-}"
[[ -z "$MONDO" || "$MONDO" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "mondo non valido: $MONDO (minuscole, cifre e -)"; exit 2; }

label() {
  gh api -X POST "repos/$REPO/labels" -f name="$1" -f color="$2" -f description="$3" >/dev/null 2>&1 \
    || gh api -X PATCH "repos/$REPO/labels/$1" -f color="$2" -f description="$3" >/dev/null
  echo "etichetta $1"
}
label review-ok            2e6b12 "Revisione automatica: nessun problema"
label review-da-correggere a32d2d "Revisione automatica: l'autore deve correggere"
label serve-fabio          ba7517 "Serve una decisione di Fabio"
label ok-fabio             185fa5 "Via libera di Fabio: merge e deploy"

gh api -X PATCH "repos/$REPO" \
  -f default_branch="$PROD" \
  -F delete_branch_on_merge=true \
  -F allow_squash_merge=true >/dev/null
echo "ramo predefinito: $PROD · rami cancellati dopo il merge"

# Servono i permessi di amministrazione del repo (gh del proprietario). Se GitHub
# rifiuta (piano, permessi) lo si dice e si va avanti: il resto non dipende da qui.
if gh api -X PUT "repos/$REPO/vulnerability-alerts" >/dev/null 2>&1 \
   && gh api -X PUT "repos/$REPO/automated-security-fixes" >/dev/null 2>&1; then
  echo "Dependabot: avvisi e aggiornamenti di sicurezza accesi"
else
  echo "Dependabot: avvisi o aggiornamenti di sicurezza NON accesi (permessi?): Settings → Code security"
fi

# Mondo: un topic mondo-<id> solo (gli altri topic restano).
topics="$(gh api "repos/$REPO/topics" --jq '.names[]' 2>/dev/null || true)"
if [[ -n "$MONDO" ]]; then
  nomi=(-f "names[]=mondo-$MONDO")
  while IFS= read -r t; do [[ -n "$t" && "$t" != mondo-* ]] && nomi+=(-f "names[]=$t"); done <<<"$topics"
  if gh api -X PUT "repos/$REPO/topics" "${nomi[@]}" >/dev/null 2>&1; then echo "mondo: $MONDO (topic mondo-$MONDO)"
  else echo "mondo: topic mondo-$MONDO NON messo (permessi?): Settings → About → Topics"; fi
else
  MONDO="$(sed -n 's/^mondo-//p' <<<"$topics" | head -n 1)"
  [[ -n "$MONDO" ]] && echo "mondo: $MONDO (dal topic)" \
    || echo "mondo: nessun topic mondo-<id>: rilancia con il mondo come terzo argomento (progetti.md della mappa)"
fi
token="correttore-${MONDO:-<mondo>} (o correttore-comune, se il mondo non ha un token suo)"

# Secret: quali ci sono. Se gh non li legge, si dice e basta: «non lo so» non è «mancano».
if ! segreti="$(gh secret list -R "$REPO" 2>/dev/null | awk '{print $1}')"; then
  echo "secret: non letti (gh senza permessi sul repo?): controllali con gh secret list -R $REPO"
  exit 0
fi
ce() { grep -qx "$1" <<<"$segreti"; }
mancano=0
manca() { mancano=1; echo "MANCA il secret $1: $2"; shift 2; for riga in "$@"; do echo "    $riga"; done; }
ce CLAUDE_CODE_OAUTH_TOKEN && echo "secret CLAUDE_CODE_OAUTH_TOKEN: presente" \
  || manca CLAUDE_CODE_OAUTH_TOKEN "revisore e correttore (lo stesso valore degli altri repo, TOKEN.md)" \
       "gh secret set CLAUDE_CODE_OAUTH_TOKEN -R $REPO" \
       "(valore nel gestore di password; se non c'è: claude setup-token, e lo rimetti in tutti i repo)"
ce RUNNER_PROBE_TOKEN && echo "secret RUNNER_PROBE_TOKEN: presente" \
  || manca RUNNER_PROBE_TOKEN "push del correttore e dell'allineamento: il token del mondo, $token; NON un token nuovo" \
       "1. github.com/settings/personal-access-tokens → quel token → Edit → Repository access → aggiungi $REPO → Update" \
       "2. gh secret set RUNNER_PROBE_TOKEN -R $REPO   (valore nel gestore di password; se non c'è: Regenerate e rimettilo nei repo del mondo, TOKEN.md)"
ce RUNNER_STATO_TOKEN && echo "secret RUNNER_STATO_TOKEN: presente" \
  || manca RUNNER_STATO_TOKEN "quale PC fa i job e lettura dello Standard: il token di lettura di tutti i repo (TOKEN.md), lo stesso degli altri" \
       "gh secret set RUNNER_STATO_TOKEN -R $REPO   (valore nel gestore di password)"
for sec in CI_TELEGRAM_TOKEN CI_TELEGRAM_CHAT; do
  ce "$sec" && echo "secret $sec: presente" \
    || echo "manca $sec (avvisi Telegram, facoltativo): gh secret set $sec -R $REPO"
done
(( mancano )) && echo "Senza i secret che MANCANO le PR di questo repo si fermano: elenco dei token in TOKEN.md dello Standard."
exit 0
