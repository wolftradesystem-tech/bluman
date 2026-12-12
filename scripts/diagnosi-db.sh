#!/usr/bin/env bash
# diagnosi-db.sh [--apply]  — l'utente del database che può SOLO leggere, per diagnose (modo query).
# Script COMUNE, identico in ogni progetto. Lo lancia deploy.sh alla fine di ogni
# deploy riuscito, con --apply; a mano: senza --apply mostra cosa farebbe.
#
# Crea (o rimette a posto) il ruolo diagnosi_<DB_NAME> nel container del database
# del progetto: LOGIN senza password (si entra solo con `docker exec` sul server),
# niente superuser, niente creazione di ruoli o database, transazioni in sola lettura
# di serie, 15 secondi per comando, 3 connessioni al massimo. SELECT colonna per
# colonna su tabelle e viste degli schemi non di sistema, TRANNE:
#   - le colonne segrete (password, hash, token, secret, salt, chiavi, cookie, otp,
#     credenziali, CID, seed phrase, PIN, PUK, CVV, fingerprint, jwt, ogni …Key/…_key, colonne cifrate *Enc): mai, in nessun progetto, più
#     quelle di DIAGNOSI_COLONNE_ESCLUSE di progetto.env (nomi esatti);
#   - le colonne con dati personali di contatto (email, telefono, IP, indirizzo, IBAN,
#     codice fiscale, partita IVA, nascita, documento), a meno che progetto.env dica
#     DIAGNOSI_DATI_PERSONALI=si;
#   - le tabelle di DIAGNOSI_TABELLE_ESCLUSE di progetto.env (nomi esatti separati da
#     spazi, in qualunque schema): nessuna colonna, per le tabelle che il progetto
#     tiene fuori del tutto (credenziali, proxy, utenti).
# Le colonne escluse non si leggono in nessun modo (né con un alias, né con
# row_to_json, né con SELECT *): il permesso non c'è. A ogni deploy toglie tutto e
# ridà i permessi, così prende le tabelle nuove e lascia fuori le colonne nuove
# con nomi da segreto. Non tocca dati né tabelle, né altri database.
# mattia, 12/12: query libere in sola lettura dai thread, senza una PR per ogni domanda.
set -Eeuo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
[[ -f "$REPO_DIR/scripts/progetto.env" ]] && source "$REPO_DIR/scripts/progetto.env"
# shellcheck disable=SC1091
source "$REPO_DIR/scripts/deploy.env"
APPLY="${1:-}"
[[ -n "${DB_CONTAINER:-}" ]] || { echo "nessun database in un container (DB_CONTAINER vuoto): niente da fare"; exit 0; }
RUOLO="diagnosi_$(printf '%s' "$DB_NAME" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9_' '_')"
[[ "$RUOLO" =~ ^diagnosi_[a-z0-9_]{1,50}$ ]] || { echo "nome del database non adatto: $DB_NAME"; exit 1; }
[[ "${DIAGNOSI_DATI_PERSONALI:-no}" == si ]] && PERSONALI=true || PERSONALI=false
# Tabelle escluse del tutto: solo nomi semplici, diventano un elenco SQL fra apici.
ESCLUSE="''"
set -f; read -r -a _escluse <<<"${DIAGNOSI_TABELLE_ESCLUSE:-}"; set +f
for t in "${_escluse[@]}"; do
  [[ "$t" =~ ^[A-Za-z_][A-Za-z0-9_]{0,62}$ ]] || { echo "nome di tabella non valido in DIAGNOSI_TABELLE_ESCLUSE: $t"; exit 1; }
  ESCLUSE+=", '$t'"
done
# Colonne segrete proprie del progetto (es. seedPhrase già presa, «codiceSblocco»): nomi esatti.
COLONNE="''"
set -f; read -r -a _colonne <<<"${DIAGNOSI_COLONNE_ESCLUSE:-}"; set +f
for c in "${_colonne[@]}"; do
  [[ "$c" =~ ^[A-Za-z_][A-Za-z0-9_]{0,62}$ ]] || { echo "nome di colonna non valido in DIAGNOSI_COLONNE_ESCLUSE: $c"; exit 1; }
  COLONNE+=", '$c'"
done

# Nomi di colonna: ~* senza maiuscole, ~ per i nomi in camelCase (clientIp, userCid).
SEGRETI_I='passw|secret|token|hash|salt|apikey|api_key|chiave|cookie|otp|credential|private_?key|seed|mnemonic|cvv|fingerprint|jwt|(^|_)key($|_)|(^|_)cid$|(^|_)(pin|puk)($|_)|_enc$'
SEGRETI_C='Cid$|(Pin|Puk|Key)($|[A-Z])|Enc$'
PERSONALI_I='mail|phone|telefono|cellulare|indirizzo|address|iban|codice_?fiscale|fiscal|tax_?code|partita_?iva|vat_?(number|id)|nascita|birth|documento|passport|(^|_)ip($|_)|ip_?addr'
PERSONALI_C='Ip$|Ip[A-Z]'

SQL="$(cat <<SQL
DO \$\$
DECLARE s text; t record; cols text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$RUOLO') THEN
    CREATE ROLE $RUOLO LOGIN;
  END IF;
  ALTER ROLE $RUOLO NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 3;
  ALTER ROLE $RUOLO SET default_transaction_read_only = on;
  ALTER ROLE $RUOLO SET statement_timeout = '15s';
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO $RUOLO', current_database());
  FOR s IN SELECT nspname FROM pg_namespace
           WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO $RUOLO', s);
    -- Si riparte da zero: il REVOKE sulla tabella toglie anche i permessi per colonna.
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM $RUOLO', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON TABLES FROM $RUOLO', s);
    FOR t IN SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = s AND c.relkind IN ('r', 'v', 'm', 'p', 'f')
               AND c.relname NOT IN ($ESCLUSE)
    LOOP
      SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO cols
        FROM pg_attribute a
       WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
         AND a.attname !~* '$SEGRETI_I' AND a.attname !~ '$SEGRETI_C' AND a.attname NOT IN ($COLONNE)
         AND ($PERSONALI OR (a.attname !~* '$PERSONALI_I' AND a.attname !~ '$PERSONALI_C'));
      IF cols IS NOT NULL THEN
        EXECUTE format('GRANT SELECT (%s) ON %I.%I TO $RUOLO', cols, s, t.relname);
      END IF;
    END LOOP;
  END LOOP;
END
\$\$;
SQL
)"

if [[ "$APPLY" != --apply ]]; then
  echo "A VUOTO: nel container $DB_CONTAINER, database $DB_NAME, come $DB_USER, eseguirei:"
  printf '%s\n' "$SQL"
  echo "Rilancia con --apply."
  exit 0
fi
printf '%s\n' "$SQL" | docker exec -i "$DB_CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME"
echo "utente di sola lettura $RUOLO pronto"
