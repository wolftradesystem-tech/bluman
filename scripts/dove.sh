#!/usr/bin/env bash
# dove.sh — su quali runner «ci» mandare i job di un workflow (CI, revisore, correttore,
# task). Lo lancia il job `dove`, letto dal ramo di PRODUZIONE: una PR non sceglie dove
# gira. Stampa su stdout le righe per $GITHUB_OUTPUT, il perché su stderr (log del job):
#   runner=["self-hosted","ci","principale"]  dove=pc     → il PC principale
#   runner=["self-hosted","ci"]               dove=tutti  → il primo runner «ci» libero
# Regola (mattia, 11/12: «di base devi usare sempre il PC se acceso, usi il mini solo a
# PC non disponibile o congestionato»): il PC principale è la macchina i cui runner hanno
# l'etichetta `principale` (server/ci-runner.ps1 principale). Si va lì se ha almeno un
# runner online e libero per questo repo (il runner che sta facendo `dove` conta come
# libero: tocca a lui appena finisce); altrimenti, PC spento o tutti i suoi runner al
# lavoro, al primo libero su qualunque PC (di solito il mini server).
# Senza token, o se GitHub non risponde, come prima di questo script: il primo libero.
# «Non lo so» non ferma nessun job.
#
# Ambiente: REPO (owner/repo), GH_TOKEN (il secret RUNNER_STATO_TOKEN: Administration in
# sola lettura, serve a leggere i runner del repo), RUNNER_NAME (lo mette il runner).
set -uo pipefail
REPO="${REPO:-${GITHUB_REPOSITORY:-}}"
IO="${RUNNER_NAME:-}"

tutti() {
  echo 'runner=["self-hosted","ci"]'
  echo 'dove=tutti'
  echo "gira su: il primo runner «ci» libero, su qualunque PC ($1)" >&2
  exit 0
}

[[ -n "$REPO" ]] || tutti "repo non dato"
[[ -n "${GH_TOKEN:-}" ]] || tutti "senza il secret RUNNER_STATO_TOKEN non vedo quali runner sono accesi"
j="$(gh api "repos/$REPO/actions/runners?per_page=100" 2>/dev/null)" || tutti "runner non letti da GitHub"
conti="$(jq -r --arg io "$IO" '
  [.runners[]? | select(.status == "online"
                        and any(.labels[]?; .name == "ci")
                        and any(.labels[]?; .name == "principale"))]
  | "\(length) \([.[] | select((.busy | not) or .name == $io)] | length)"' <<<"$j" 2>/dev/null)" \
  || tutti "risposta di GitHub non letta"
read -r online liberi <<<"$conti"
[[ "${online:-}" =~ ^[0-9]+$ && "${liberi:-}" =~ ^[0-9]+$ ]] || tutti "risposta di GitHub non letta"
(( online > 0 )) || tutti "PC principale spento o senza l'etichetta «principale»"
(( liberi > 0 )) || tutti "PC principale occupato: $online runner su $online al lavoro"

echo 'runner=["self-hosted","ci","principale"]'
echo 'dove=pc'
echo "gira su: il PC principale ($liberi runner liberi su $online accesi)" >&2
