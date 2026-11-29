// Avvia e ferma, senza Docker, i due servizi che servono agli E2E — vedi e2e/README.md.
//
//   node scripts/e2e/servizi-locali.mjs avvia   → Postgres usa-e-getta + casella di posta di prova
//   node scripts/e2e/servizi-locali.mjs ferma   → li ferma e butta via il database
//
// Serve dove Docker non c'è o non deve esserci: il runner «ci» esegue il codice delle PR di un
// repo pubblico, e dargli Docker vorrebbe dire dargli la macchina. Qui tutto gira con l'utente che
// lancia, senza privilegi: Postgres è quello installato sulla macchina (servono solo i suoi
// programmi, `initdb` e `pg_ctl`), con una cartella dati nuova a ogni avvio (nella cartella
// temporanea, o in E2E_SERVIZI_DIR); la posta è `posta-di-prova.mjs`.
//
// Tocca solo ciò che ha creato: il Postgres di QUELLA cartella dati (`pg_ctl -D`) e il processo
// scritto nel SUO file pid. Ascolta solo su localhost. La porta del database è la stessa di
// `prepara.mjs` (5433, o E2E_DB_PORT).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORTA_DB = /^\d{2,5}$/.test(process.env.E2E_DB_PORT || '') ? process.env.E2E_DB_PORT : '5433';
// In CI la cartella è una sola per tutti i runner del PC (E2E_SERVIZI_DIR): così chi parte ferma
// anche i servizi lasciati accesi da una corsa interrotta su un altro runner.
const BASE = process.env.E2E_SERVIZI_DIR || path.join(os.tmpdir(), 'bluman-e2e-servizi');
const DATI_PG = path.join(BASE, 'pg');
const PID_POSTA = path.join(BASE, 'posta.pid');
const QUI = path.dirname(fileURLToPath(import.meta.url));

const dormi = (ms) => new Promise((risolvi) => setTimeout(risolvi, ms));

function fallisci(messaggio) {
  console.error(`❌ ${messaggio}`);
  process.exit(1);
}

/** Dove stanno `initdb` e `pg_ctl`: nel PATH, o nelle cartelle in cui li mettono Debian e Ubuntu. */
function cartellaPostgres({ obbligatorio = true } = {}) {
  if (spawnSync('pg_ctl', ['--version'], { stdio: 'ignore' }).status === 0) return '';
  const radice = '/usr/lib/postgresql';
  const versioni = existsSync(radice) ? readdirSync(radice).sort((a, b) => Number(b) - Number(a)) : [];
  for (const versione of versioni) {
    const bin = path.join(radice, versione, 'bin');
    if (existsSync(path.join(bin, 'pg_ctl'))) return bin;
  }
  if (!obbligatorio) return null;
  return fallisci(
    'Postgres non è installato su questa macchina (cerco `pg_ctl` nel PATH e in /usr/lib/postgresql). ' +
      'Su Debian/Ubuntu: sudo apt-get install -y postgresql',
  );
}

function esegui(comando, argomenti, cosa) {
  const esito = spawnSync(comando, argomenti, { encoding: 'utf8' });
  if (esito.status !== 0) fallisci(`${cosa} non riuscito.\n${esito.stderr || esito.stdout || esito.error?.message || ''}`);
}

function portaInAscolto(porta) {
  return new Promise((risolvi) => {
    const presa = net.connect({ host: '127.0.0.1', port: Number(porta) });
    presa.once('connect', () => { presa.destroy(); risolvi(true); });
    presa.once('error', () => risolvi(false));
  });
}

async function attendiPorta(porta, cosa) {
  for (let tentativo = 0; tentativo < 60; tentativo++) {
    if (await portaInAscolto(porta)) return;
    await dormi(500);
  }
  fallisci(`${cosa} non risponde sulla porta ${porta} dopo 30 secondi.`);
}

function ferma({ silenzioso = false } = {}) {
  if (existsSync(path.join(DATI_PG, 'PG_VERSION'))) {
    // Senza Postgres installato non c'è niente da fermare: si butta via solo la cartella.
    const bin = cartellaPostgres({ obbligatorio: false });
    if (bin !== null) spawnSync(path.join(bin, 'pg_ctl'), ['-D', DATI_PG, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' });
  }
  if (existsSync(PID_POSTA)) {
    const pid = Number(readFileSync(PID_POSTA, 'utf8').trim());
    // Solo il processo che questo script ha avviato, e solo se è ancora la posta di prova.
    const comando = pid > 0 && existsSync(`/proc/${pid}/cmdline`) ? readFileSync(`/proc/${pid}/cmdline`, 'utf8') : '';
    if (comando.includes('posta-di-prova.mjs')) {
      try { process.kill(pid); } catch { /* già chiuso */ }
    }
  }
  rmSync(BASE, { recursive: true, force: true });
  if (!silenzioso) console.log('✓ Servizi E2E fermati, database di prova buttato via');
}

async function avvia() {
  // Una corsa interrotta può aver lasciato i servizi accesi: si riparte sempre da zero.
  ferma({ silenzioso: true });
  for (const [porta, cosa] of [[PORTA_DB, 'il database'], ['1025', 'la posta (SMTP)'], ['8025', 'la posta (API)']]) {
    // Un servizio appena fermato può metterci un attimo a lasciare la porta.
    let occupata = await portaInAscolto(porta);
    for (let tentativo = 0; occupata && tentativo < 10; tentativo++) {
      await dormi(300);
      occupata = await portaInAscolto(porta);
    }
    if (occupata) {
      fallisci(`La porta ${porta} di localhost è già occupata da un altro programma: ${cosa} di prova non può partire. ` +
        (porta === PORTA_DB ? 'Si sposta con E2E_DB_PORT.' : 'Va liberata (è Mailpit di un\'altra corsa?).'));
    }
  }
  const bin = cartellaPostgres();
  mkdirSync(BASE, { recursive: true });

  // `trust` solo su localhost e sul socket dentro la cartella: è un database di prova che vive
  // quanto la corsa. La password dell'URL degli E2E viene accettata qualunque sia.
  esegui(path.join(bin, 'initdb'), ['-D', DATI_PG, '-U', 'bluman', '--auth=trust', '--encoding=UTF8', '--locale=C'], 'La creazione del database di prova (initdb)');
  esegui(path.join(bin, 'pg_ctl'), [
    '-D', DATI_PG, '-l', path.join(BASE, 'postgres.log'), '-w',
    '-o', `-p ${PORTA_DB} -c listen_addresses=localhost -c unix_socket_directories=${BASE} -c fsync=off`,
    'start',
  ], `L'avvio di Postgres (log: ${path.join(BASE, 'postgres.log')})`);
  esegui(path.join(bin, 'createdb'), ['-h', 'localhost', '-p', PORTA_DB, '-U', 'bluman', 'bluman_e2e'], 'La creazione di bluman_e2e');
  console.log(`✓ Postgres di prova su localhost:${PORTA_DB} (dati in ${DATI_PG})`);

  const log = openSync(path.join(BASE, 'posta.log'), 'a');
  const posta = spawn(process.execPath, [path.join(QUI, 'posta-di-prova.mjs')], { detached: true, stdio: ['ignore', log, log] });
  posta.unref();
  writeFileSync(PID_POSTA, String(posta.pid));
  await attendiPorta('8025', 'La posta di prova');
  console.log('✓ Posta di prova su localhost:1025 (SMTP) e :8025 (API)');
}

const comando = process.argv[2];
if (comando === 'avvia') await avvia();
else if (comando === 'ferma') ferma();
else fallisci('Uso: node scripts/e2e/servizi-locali.mjs avvia|ferma');
