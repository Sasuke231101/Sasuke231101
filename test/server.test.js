'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
process.env.ADMIN_PASSWORD = 'testpw';
const { server } = require('../server');

let port;
before(async () => { await new Promise((r) => server.listen(0, r)); port = server.address().port; });
after(() => { server.close(); setTimeout(() => process.exit(0), 100); });

const sl = (ms) => new Promise((r) => setTimeout(r, ms));
async function client() {
  const ws = new WebSocket(`ws://localhost:${port}`); ws.m = [];
  ws.on('message', (d) => ws.m.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  ws.tx = (o) => ws.send(JSON.stringify(o));
  ws.last = (t) => [...ws.m].reverse().find((x) => x.type === t);
  return ws;
}
async function pair(tc = 'none') {
  const a = await client(), b = await client();
  a.tx({ type: 'create', name: 'Ana', color: 'w', tc }); await sl(80);
  const code = a.last('joined').code;
  b.tx({ type: 'join', code, name: 'Beto' }); await sl(80);
  return { a, b, code };
}
async function admin() {
  const x = await client(); x.tx({ type: 'admin_login', password: 'testpw' }); await sl(80); return x;
}

test('crear, unirse y jugar con validación', async () => {
  const { a, b } = await pair();
  assert.equal(b.last('joined').color, 'b');
  assert.equal(a.last('state').status, 'playing');
  b.tx({ type: 'move', from: 'e7', to: 'e5' }); await sl(60);
  assert.equal(a.last('state').log.length, 0, 'negras no pueden mover primero');
  a.tx({ type: 'move', from: 'e2', to: 'e5' }); await sl(60);
  assert.equal(a.last('state').log.length, 0, 'jugada ilegal rechazada');
  a.tx({ type: 'move', from: 'e2', to: 'e4' }); await sl(60);
  assert.deepEqual(b.last('state').log, ['e4']);
  assert.ok(b.last('state').legal, 'el rival recibe sus jugadas legales');
  assert.equal(a.last('state').legal, undefined);
});

test('sala inexistente y sala llena => espectador', async () => {
  const x = await client(); x.tx({ type: 'join', code: 'ZZZZZZ', name: 'x' }); await sl(60);
  assert.equal(x.last('error').gone, true);
  const { code } = await pair();
  const s = await client(); s.tx({ type: 'join', code, name: 'Mirón' }); await sl(80);
  assert.equal(s.last('joined').spectator, true);
  s.tx({ type: 'chat', text: 'hola' }); s.tx({ type: 'move', from: 'e2', to: 'e4' }); await sl(80);
  assert.equal(s.last('chat'), undefined, 'espectador no puede chatear');
  assert.equal(s.last('state').log.length, 0, 'espectador no puede mover');
});

test('chat saneado y relé de voz', async () => {
  const { a, b } = await pair();
  b.tx({ type: 'chat', text: '  hola <script>  ' }); await sl(80);
  assert.equal(a.last('chat').msg.text, 'hola script');
  a.tx({ type: 'rtc', data: { kind: 'ready' } }); await sl(60);
  assert.deepEqual(b.last('rtc').data, { kind: 'ready' });
});

test('tablas, rendición y revancha', async () => {
  const { a, b } = await pair();
  a.tx({ type: 'draw' }); await sl(50); assert.equal(b.last('state').drawOffer, 'w');
  b.tx({ type: 'draw' }); await sl(50); assert.equal(a.last('state').status, 'over');
  a.tx({ type: 'rematch' }); await sl(50); assert.equal(a.last('state').status, 'over');
  b.tx({ type: 'rematch' }); await sl(80);
  assert.equal(a.last('state').status, 'playing'); assert.equal(a.last('state').you, 'b', 'colores intercambiados');
  b.tx({ type: 'resign' }); await sl(50);
  assert.equal(a.last('state').result.winner, 'b');
});

test('reconexión con token conserva el asiento', async () => {
  const { a, b, code } = await pair();
  const tok = a.last('joined').token; a.close(); await sl(100);
  assert.equal(b.last('state').online.w, false);
  const a2 = await client(); a2.tx({ type: 'join', code, token: tok, name: 'Ana' }); await sl(100);
  assert.equal(a2.last('joined').color, 'w'); assert.equal(b.last('state').online.w, true);
  const imp = await client(); imp.tx({ type: 'join', code, token: 'falso', name: 'X' }); await sl(80);
  assert.equal(imp.last('joined').spectator, true, 'token falso no roba asiento');
});

test('reloj: agotar tiempo termina la partida', async () => {
  const { a, code } = await pair('1+0');
  assert.ok(a.last('state').clock.w <= 60000);
  const ad = await admin(); ad.tx({ type: 'admin_time', code, color: 'w', delta: -600000 }); await sl(1600);
  const st = a.last('state'); assert.equal(st.status, 'over'); assert.equal(st.result.reason, 'Tiempo agotado'); assert.equal(st.result.winner, 'b');
});

test('admin: usuarios normales no pueden, contraseña y token', async () => {
  const { a, b, code } = await pair();
  a.tx({ type: 'move', from: 'e2', to: 'e4' }); await sl(60);
  b.tx({ type: 'admin_undo', code }); b.tx({ type: 'admin_win', code, color: 'b' }); await sl(80);
  assert.deepEqual(a.last('state').log, ['e4'], 'comandos admin ignorados');
  const bad = await client(); bad.tx({ type: 'admin_login', password: 'mal' }); await sl(60);
  assert.equal(bad.last('admin_login').ok, false);
  const ok = await client(); ok.tx({ type: 'admin_login', password: 'testpw' }); await sl(60);
  const tok = ok.last('admin_login').token; assert.ok(tok);
  const t2 = await client(); t2.tx({ type: 'admin_auth', token: tok }); await sl(60); assert.equal(t2.last('admin_login').ok, true);
  const t3 = await client(); t3.tx({ type: 'admin_auth', token: tok.slice(0, -2) + 'aa' }); await sl(60); assert.equal(t3.last('admin_login').ok, false);
});

test('admin: espiar, teletransporte, deshacer, turno, FEN y victoria', async () => {
  const { a, b, code } = await pair();
  a.tx({ type: 'move', from: 'e2', to: 'e4' }); await sl(60);
  const ad = await admin(); ad.tx({ type: 'admin_spectate', code }); await sl(80);
  assert.equal(a.last('state').spectators, 0, 'el admin es invisible');
  ad.tx({ type: 'admin_teleport', code, from: 'd8', to: 'd4' }); await sl(80);
  assert.match(b.last('state').fen, /^rnb1kbnr\/pppppppp\/8\/8\/3qP3/);
  ad.tx({ type: 'admin_teleport', code, from: 'e1', to: 'e8' }); await sl(80);
  assert.ok(ad.last('admin_error'), 'capturar el rey se rechaza');
  ad.tx({ type: 'admin_undo', code, n: 1 }); await sl(80);
  assert.deepEqual(a.last('state').log, ['e4']);
  ad.tx({ type: 'admin_setturn', code }); await sl(60); assert.equal(a.last('state').turn, 'w');
  ad.tx({ type: 'admin_setfen', code, fen: 'basura' }); await sl(60); assert.match(ad.last('admin_error').error, /FEN/);
  ad.tx({ type: 'admin_win', code, color: 'w' }); await sl(60); assert.equal(b.last('state').result.winner, 'w');
});

test('admin: mejor jugada con el motor', async () => {
  const { code } = await pair();
  const ad = await admin(); ad.tx({ type: 'admin_spectate', code }); await sl(50);
  ad.tx({ type: 'admin_hint', code, elo: 0 }); await sl(2500);
  const h = ad.last('admin_hint'); assert.ok(h && h.move && /^[a-h][1-8]$/.test(h.move.from), JSON.stringify(h));
  assert.ok(['stockfish', 'basic'].includes(h.move.engine));
});

test('admin: piloto automático juega por el admin', async () => {
  const a = await client(); a.tx({ type: 'create', name: 'Adm', color: 'w', tc: 'none' }); await sl(50);
  const code = a.last('joined').code;
  a.tx({ type: 'admin_login', password: 'testpw' }); await sl(50);
  a.tx({ type: 'admin_autoplay', on: true, elo: 1500 });
  const b = await client(); b.tx({ type: 'join', code, name: 'Rival' }); await sl(4000);
  assert.ok(b.last('state').log.length >= 1, 'el piloto automático movió');
});

test('deshacer pedido, abortar, rechazar y tiempos por jugada', async () => {
  const { a, b } = await pair();
  a.tx({ type: 'abort' }); await sl(60); assert.equal(a.last('state').result.reason, 'Partida abortada');
  const p = await pair();
  p.a.tx({ type: 'move', from: 'e2', to: 'e4' }); await sl(60);
  assert.equal(p.a.last('state').times.length, 1);
  p.a.tx({ type: 'takeback' }); await sl(60); assert.equal(p.b.last('state').takebackOffer, 'w');
  p.b.tx({ type: 'decline' }); await sl(60); assert.equal(p.a.last('state').takebackOffer, null);
  p.a.tx({ type: 'takeback' }); await sl(60); p.b.tx({ type: 'takeback' }); await sl(80);
  assert.deepEqual(p.a.last('state').log, []); assert.equal(p.a.last('state').turn, 'w');
  p.a.tx({ type: 'move', from: 'd2', to: 'd4' }); await sl(60); p.b.tx({ type: 'move', from: 'd7', to: 'd5' }); await sl(60);
  p.a.tx({ type: 'abort' }); await sl(60); assert.equal(p.a.last('state').status, 'playing', 'no se puede abortar tras 2 jugadas');
  p.a.tx({ type: 'analyze', ply: 1 }); await sl(800); assert.equal(p.a.last('analysis'), undefined, 'análisis solo al terminar');
  p.b.tx({ type: 'resign' }); await sl(60);
  p.a.tx({ type: 'analyze', ply: 1 }); await sl(1500);
  const an = p.a.last('analysis'); assert.ok(an && an.move && an.ply === 1);
});

test('modo contra la computadora', async () => {
  const a = await client(); a.tx({ type: 'create', name: 'Yo', color: 'w', tc: 'none', ai: 'easy' }); await sl(150);
  assert.equal(a.last('state').ai, true); assert.equal(a.last('state').status, 'playing');
  assert.match(a.last('state').names.b, /Stockfish/);
  a.tx({ type: 'move', from: 'e2', to: 'e4' }); await sl(3500);
  assert.equal(a.last('state').log.length, 2, 'la IA respondió');
  a.tx({ type: 'takeback' }); await sl(150);
  assert.equal(a.last('state').log.length, 0, 'deshacer es inmediato contra la IA');
  a.tx({ type: 'move', from: 'd2', to: 'd4' }); await sl(3500);
  a.tx({ type: 'resign' }); await sl(100);
  a.tx({ type: 'rematch' }); await sl(3500);
  const st = a.last('state'); assert.equal(st.status, 'playing'); assert.equal(st.you, 'b');
  assert.equal(st.log.length >= 1, true, 'tras la revancha la IA (ahora blancas) abre');
  a.tx({ type: 'leave' });
});

test('unirse por código tolera espacios, minúsculas, invisibles y enlaces', async () => {
  const a = await client(); a.tx({ type: 'create', name: 'A', color: 'w', tc: 'none' }); await sl(80);
  const code = a.last('joined').code;
  for (const v of [code.toLowerCase(), ` ${code} `, code + '\u200b', code.slice(0, 3) + ' ' + code.slice(3), `https://x.onrender.com/?room=${code}`, code + '\n']) {
    const b = await client(); b.tx({ type: 'join', code: v, name: 'B' }); await sl(80);
    assert.ok(b.last('joined'), 'no entró con ' + JSON.stringify(v)); b.close();
  }
});
