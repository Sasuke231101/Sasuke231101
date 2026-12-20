'use strict';
/**
 * Ajedrez multijugador: HTTP + WebSocket.
 * Salas con código, relojes, chat, señalización WebRTC (voz) y panel admin.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { Chess } = require('chess.js');
const { analyze } = require('./engine');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

/* ---------- contraseña admin ---------- */
const PW_FILE = path.join(__dirname, '.admin-password');
let ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
if (!ADMIN_PASSWORD) {
  try { ADMIN_PASSWORD = fs.readFileSync(PW_FILE, 'utf8').trim(); } catch {}
  if (!ADMIN_PASSWORD) {
    ADMIN_PASSWORD = crypto.randomBytes(5).toString('hex');
    try { fs.writeFileSync(PW_FILE, ADMIN_PASSWORD + '\n', { mode: 0o600 }); } catch {}
  }
}
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
// Token admin sin estado (sobrevive a reinicios; cambia si cambias la contraseña)
const TOKEN_KEY = crypto.createHmac('sha256', 'ajedrez-admin-v2').update(ADMIN_PASSWORD).digest();
function makeAdminToken() {
  const exp = Date.now() + 30 * 86400_000;
  return `${exp}.${crypto.createHmac('sha256', TOKEN_KEY).update(String(exp)).digest('hex')}`;
}
function checkAdminToken(t) {
  const [exp, sig] = String(t || '').split('.');
  if (!exp || !sig || +exp < Date.now()) return false;
  const good = crypto.createHmac('sha256', TOKEN_KEY).update(exp).digest('hex');
  return sig.length === good.length && safeEqual(sig, good);
}

/* ---------- ICE (voz) ---------- */
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
if (process.env.TURN_URL) {
  ICE.push({ urls: process.env.TURN_URL.split(','), username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });
}

/* ---------- HTTP estático ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const CSP = "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; frame-ancestors 'none'";
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent((req.url || '/').split('?')[0]); } catch { res.writeHead(400); return res.end(); }
  if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (p === '/') p = '/index.html';
  if (p === '/admin') p = '/admin.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer',
    });
    res.end(data);
  });
});

/* ---------- utilidades ---------- */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 500;
const rooms = new Map();
const newCode = () => { for (;;) { let c = ''; for (let i = 0; i < 6; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)]; if (!rooms.has(c)) return c; } };
const newToken = () => crypto.randomBytes(16).toString('hex');
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n);
const SQ = /^[a-h][1-8]$/;
// Acepta el código tal cual, con espacios/invisibles, en minúsculas o dentro de un enlace pegado
function normCode(v) {
  let t = String(v == null ? '' : v);
  const m = /room=([A-Za-z0-9]+)/.exec(t); if (m) t = m[1];
  return t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}
const LEVELS = {
  easy: { elo: 1320, blunder: 0.45, label: 'Fácil' }, medium: { elo: 1320, blunder: 0.15, label: 'Medio' },
  hard: { elo: 1700, blunder: 0.04, label: 'Difícil' }, expert: { elo: 2300, blunder: 0, label: 'Experto' }, max: { elo: 0, blunder: 0, label: 'Máximo' },
};
const isReal = (seat) => !!(seat && seat.ws && !seat.ws.isAI);
const TIME_CONTROLS = { none: null, '1+0': [60, 0], '3+2': [180, 2], '5+0': [300, 0], '10+0': [600, 0], '15+10': [900, 10] };

function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function everyone(room) {
  const out = [];
  for (const k of ['w', 'b']) if (room.seats[k] && room.seats[k].ws) out.push(room.seats[k].ws);
  for (const s of room.spectators) out.push(s);
  for (const g of room.ghosts) out.push(g);
  return out;
}

/* ---------- salas ---------- */
function createRoom(color, tcKey) {
  const code = newCode();
  const tc = TIME_CONTROLS[tcKey] || null;
  const room = {
    code, chess: new Chess(), seats: { w: null, b: null }, hostColor: color,
    snapshots: [], log: [], moves: [], times: [], takebackOffer: null, lastMove: null, status: 'waiting', result: null, chat: [],
    spectators: new Set(), ghosts: new Set(), drawOffer: null, rematchOffer: null,
    tcKey: tc ? tcKey : 'none', tc: tc ? { base: tc[0] * 1000, inc: tc[1] * 1000 } : null,
    clock: tc ? { w: tc[0] * 1000, b: tc[0] * 1000 } : null, turnStart: 0,
    created: Date.now(), touched: Date.now(), autoBusy: false,
  };
  rooms.set(code, room);
  return room;
}

function seatAI(room, color, level) {
  room.ai = { color, level };
  room.seats[color] = { token: null, name: `Stockfish · ${LEVELS[level].label}`, ws: { readyState: 0, isAI: true }, offlineAt: 0 };
  startIfReady(room);
}
function aiMoveIfNeeded(room) {
  const ai = room.ai;
  if (!ai || room.aiBusy || room.status !== 'playing' || room.chess.turn() !== ai.color) return;
  room.aiBusy = true;
  const fenAt = room.chess.fen(), lv = LEVELS[ai.level];
  const delay = lv.elo && lv.elo < 2000 ? 500 + Math.random() * 1200 : 300 + Math.random() * 600;
  setTimeout(async () => {
    try {
      if (room.chess.fen() !== fenAt || room.status !== 'playing') return;
      let mv;
      if (Math.random() < lv.blunder) {
        const ms = room.chess.moves({ verbose: true }); const m = ms[crypto.randomInt(ms.length)];
        mv = { from: m.from, to: m.to, promotion: m.promotion || null };
      } else mv = await analyze(fenAt, { elo: lv.elo, movetime: lv.elo ? 350 : 900 });
      if (mv && room.chess.fen() === fenAt && room.status === 'playing') {
        playMove(room, ai.color, mv.from, mv.to, mv.promotion || undefined);
        broadcastState(room);
      }
    } catch (e) { console.error('ai', e); }
    finally { room.aiBusy = false; aiMoveIfNeeded(room); }
  }, delay);
}
function doTakeback(room, req) { // deshace la última jugada de `req`
  const c = room.chess, n = c.turn() === req ? 2 : 1;
  if (room.snapshots.length >= n) {
    for (let i = 0; i < n; i++) { c.load(room.snapshots.pop()); room.log.pop(); room.moves.pop(); room.times.pop(); }
    room.lastMove = room.moves.length ? room.moves[room.moves.length - 1] : null;
    room.turnStart = Date.now();
  }
  room.takebackOffer = null; room.drawOffer = null;
}
function startIfReady(room) {
  if (room.status === 'waiting' && room.seats.w && room.seats.b) { room.status = 'playing'; room.turnStart = Date.now(); }
}
function chargeClock(room) { // descuenta el tiempo transcurrido al bando que mueve
  const now = Date.now();
  if (room.clock && room.status === 'playing') room.clock[room.chess.turn()] -= now - room.turnStart;
  room.turnStart = now;
}
function liveClock(room) {
  if (!room.clock) return null;
  const c = { w: room.clock.w, b: room.clock.b };
  if (room.status === 'playing') c[room.chess.turn()] -= Date.now() - room.turnStart;
  return { w: Math.max(0, c.w), b: Math.max(0, c.b) };
}

function endGame(room, winner, reason) {
  chargeClock(room);
  room.status = 'over'; room.result = { winner, reason }; room.drawOffer = null; room.takebackOffer = null; room.rematchOffer = null;
}
function checkEnd(room) {
  const c = room.chess;
  if (c.isCheckmate()) return endGame(room, c.turn() === 'w' ? 'b' : 'w', 'Jaque mate');
  if (c.isStalemate()) return endGame(room, null, 'Tablas por ahogado');
  if (c.isInsufficientMaterial()) return endGame(room, null, 'Tablas por material insuficiente');
  if (c.isThreefoldRepetition()) return endGame(room, null, 'Tablas por repetición');
  if (c.isDraw()) return endGame(room, null, 'Tablas (regla de 50 movimientos)');
}

function legalMap(room) {
  const map = {};
  for (const m of room.chess.moves({ verbose: true })) (map[m.from] = map[m.from] || []).push(m.to);
  return map;
}

function stateFor(room, ws) {
  const c = room.chess;
  const color = ws.room === room && !ws.ghost && !ws.spectating ? ws.color : null;
  const s = {
    type: 'state', code: room.code, fen: c.fen(), turn: c.turn(), status: room.status,
    result: room.result, log: room.log, moves: room.moves, times: room.times, takebackOffer: room.takebackOffer, fens: [...room.snapshots, c.fen()], lastMove: room.lastMove, check: c.inCheck(),
    you: color, names: { w: room.seats.w && room.seats.w.name, b: room.seats.b && room.seats.b.name },
    online: { w: !!(room.seats.w && room.seats.w.ws), b: !!(room.seats.b && room.seats.b.ws) },
    offlineFor: { w: offlineFor(room.seats.w), b: offlineFor(room.seats.b) },
    drawOffer: room.drawOffer, rematchOffer: room.rematchOffer, spectators: room.spectators.size,
    tcKey: room.tcKey, clock: liveClock(room), ai: !!room.ai,
  };
  if (color && room.status === 'playing' && c.turn() === color) s.legal = legalMap(room);
  return s;
}
const offlineFor = (seat) => (seat && !seat.ws && seat.offlineAt ? Date.now() - seat.offlineAt : 0);

let adminPushTimer = null;
function pushAdminRooms() {
  if (adminPushTimer || !admins.size) return;
  adminPushTimer = setTimeout(() => {
    adminPushTimer = null;
    const list = [...rooms.values()].map((r) => ({
      code: r.code, status: r.status, w: r.seats.w && r.seats.w.name, b: r.seats.b && r.seats.b.name,
      wOnline: !!(r.seats.w && r.seats.w.ws), bOnline: !!(r.seats.b && r.seats.b.ws),
      moves: r.log.length, tc: r.tcKey, age: Date.now() - r.created,
    }));
    for (const a of admins) send(a, { type: 'admin_rooms', rooms: list });
  }, 250);
}
function broadcastState(room) {
  room.touched = Date.now();
  for (const ws of everyone(room)) send(ws, stateFor(room, ws));
  pushAdminRooms();
  autoplayIfNeeded(room);
  aiMoveIfNeeded(room);
}
function sys(room, text) {
  const m = { from: 'sistema', text, t: Date.now(), sys: true };
  room.chat.push(m);
  for (const ws of everyone(room)) send(ws, { type: 'chat', msg: m });
}

/* ---------- jugadas ---------- */
function playMove(room, color, from, to, promotion) {
  if (room.status !== 'playing') return 'La partida no está en curso';
  const c = room.chess;
  if (c.turn() !== color) return 'No es tu turno';
  if (!SQ.test(from) || !SQ.test(to)) return 'Jugada inválida';
  if (promotion && !/^[qrbn]$/.test(promotion)) promotion = 'q';
  const spent = Date.now() - room.turnStart;
  chargeClock(room);
  if (room.clock && room.clock[color] <= 0) { endGame(room, color === 'w' ? 'b' : 'w', 'Tiempo agotado'); return null; }
  const before = c.fen();
  let mv;
  try { mv = c.move({ from, to, promotion: promotion || 'q' }); } catch { room.turnStart = Date.now(); return 'Jugada ilegal'; }
  if (room.clock) room.clock[color] += room.tc.inc;
  room.snapshots.push(before); room.log.push(mv.san); room.moves.push({ from: mv.from, to: mv.to }); room.times.push(Math.max(0, spent));
  room.lastMove = { from: mv.from, to: mv.to }; room.drawOffer = null; room.takebackOffer = null;
  checkEnd(room);
  return null;
}

function teleport(room, from, to, promotion) {
  const c = room.chess;
  if (!SQ.test(from) || !SQ.test(to) || from === to) return 'Casillas inválidas';
  const fen = c.fen().split(' ');
  const grid = fen[0].split('/').map((row) => {
    const out = [];
    for (const ch of row) { if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) out.push(''); else out.push(ch); }
    return out;
  });
  const idx = (sq) => [8 - +sq[1], sq.charCodeAt(0) - 97];
  const [fr, fc] = idx(from), [tr, tc] = idx(to);
  let piece = grid[fr][fc];
  if (!piece) return 'No hay pieza en el origen';
  if (promotion && /^[qrbn]$/i.test(promotion) && piece.toLowerCase() === 'p') {
    piece = piece === piece.toUpperCase() ? promotion.toUpperCase() : promotion.toLowerCase();
  }
  grid[fr][fc] = ''; grid[tr][tc] = piece;
  const placement = grid.map((row) => {
    let s = '', n = 0;
    for (const x of row) { if (!x) n++; else { if (n) s += n; n = 0; s += x; } }
    return s + (n || '');
  }).join('/');
  const next = piece === piece.toUpperCase() ? 'b' : 'w';
  const newFen = `${placement} ${next} - - 0 ${fen[5]}`;
  try { new Chess().load(newFen); } catch { return 'Posición resultante inválida (¿rey capturado?)'; }
  chargeClock(room);
  room.snapshots.push(c.fen());
  c.load(newFen);
  room.log.push(`${piece.toUpperCase() === 'P' ? '' : piece.toUpperCase()}${from}→${to}`);
  room.moves.push({ from, to }); room.times.push(0); room.lastMove = { from, to }; room.drawOffer = null; room.takebackOffer = null;
  checkEnd(room);
  return null;
}

/* ---------- piloto automático ---------- */
function autoplayIfNeeded(room) {
  if (room.autoBusy || room.status !== 'playing') return;
  const k = room.chess.turn();
  const s = room.seats[k];
  if (!s || !s.ws || !s.ws.isAdmin || !s.ws.autoplay) return;
  room.autoBusy = true;
  const fenAt = room.chess.fen();
  const delay = 700 + Math.random() * 1800;
  setTimeout(async () => {
    try {
      if (room.chess.fen() !== fenAt || room.status !== 'playing' || !s.ws || !s.ws.autoplay) return;
      const best = await analyze(fenAt, { elo: s.ws.autoElo || 0, movetime: 500 });
      if (best && room.chess.fen() === fenAt && room.status === 'playing') {
        playMove(room, k, best.from, best.to, best.promotion);
        room.autoBusy = false; return broadcastState(room);
      }
    } catch (e) { console.error('autoplay', e); }
    room.autoBusy = false; autoplayIfNeeded(room);
  }, delay);
}

/* ---------- admin ---------- */
const admins = new Set();
async function adminAction(ws, msg) {
  const room = rooms.get(String(msg.code || '').toUpperCase()) || ws.room;
  if (msg.type === 'admin_autoplay') {
    ws.autoplay = !!msg.on; ws.autoElo = +msg.elo || 0;
    send(ws, { type: 'admin_autoplay', on: ws.autoplay });
    if (ws.room) autoplayIfNeeded(ws.room);
    return;
  }
  if (!room) return send(ws, { type: 'admin_error', error: 'Sala no encontrada' });
  const c = room.chess;
  const err = (e) => send(ws, { type: 'admin_error', error: e });
  switch (msg.type) {
    case 'admin_hint': {
      const fen = c.fen(), t0 = Date.now();
      const best = await analyze(fen, { elo: +msg.elo || 0, movetime: Math.min(4000, Math.max(200, +msg.movetime || 1200)) });
      return send(ws, { type: 'admin_hint', code: room.code, fen, move: best, ms: Date.now() - t0 });
    }
    case 'admin_play_best': {
      if (!ws.color || ws.ghost || room.status !== 'playing' || c.turn() !== ws.color) return err('No es tu turno');
      const fen = c.fen();
      const best = await analyze(fen, { elo: +msg.elo || 0, movetime: 800 });
      if (best && c.fen() === fen && room.status === 'playing') { playMove(room, ws.color, best.from, best.to, best.promotion); broadcastState(room); }
      return;
    }
    case 'admin_undo': {
      const n = Math.min(4, Math.max(1, +msg.n || 1));
      if (!room.snapshots.length) return err('No hay jugadas que deshacer');
      for (let i = 0; i < n && room.snapshots.length; i++) { c.load(room.snapshots.pop()); room.log.pop(); room.moves.pop(); room.times.pop(); }
      room.lastMove = null; room.result = null; room.drawOffer = null;
      room.status = room.seats.w && room.seats.b ? 'playing' : 'waiting';
      room.turnStart = Date.now();
      return broadcastState(room);
    }
    case 'admin_teleport': {
      const e = teleport(room, String(msg.from), String(msg.to), msg.promotion);
      if (e) return err(e);
      startIfReady(room);
      return broadcastState(room);
    }
    case 'admin_setturn': {
      const f = c.fen().split(' '); f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-';
      chargeClock(room);
      try { c.load(f.join(' ')); } catch { return err('No se pudo cambiar el turno'); }
      return broadcastState(room);
    }
    case 'admin_setfen': {
      const fen = String(msg.fen);
      try { new Chess().load(fen); } catch { return err('FEN inválido'); }
      c.load(fen); room.snapshots = []; room.log = []; room.moves = []; room.times = []; room.lastMove = null; room.result = null;
      room.status = 'waiting'; startIfReady(room); room.turnStart = Date.now();
      checkEnd(room);
      return broadcastState(room);
    }
    case 'admin_win': {
      endGame(room, msg.color === 'b' ? 'b' : 'w', 'Victoria otorgada');
      return broadcastState(room);
    }
    case 'admin_resume': {
      room.result = null; room.status = room.seats.w && room.seats.b ? 'playing' : 'waiting'; room.turnStart = Date.now();
      return broadcastState(room);
    }
    case 'admin_time': { // añade/quita tiempo
      if (!room.clock) return err('Esta sala no tiene reloj');
      const col = msg.color === 'b' ? 'b' : 'w';
      chargeClock(room);
      room.clock[col] = Math.max(1000, room.clock[col] + Math.max(-600000, Math.min(600000, +msg.delta || 0)));
      return broadcastState(room);
    }
    case 'admin_spectate': {
      leaveCurrent(ws, true);
      ws.room = room; ws.color = null; ws.ghost = true;
      room.ghosts.add(ws);
      send(ws, { type: 'joined', code: room.code, color: null, spectator: true, chat: room.chat, ice: ICE });
      return send(ws, stateFor(room, ws));
    }
    case 'admin_delete': {
      for (const w of everyone(room)) { send(w, { type: 'closed', reason: 'La sala fue cerrada' }); w.room = null; w.color = null; w.ghost = false; w.spectating = false; }
      rooms.delete(room.code);
      return pushAdminRooms();
    }
  }
}

/* ---------- conexión ---------- */
function leaveCurrent(ws, silent) {
  const room = ws.room;
  if (!room) return;
  ws.room = null;
  if (ws.ghost) room.ghosts.delete(ws);
  else if (ws.spectating) room.spectators.delete(ws);
  else if (ws.color && room.seats[ws.color] && room.seats[ws.color].ws === ws) {
    const seat = room.seats[ws.color];
    seat.ws = null; seat.offlineAt = Date.now();
    const opp = room.seats[ws.color === 'w' ? 'b' : 'w'];
    if (opp && opp.ws) send(opp.ws, { type: 'rtc', data: { kind: 'bye' } });
    if (!silent) sys(room, `${seat.name} se desconectó`);
  }
  ws.color = null; ws.spectating = false; ws.ghost = false;
  broadcastState(room);
}

function seat(room, color, ws, name, token) {
  room.seats[color] = { token, name, ws, offlineAt: 0 };
  ws.room = room; ws.color = color; ws.name = name; ws.spectating = false; ws.ghost = false;
  send(ws, { type: 'joined', code: room.code, color, token, chat: room.chat, ice: ICE });
  startIfReady(room);
}

const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
const fails = new Map(); let globalFails = { n: 0, until: 0 };
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

wss.on('connection', (ws, req) => {
  try { req.socket.setNoDelay(true); } catch {}
  ws.isAlive = true; ws.ip = clientIp(req); ws.lastChat = 0; ws.msgCount = 0; ws.msgWin = Date.now();
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    // anti-flood: 60 mensajes / 5 s (el audio no pasa por aquí; solo señalización)
    const now = Date.now();
    if (now - ws.msgWin > 5000) { ws.msgWin = now; ws.msgCount = 0; }
    if (++ws.msgCount > 60) return;

    try {
      /* --- login admin --- */
      if (msg.type === 'admin_login' || msg.type === 'admin_auth') {
        const f = fails.get(ws.ip) || { n: 0, until: 0 };
        if (now < f.until || now < globalFails.until) return send(ws, { type: 'admin_login', ok: false, error: 'Demasiados intentos, espera un minuto' });
        const ok = msg.type === 'admin_auth' ? checkAdminToken(msg.token) : safeEqual(String(msg.password || '').trim(), ADMIN_PASSWORD);
        if (ok) {
          ws.isAdmin = true; admins.add(ws); fails.delete(ws.ip);
          send(ws, { type: 'admin_login', ok: true, token: msg.type === 'admin_login' ? makeAdminToken() : undefined });
          return pushAdminRooms();
        }
        f.n++; if (f.n >= 5) { f.until = now + 60_000; f.n = 0; }
        fails.set(ws.ip, f);
        if (++globalFails.n >= 30) { globalFails = { n: 0, until: now + 60_000 }; }
        return send(ws, { type: 'admin_login', ok: false, error: msg.type === 'admin_auth' ? '' : 'Contraseña incorrecta' });
      }
      if (msg.type.startsWith('admin_')) {
        if (!ws.isAdmin) return;
        return await adminAction(ws, msg);
      }

      switch (msg.type) {
        case 'ping': return send(ws, { type: 'pong', t: msg.t });
        case 'create': {
          if (rooms.size >= MAX_ROOMS) return send(ws, { type: 'error', error: 'Servidor lleno, inténtalo más tarde' });
          leaveCurrent(ws, true);
          const pick = msg.color === 'w' || msg.color === 'b' ? msg.color : (crypto.randomInt(2) ? 'w' : 'b');
          const room = createRoom(pick, String(msg.tc));
          seat(room, pick, ws, clean(msg.name, 20) || 'Jugador', newToken());
          if (typeof msg.ai === 'string' && LEVELS[msg.ai]) seatAI(room, pick === 'w' ? 'b' : 'w', msg.ai);
          return broadcastState(room);
        }
        case 'join': {
          const room = rooms.get(normCode(msg.code));
          if (!room) return send(ws, { type: 'error', error: 'Esa sala no existe o ya expiró. Revisa el código o pide uno nuevo.', gone: true });
          for (const k of ['w', 'b']) { // reconexión
            const s = room.seats[k];
            if (s && msg.token && typeof msg.token === 'string' && safeEqual(s.token, msg.token)) {
              leaveCurrent(ws, true);
              if (s.ws && s.ws !== ws) { const old = s.ws; s.ws = null; old.room = null; old.color = null; try { old.close(); } catch {} }
              s.ws = ws; s.offlineAt = 0; ws.room = room; ws.color = k; ws.name = s.name; ws.spectating = false; ws.ghost = false;
              send(ws, { type: 'joined', code: room.code, color: k, token: s.token, chat: room.chat, ice: ICE });
              sys(room, `${s.name} se reconectó`);
              return broadcastState(room);
            }
          }
          leaveCurrent(ws, true);
          const name = clean(msg.name, 20) || 'Jugador';
          const pref = room.hostColor === 'w' ? 'b' : 'w';
          const col = !room.seats[pref] ? pref : !room.seats[pref === 'w' ? 'b' : 'w'] ? (pref === 'w' ? 'b' : 'w') : null;
          if (col) {
            seat(room, col, ws, name, newToken());
            sys(room, `${name} se unió. ¡Que empiece la partida!`);
            return broadcastState(room);
          }
          ws.room = room; ws.spectating = true; ws.name = name; room.spectators.add(ws);
          send(ws, { type: 'joined', code: room.code, color: null, spectator: true, chat: room.chat, ice: ICE });
          return broadcastState(room);
        }
        case 'move': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating) return;
          const e = playMove(room, ws.color, String(msg.from), String(msg.to), msg.promotion);
          if (e) { send(ws, { type: 'error', error: e }); return send(ws, stateFor(room, ws)); }
          return broadcastState(room);
        }
        case 'chat': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating) return;
          if (now - ws.lastChat < 300) return;
          ws.lastChat = now;
          const text = clean(msg.text, 500);
          if (!text) return;
          const m = { from: ws.name, color: ws.color, text, t: now };
          room.chat.push(m); if (room.chat.length > 200) room.chat.shift();
          room.touched = now;
          for (const w of everyone(room)) send(w, { type: 'chat', msg: m });
          return;
        }
        case 'resign': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating || room.status !== 'playing') return;
          endGame(room, ws.color === 'w' ? 'b' : 'w', `${ws.name} se rindió`);
          return broadcastState(room);
        }
        case 'draw': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating || room.status !== 'playing') return;
          if (room.ai) { // la computadora acepta si está peor
            const best = await analyze(room.chess.fen(), { movetime: 300 });
            const v = best ? (best.eval.kind === 'mate' ? Math.sign(best.eval.v) * 10000 : best.eval.v) : 0;
            if ((room.ai.color === 'w' ? v : -v) <= -60) endGame(room, null, 'Tablas por acuerdo');
            else send(ws, { type: 'error', error: 'La computadora rechazó las tablas' });
            return broadcastState(room);
          }
          if (room.drawOffer && room.drawOffer !== ws.color) endGame(room, null, 'Tablas por acuerdo');
          else room.drawOffer = ws.color;
          return broadcastState(room);
        }
        case 'decline': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating) return;
          if (room.drawOffer && room.drawOffer !== ws.color) room.drawOffer = null;
          if (room.takebackOffer && room.takebackOffer !== ws.color) room.takebackOffer = null;
          return broadcastState(room);
        }
        case 'abort': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating || room.status !== 'playing' || room.log.length >= 2) return;
          endGame(room, null, 'Partida abortada');
          return broadcastState(room);
        }
        case 'takeback': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating || room.status !== 'playing') return;
          if (room.ai) { if (room.log.length) doTakeback(room, ws.color); }
          else if (room.takebackOffer && room.takebackOffer !== ws.color) {
            doTakeback(room, room.takebackOffer);
          } else if (room.log.length) room.takebackOffer = ws.color;
          return broadcastState(room);
        }
        case 'analyze': { // análisis tras la partida (para jugadores y espectadores)
          const room = ws.room;
          if (!room || (room.status !== 'over' && !ws.isAdmin)) return;
          if (now - (ws.lastAna || 0) < 600) return; ws.lastAna = now;
          const fens = [...room.snapshots, room.chess.fen()];
          const ply = Math.max(0, Math.min(fens.length - 1, +msg.ply | 0));
          const best = await analyze(fens[ply], { elo: 0, movetime: 700 });
          return send(ws, { type: 'analysis', code: room.code, ply, fen: fens[ply], move: best });
        }
        case 'claim': { // reclamar victoria si el rival lleva >60 s desconectado
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating || room.status !== 'playing') return;
          const opp = room.seats[ws.color === 'w' ? 'b' : 'w'];
          if (opp && !opp.ws && offlineFor(opp) >= 60_000) { endGame(room, ws.color, 'El rival abandonó la partida'); return broadcastState(room); }
          return send(ws, { type: 'error', error: 'El rival aún está dentro del tiempo de reconexión' });
        }
        case 'rematch': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating || room.status !== 'over') return;
          if (room.ai || (room.rematchOffer && room.rematchOffer !== ws.color)) {
            room.chess = new Chess(); room.snapshots = []; room.log = []; room.moves = []; room.times = []; room.lastMove = null; room.takebackOffer = null;
            room.result = null; room.rematchOffer = null; room.drawOffer = null; room.status = 'playing';
            [room.seats.w, room.seats.b] = [room.seats.b, room.seats.w];
            if (room.ai) room.ai.color = room.ai.color === 'w' ? 'b' : 'w';
            if (room.tc) room.clock = { w: room.tc.base, b: room.tc.base };
            room.turnStart = Date.now();
            for (const k of ['w', 'b']) { const s = room.seats[k]; if (s && s.ws) { s.ws.color = k; send(s.ws, { type: 'joined', code: room.code, color: k, token: s.token, chat: room.chat, ice: ICE }); } }
            sys(room, 'Revancha: colores intercambiados');
          } else room.rematchOffer = ws.color;
          return broadcastState(room);
        }
        case 'rtc': {
          const room = ws.room;
          if (!room || !ws.color || ws.ghost || ws.spectating) return;
          const opp = room.seats[ws.color === 'w' ? 'b' : 'w'];
          if (opp && opp.ws) send(opp.ws, { type: 'rtc', data: msg.data });
          return;
        }
        case 'leave': {
          const room = ws.room;
          if (room && ws.color && !ws.ghost && !ws.spectating) {
            if (room.status === 'playing' && room.log.length) { endGame(room, ws.color === 'w' ? 'b' : 'w', `${ws.name} abandonó la partida`); }
            const opp = room.seats[ws.color === 'w' ? 'b' : 'w'];
            if (!opp || room.ai) { leaveCurrent(ws, true); rooms.delete(room.code); return pushAdminRooms(); }
          }
          return leaveCurrent(ws, false);
        }
      }
    } catch (e) { console.error('msg error', msg.type, e); }
  });

  ws.on('close', () => { admins.delete(ws); try { leaveCurrent(ws, false); } catch (e) { console.error(e); } });
  ws.on('error', () => {});
});

/* ---------- tareas periódicas ---------- */
setInterval(() => { // relojes
  for (const room of rooms.values()) {
    if (room.status !== 'playing' || !room.clock) continue;
    const t = room.chess.turn();
    if (room.clock[t] - (Date.now() - room.turnStart) <= 0) {
      endGame(room, t === 'w' ? 'b' : 'w', 'Tiempo agotado');
      broadcastState(room);
    }
  }
}, 250);

if (process.env.RENDER_EXTERNAL_URL) { // el plan gratis duerme tras 15 min sin tráfico HTTP: evitarlo mientras haya conexiones
  setInterval(() => {
    if (wss.clients.size > 0 || rooms.size > 0) fetch(process.env.RENDER_EXTERNAL_URL + '/healthz').catch(() => {});
  }, 8 * 60_000).unref();
}

setInterval(() => { // latido y limpieza
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
  const now = Date.now();
  for (const [code, r] of rooms) {
    const empty = !isReal(r.seats.w) && !isReal(r.seats.b) && !r.spectators.size && !r.ghosts.size;
    if ((empty && now - r.touched > 30 * 60_000) || now - r.touched > 6 * 3600_000) rooms.delete(code);
  }
  // refresca clientes con jugador desconectado (cuenta atrás de abandono)
  for (const r of rooms.values()) if (r.status === 'playing' && ((r.seats.w && !r.seats.w.ws) || (r.seats.b && !r.seats.b.ws))) broadcastState(r);
}, 20_000);

if (require.main === module) {
  server.listen(PORT, () => {
    const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
    console.log('\n  ♞ Ajedrez listo');
    console.log(`  Jugar:   http://localhost:${PORT}`);
    lan.forEach((ip) => console.log(`  En tu red (otro dispositivo): http://${ip}:${PORT}`));
    console.log(`  Admin:   http://localhost:${PORT}/admin   contraseña: ${ADMIN_PASSWORD}`);
    console.log('  (cámbiala con ADMIN_PASSWORD o editando .admin-password)\n');
  });
}
module.exports = { server };
