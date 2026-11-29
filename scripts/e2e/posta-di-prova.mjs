// Casella di posta di prova per gli E2E senza Docker — vedi e2e/README.md, «Senza Docker».
//
// Fa, in un solo processo Node e senza dipendenze, il poco di Mailpit che gli E2E usano:
//   - un SMTP su 127.0.0.1:1025 che accetta tutto (anche l'autenticazione) e non spedisce niente;
//   - l'API su 127.0.0.1:8025: GET /api/v1/messages, GET /api/v1/message/:id, DELETE /api/v1/messages.
// Con Docker resta Mailpit: questo serve dove Docker non c'è (il runner «ci», una sessione cloud).
// Ascolta solo su localhost e tiene le email in memoria: chiuso il processo, non resta niente.
import http from 'node:http';
import net from 'node:net';

const HOST = '127.0.0.1';
const messaggi = [];

/** `=?UTF-8?B?…?=` e `=?UTF-8?Q?…?=` nelle intestazioni (l'oggetto ha emoji e accenti). */
function decodificaIntestazione(valore) {
  return valore
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?[^?]+\?([BQbq])\?([^?]*)\?=/g, (_, codifica, testo) =>
      codifica.toUpperCase() === 'B'
        ? Buffer.from(testo, 'base64').toString('utf8')
        : Buffer.from(testo.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'),
    );
}

function decodificaCorpo(testo, codifica) {
  const tipo = (codifica || '').trim().toLowerCase();
  if (tipo === 'base64') return Buffer.from(testo.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (tipo === 'quoted-printable') {
    return Buffer.from(testo.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
  }
  return Buffer.from(testo, 'latin1').toString('utf8');
}

function intestazione(testa, nome) {
  return (testa.match(new RegExp(`^${nome}:\\s*(.*)$`, 'im')) || [])[1] || '';
}

/** Le parti di testo di un messaggio, anche annidate (multipart). Gli allegati hanno un `nome`. */
function parti(grezzo) {
  const fine = grezzo.indexOf('\r\n\r\n');
  const testa = (fine < 0 ? grezzo : grezzo.slice(0, fine)).replace(/\r\n[ \t]+/g, ' ');
  const corpo = fine < 0 ? '' : grezzo.slice(fine + 4);
  const tipo = intestazione(testa, 'Content-Type');
  const confine = tipo.match(/boundary="?([^";]+)"?/i);
  if (confine) {
    return corpo.split(`--${confine[1]}`).slice(1, -1).flatMap((parte) => parti(parte.replace(/^\r\n/, '')));
  }
  return [{
    tipo: tipo.split(';')[0].trim().toLowerCase() || 'text/plain',
    testo: decodificaCorpo(corpo, intestazione(testa, 'Content-Transfer-Encoding')),
    nome: (testa.match(/filename="?([^";]+)"?/i) || [])[1],
  }];
}

function registra(grezzo) {
  const fine = grezzo.indexOf('\r\n\r\n');
  const testa = (fine < 0 ? grezzo : grezzo.slice(0, fine)).replace(/\r\n[ \t]+/g, ' ');
  const testi = parti(grezzo).filter((p) => !p.nome);
  messaggi.push({
    ID: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    Subject: decodificaIntestazione(intestazione(testa, 'Subject')),
    To: decodificaIntestazione(intestazione(testa, 'To')),
    HTML: testi.filter((p) => p.tipo === 'text/html').map((p) => p.testo).join(''),
    Text: testi.filter((p) => p.tipo === 'text/plain').map((p) => p.testo).join(''),
  });
}

const smtp = net.createServer((presa) => {
  let coda = '';
  let inDati = false;
  let passiLogin = 0;
  presa.write('220 posta-di-prova\r\n');
  presa.on('error', () => presa.destroy());
  presa.on('data', (pezzo) => {
    coda += pezzo.toString('latin1');
    for (;;) {
      if (inDati) {
        const fine = coda.indexOf('\r\n.\r\n');
        if (fine < 0) return;
        registra(coda.slice(0, fine).replace(/\r\n\.\./g, '\r\n.'));
        coda = coda.slice(fine + 5);
        inDati = false;
        presa.write('250 ricevuto\r\n');
        continue;
      }
      const aCapo = coda.indexOf('\r\n');
      if (aCapo < 0) return;
      const riga = coda.slice(0, aCapo);
      coda = coda.slice(aCapo + 2);
      const comando = riga.toUpperCase();
      if (passiLogin > 0) {
        passiLogin -= 1;
        presa.write(passiLogin > 0 ? '334 UGFzc3dvcmQ6\r\n' : '235 accesso accettato\r\n');
      } else if (comando.startsWith('EHLO') || comando.startsWith('HELO')) {
        presa.write('250-posta-di-prova\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 52428800\r\n');
      } else if (comando.startsWith('AUTH PLAIN')) {
        presa.write('235 accesso accettato\r\n');
      } else if (comando.startsWith('AUTH LOGIN')) {
        // Con il nome utente già sulla riga resta da chiedere solo la password.
        passiLogin = riga.trim().split(/\s+/).length > 2 ? 1 : 2;
        presa.write(passiLogin === 2 ? '334 VXNlcm5hbWU6\r\n' : '334 UGFzc3dvcmQ6\r\n');
      } else if (comando === 'DATA') {
        inDati = true;
        presa.write('354 scrivi, e chiudi con un punto\r\n');
      } else if (comando === 'QUIT') {
        presa.end('221 a presto\r\n');
      } else {
        presa.write('250 ok\r\n');
      }
    }
  });
});

const api = http.createServer((req, res) => {
  const rispondi = (stato, corpo) => {
    res.writeHead(stato, { 'content-type': 'application/json' });
    res.end(JSON.stringify(corpo));
  };
  const percorso = (req.url || '').split('?')[0];
  if (percorso === '/api/v1/messages') {
    if (req.method === 'DELETE') {
      messaggi.length = 0;
      return rispondi(200, { ok: true });
    }
    // Come Mailpit: dalla più recente.
    return rispondi(200, { messages: [...messaggi].reverse().map(({ ID, Subject, To }) => ({ ID, Subject, To })) });
  }
  const singolo = percorso.match(/^\/api\/v1\/message\/([^/]+)$/);
  const trovato = singolo && messaggi.find((m) => m.ID === singolo[1]);
  return trovato ? rispondi(200, trovato) : rispondi(404, { errore: 'non trovato' });
});

for (const [server, porta] of [[smtp, 1025], [api, 8025]]) {
  server.on('error', (err) => {
    console.error(`❌ posta di prova: la porta ${porta} non si apre (${err.message}).`);
    process.exit(1);
  });
  server.listen(porta, HOST);
}
console.log('✓ Posta di prova in ascolto: SMTP 127.0.0.1:1025, API http://127.0.0.1:8025');
