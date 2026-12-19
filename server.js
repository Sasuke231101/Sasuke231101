'use strict';
/**
 * Ajedrez multijugador: servidor HTTP + WebSocket.
 * - Salas con código, chat de texto, señalización WebRTC para voz.
 * - Panel admin protegido por contraseña (ADMIN_PASSWORD) con herramientas de "trampa".
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { Chess } = require('chess.js');
const { bestMove } = require('./engine');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

// Contraseña admin: variable de entorno, o archivo .admin-password (se crea solo la primera vez).
const PW_FILE = path.join(__dirname, '.admin-password');
let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) {
  try { ADMIN_PASSWORD = fs.readFileSync(PW_FILE, 'utf8').trim(); } catch {}
  if (!ADMIN_PASSWORD) {
    ADMIN_PASSWORD = crypto.randomBytes(5).toString('hex');
    try { fs.writeFileSync(PW_FILE, ADMIN_PASSWORD + '\n', { mode: 0o600 }); } catch {}
  }
}

/* ---------------- HTTP estático ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/') p = '/index.html';
  if (p === '/admin') p = '/admin.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
});

/* ---------------- Salas ---------------- */
const rooms = new Map();
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 500;

function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 6; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
}
const newToken = () => crypto.randomBytes(16).toString('hex');
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

function createRoom(color) {
  const code = newCode();
  const room = {
    code, chess: new Chess(), seats: { w: null, b: null }, hostColor: color,
    snapshots: [], log: [], lastMove: null, status: 'waiting', result: null,
    chat: [], spectators: new Set(), drawOffer: null, created: Date.now(), touched: Date.now(),
  };
  rooms.set(code, room);
  return room;
}

function checkEnd(room) {
  const c = room.chess;
  if (c.isCheckmate()) return endGame(room, c.turn() === 'w' ? 'b' : 'w', 'Jaque mate');
  if (c.isStalemate()) return endGame(room, null, 'Tablas por ahogado');
  if (c.isInsufficientMaterial()) return endGame(room, null, 'Tablas por material insuficiente');
  if (c.isThreefoldRepetition()) return endGame(room, null, 'Tablas por repetición');
  if (c.isDraw()) return endGame(room, null, 'Tablas (regla de 50 movimientos)');
}
function endGame(room, winner, reason) {
  room.status = 'over';
  room.result = { winner, reason };
  room.drawOffer = null;
}

function legalMap(room) {
  const map = {};
  for (const m of room.chess.moves({ verbose: true })) (map[m.from] = map[m.from] || []).push(m.to);
  return map;
}

function stateFor(room, ws) {
  const c = room.chess;
  const color = ws.room === room ? ws.color : null;
  const s = {
    type: 'state', code: room.code, fen: c.fen(), turn: c.turn(), status: room.status,
    result: room.result, log: room.log, lastMove: room.lastMove, check: c.inCheck(),
    you: color, names: { w: room.seats.w && room.seats.w.name, b: room.seats.b && room.seats.b.name },
    online: { w: !!(room.seats.w && room.seats.w.ws), b: !!(room.seats.b && room.seats.b.ws) },
    drawOffer: room.drawOffer,
  };
  if (color && room.status === 'playing' && c.turn() === color) s.legal = legalMap(room);
  return s;
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function everyone(room) {
  const out = [];
  for (const k of ['w', 'b']) if (room.seats[k] && room.seats[k].ws) out.push(room.seats[k].ws);
  for (const s of room.spectators) out.push(s);
  return out;
}
function broadcastState(room) {
  room.touched = Date.now();
  for (const ws of everyone(room)) send(ws, stateFor(room, ws));
  pushAdminRooms();
}
function sys(room, text) {
  const m = { from: 'sistema', text, t: Date.now(), sys: true };
  room.chat.push(m);
  for (const ws of everyone(room)) send(ws, { type: 'chat', msg: m });
}

/* ---------------- Admin ---------------- */
const admins = new Set();
function roomSummary(r) {
  return {
    code: r.code, status: r.status, fen: r.chess.fen(), turn: r.chess.turn(),
    w: r.seats.w && r.seats.w.name, b: r.seats.b && r.seats.b.name,
    wOnline: !!(r.seats.w && r.seats.w.ws), bOnline: !!(r.seats.b && r.seats.b.ws),
    moves: r.log.length, age: Date.now() - r.created,
  };
}
function pushAdminRooms() {
  if (!admins.size) return;
  const list = [...rooms.values()].map(roomSummary);
  for (const a of admins) send(a, { type: 'admin_rooms', rooms: list });
}

const loginFails = new Map(); // ip -> {n, until}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* Aplica una jugada normal. Devuelve error o null. */
function playMove(room, color, from, to, promotion) {
  if (room.status !== 'playing') return 'La partida no está en curso';
  const c = room.chess;
  if (c.turn() !== color) return 'No es tu turno';
  const before = c.fen();
  let mv;
  try { mv = c.move({ from, to, promotion: promotion || 'q' }); } catch { return 'Jugada ilegal'; }
  room.snapshots.push(before);
  room.log.push(mv.san);
  room.lastMove = { from: mv.from, to: mv.to };
  room.drawOffer = null;
  checkEnd(room);
  return null;
}

/* Teletransporte: mueve cualquier pieza a cualquier casilla ignorando reglas. */
function teleport(room, from, to, promotion) {
  const c = room.chess;
  const fen = c.fen().split(' ');
  const grid = fen[0].split('/').map((row) => {
    const out = [];
    for (const ch of row) { if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) out.push(''); else out.push(ch); }
    return out;
  });
  const idx = (sq) => [8 - +sq[1], sq.charCodeAt(0) - 97];
  if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to) || from === to) return 'Casillas inválidas';
  const [fr, fc] = idx(from); const [tr, tc] = idx(to);
  let piece = grid[fr][fc];
  if (!piece) return 'No hay pieza en el origen';
  if (promotion && /^[qrbn]$/i.test(promotion)) {
    piece = piece === piece.toUpperCase() ? promotion.toUpperCase() : promotion.toLowerCase();
  }
  grid[fr][fc] = ''; grid[tr][tc] = piece;
  const placement = grid.map((row) => {
    let s = ''; let n = 0;
    for (const x of row) { if (!x) n++; else { if (n) s += n; n = 0; s += x; } }
    return s + (n || '');
  }).join('/');
  const mover = piece === piece.toUpperCase() ? 'w' : 'b';
  const next = mover === 'w' ? 'b' : 'w';
  const newFen = `${placement} ${next} - - 0 ${fen[5]}`;
  const test = new Chess();
  try { test.load(newFen); } catch { return 'Posición resultante inválida (¿rey capturado?)'; }
  room.snapshots.push(c.fen());
  c.load(newFen);
  room.log.push(`${piece.toUpperCase() === 'P' ? '' : piece.toUpperCase()}${from}→${to}`);
  room.lastMove = { from, to };
  room.drawOffer = null;
  checkEnd(room);
  return null;
}

function adminAction(ws, msg) {
  const room = rooms.get(String(msg.code || '').toUpperCase()) || ws.room;
  if (!room) return send(ws, { type: 'admin_error', error: 'Sala no encontrada' });
  const c = room.chess;
  switch (msg.type) {
    case 'admin_hint': {
      const depth = Math.min(4, Math.max(1, +msg.depth || 3));
      const t0 = Date.now();
      const best = bestMove(c, depth);
      send(ws, { type: 'admin_hint', code: room.code, move: best, ms: Date.now() - t0 });
      return;
    }
    case 'admin_play_best': { // juega la mejor jugada por el admin
      if (!ws.color || room.status !== 'playing' || c.turn() !== ws.color) return;
      const best = bestMove(c, Math.min(4, +msg.depth || 3));
      if (best) playMove(room, ws.color, best.from, best.to, best.promotion);
      return broadcastState(room);
    }
    case 'admin_undo': {
      const n = Math.min(4, Math.max(1, +msg.n || 1));
      for (let i = 0; i < n && room.snapshots.length; i++) {
        c.load(room.snapshots.pop()); room.log.pop();
      }
      room.lastMove = null; room.status = 'playing'; room.result = null;
      if (!room.seats.w || !room.seats.b) room.status = 'waiting';
      return broadcastState(room);
    }
    case 'admin_teleport': {
      const err = teleport(room, String(msg.from), String(msg.to), msg.promotion);
      if (err) return send(ws, { type: 'admin_error', error: err });
      if (room.status === 'waiting' && room.seats.w && room.seats.b) room.status = 'playing';
      return broadcastState(room);
    }
    case 'admin_setturn': {
      const f = c.fen().split(' '); f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-';
      try { c.load(f.join(' ')); } catch { return send(ws, { type: 'admin_error', error: 'No se pudo cambiar el turno' }); }
      return broadcastState(room);
    }
    case 'admin_setfen': {
      try { const t = new Chess(); t.load(String(msg.fen)); c.load(String(msg.fen)); }
      catch { return send(ws, { type: 'admin_error', error: 'FEN inválido' }); }
      room.snapshots = []; room.log = []; room.lastMove = null; room.result = null;
      room.status = room.seats.w && room.seats.b ? 'playing' : 'waiting';
      checkEnd(room);
      return broadcastState(room);
    }
    case 'admin_win': { // fuerza la victoria de un color
      const w = msg.color === 'b' ? 'b' : 'w';
      endGame(room, w, 'Victoria otorgada');
      return broadcastState(room);
    }
    case 'admin_resume': {
      room.status = room.seats.w && room.seats.b ? 'playing' : 'waiting'; room.result = null;
      return broadcastState(room);
    }
    case 'admin_spectate': {
      leaveCurrent(ws, true);
      ws.room = room; ws.color = null; ws.spectating = true;
      room.spectators.add(ws);
      send(ws, { type: 'joined', code: room.code, color: null, spectator: true, chat: room.chat });
      return send(ws, stateFor(room, ws));
    }
    case 'admin_delete': {
      for (const w of everyone(room)) { send(w, { type: 'closed', reason: 'La sala fue cerrada' }); w.room = null; w.color = null; }
      rooms.delete(room.code);
      return pushAdminRooms();
    }
    case 'admin_autoplay': {
      ws.autoplay = !!msg.on;
      return send(ws, { type: 'admin_autoplay', on: ws.autoplay });
    }
  }
}

/* ---------------- Lógica de conexión ---------------- */
function leaveCurrent(ws, silent) {
  const room = ws.room;
  if (!room) return;
  if (ws.spectating) room.spectators.delete(ws);
  else if (ws.color && room.seats[ws.color] && room.seats[ws.color].ws === ws) {
    room.seats[ws.color].ws = null;
    const opp = room.seats[ws.color === 'w' ? 'b' : 'w'];
    if (opp && opp.ws) { send(opp.ws, { type: 'rtc', data: { kind: 'bye' } }); }
    if (!silent) sys(room, `${room.seats[ws.color].name} se desconectó`);
  }
  ws.room = null; ws.color = null; ws.spectating = false;
  broadcastState(room);
}

function seat(room, color, ws, name, token) {
  room.seats[color] = { token, name, ws };
  ws.room = room; ws.color = color; ws.name = name; ws.spectating = false;
  if (room.seats.w && room.seats.b && room.status === 'waiting') room.status = 'playing';
  send(ws, { type: 'joined', code: room.code, color, token, chat: room.chat });
}

function autoplayIfNeeded(room) {
  for (const k of ['w', 'b']) {
    const s = room.seats[k];
    if (s && s.ws && s.ws.autoplay && s.ws.isAdmin && room.status === 'playing' && room.chess.turn() === k) {
      setTimeout(() => {
        if (room.status !== 'playing' || room.chess.turn() !== k) return;
        const best = bestMove(room.chess, 3);
        if (best) { playMove(room, k, best.from, best.to, best.promotion); broadcastState(room); autoplayIfNeeded(room); }
      }, 900 + Math.random() * 1500);
    }
  }
}

const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.ip = req.socket.remoteAddress;
  ws.lastChat = 0;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // --- Admin ---
    if (msg.type === 'admin_login') {
      const f = loginFails.get(ws.ip) || { n: 0, until: 0 };
      if (Date.now() < f.until) return send(ws, { type: 'admin_login', ok: false, error: 'Demasiados intentos, espera' });
      if (safeEqual(msg.password || '', ADMIN_PASSWORD)) {
        ws.isAdmin = true; admins.add(ws); loginFails.delete(ws.ip);
        send(ws, { type: 'admin_login', ok: true });
        return pushAdminRooms();
      }
      f.n++; if (f.n >= 5) { f.until = Date.now() + 60_000; f.n = 0; }
      loginFails.set(ws.ip, f);
      return send(ws, { type: 'admin_login', ok: false, error: 'Contraseña incorrecta' });
    }
    if (msg.type.startsWith('admin_')) {
      if (!ws.isAdmin) return; // los jugadores normales no pueden ejecutar esto
      const r = adminAction(ws, msg);
      if (ws.room) autoplayIfNeeded(ws.room);
      return r;
    }

    switch (msg.type) {
      case 'create': {
        if (rooms.size >= MAX_ROOMS) return send(ws, { type: 'error', error: 'Servidor lleno' });
        leaveCurrent(ws, true);
        const pick = msg.color === 'w' || msg.color === 'b' ? msg.color : (crypto.randomInt(2) ? 'w' : 'b');
        const room = createRoom(pick);
        seat(room, pick, ws, clean(msg.name, 20) || 'Jugador', newToken());
        send(ws, stateFor(room, ws));
        pushAdminRooms();
        return;
      }
      case 'join': {
        const room = rooms.get(clean(msg.code, 8).toUpperCase());
        if (!room) return send(ws, { type: 'error', error: 'Esa sala no existe' });
        // reconexión con token
        for (const k of ['w', 'b']) {
          const s = room.seats[k];
          if (s && msg.token && s.token === msg.token) {
            leaveCurrent(ws, true);
            if (s.ws && s.ws !== ws) { s.ws.room = null; s.ws.color = null; try { s.ws.close(); } catch {} }
            s.ws = ws; ws.room = room; ws.color = k; ws.name = s.name; ws.spectating = false;
            send(ws, { type: 'joined', code: room.code, color: k, token: s.token, chat: room.chat });
            sys(room, `${s.name} se reconectó`);
            return broadcastState(room);
          }
        }
        const free = !room.seats.w ? 'w' : !room.seats.b ? 'b' : null;
        if (!free) return send(ws, { type: 'error', error: 'La sala está llena' });
        leaveCurrent(ws, true);
        const color = room.hostColor === 'w' ? 'b' : 'w';
        const col = room.seats[color] ? free : color;
        const name = clean(msg.name, 20) || 'Jugador';
        seat(room, col, ws, name, newToken());
        sys(room, `${name} se unió. ¡Que empiece la partida!`);
        broadcastState(room);
        autoplayIfNeeded(room);
        return;
      }
      case 'move': {
        const room = ws.room;
        if (!room || !ws.color) return;
        const err = playMove(room, ws.color, String(msg.from), String(msg.to), msg.promotion);
        if (err) return send(ws, { type: 'error', error: err, resync: true }), send(ws, stateFor(room, ws));
        broadcastState(room);
        autoplayIfNeeded(room);
        return;
      }
      case 'chat': {
        const room = ws.room;
        if (!room || !ws.color) return;
        if (Date.now() - ws.lastChat < 300) return;
        ws.lastChat = Date.now();
        const text = clean(msg.text, 500);
        if (!text) return;
        const m = { from: ws.name, color: ws.color, text, t: Date.now() };
        room.chat.push(m); if (room.chat.length > 200) room.chat.shift();
        room.touched = Date.now();
        for (const w of everyone(room)) send(w, { type: 'chat', msg: m });
        return;
      }
      case 'resign': {
        const room = ws.room;
        if (!room || !ws.color || room.status !== 'playing') return;
        endGame(room, ws.color === 'w' ? 'b' : 'w', `${ws.name} se rindió`);
        return broadcastState(room);
      }
      case 'draw': {
        const room = ws.room;
        if (!room || !ws.color || room.status !== 'playing') return;
        if (room.drawOffer && room.drawOffer !== ws.color) {
          endGame(room, null, 'Tablas por acuerdo');
        } else room.drawOffer = ws.color;
        return broadcastState(room);
      }
      case 'rematch': {
        const room = ws.room;
        if (!room || !ws.color || room.status !== 'over') return;
        room.chess = new Chess(); room.snapshots = []; room.log = []; room.lastMove = null;
        room.result = null; room.status = 'playing';
        const a = room.seats.w; room.seats.w = room.seats.b; room.seats.b = a; // intercambio de colores
        for (const k of ['w', 'b']) if (room.seats[k] && room.seats[k].ws) { room.seats[k].ws.color = k; send(room.seats[k].ws, { type: 'joined', code: room.code, color: k, token: room.seats[k].token, chat: room.chat }); }
        sys(room, 'Revancha: colores intercambiados');
        broadcastState(room);
        autoplayIfNeeded(room);
        return;
      }
      case 'rtc': { // señalización WebRTC hacia el oponente
        const room = ws.room;
        if (!room || !ws.color) return;
        const opp = room.seats[ws.color === 'w' ? 'b' : 'w'];
        if (opp && opp.ws) send(opp.ws, { type: 'rtc', data: msg.data });
        return;
      }
      case 'leave': {
        leaveCurrent(ws, false);
        return;
      }
    }
  });

  ws.on('close', () => {
    admins.delete(ws);
    leaveCurrent(ws, false);
  });
  ws.on('error', () => {});
});

// latido + limpieza de salas viejas
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
  const now = Date.now();
  for (const [code, r] of rooms) {
    const empty = !(r.seats.w && r.seats.w.ws) && !(r.seats.b && r.seats.b.ws) && !r.spectators.size;
    if (empty && now - r.touched > 30 * 60_000) rooms.delete(code);
    else if (now - r.touched > 6 * 3600_000) rooms.delete(code);
  }
}, 30_000);

server.listen(PORT, () => {
  const lan = Object.values(require('os').networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log('\n  ♞ Ajedrez listo');
  console.log(`  Jugar:   http://localhost:${PORT}`);
  lan.forEach((ip) => console.log(`  En tu red (otro dispositivo): http://${ip}:${PORT}`));
  console.log(`  Admin:   http://localhost:${PORT}/admin   contraseña: ${ADMIN_PASSWORD}`);
  console.log('  (cambia la contraseña con ADMIN_PASSWORD o editando .admin-password)\n');
});
