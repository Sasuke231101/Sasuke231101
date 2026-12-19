'use strict';
const ADMIN = document.body.hasAttribute('data-admin');
const $ = (id) => document.getElementById(id);
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const SKEY = ADMIN ? 'chess-session-admin' : 'chess-session';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** API compartida con admin.js */
const App = {
  ws: null, state: null, color: null, teleport: false, hint: null, onMsg: null, onOpen: null, onRender: null,
  send(o) { if (App.ws && App.ws.readyState === 1) { App.ws.send(JSON.stringify(o)); return true; } return false; },
  flash(t) { const e = $('status'); e.textContent = '⚠ ' + t; clearTimeout(App._f); App._f = setTimeout(render, 2500); },
  setHint(h) { App.hint = h; drawArrows(); },
  setEval(ev) { setEval(ev); },
};
window.App = App;

/* ---------- ajustes ---------- */
const DEF = { theme: 'green', pieces: 'cburnett', coords: 'on', legal: true, premove: true, autoq: false, sound: true };
let S = { ...DEF };
try { S = { ...DEF, ...JSON.parse(localStorage.getItem('chess-settings') || '{}') }; } catch {}
function applySettings() {
  document.body.dataset.theme = S.theme; document.body.dataset.pieces = S.pieces; document.body.dataset.coords = S.coords;
  localStorage.setItem('chess-settings', JSON.stringify(S));
}
applySettings();
const pieceUrl = (c, t) => `/pieces/${S.pieces}/${c}${t.toUpperCase()}.svg`;

let session = null;
try { session = JSON.parse(localStorage.getItem(SKEY) || 'null'); } catch {}
let sel = null, flipped = null, iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
let retry = 0, clockBase = null, overShown = '', drag = null, view = null, tcSel = '10+0', colSel = 'random';
let premove = null, ann = { arrows: [], marks: [] }, anaOn = false, anaKey = '', unread = 0, curOffer = null;
const qRoom = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
const savedName = localStorage.getItem('chess-name') || '';

/* ---------- sonido ---------- */
let actx = null;
function beep(freq, dur = 0.08, type = 'sine', vol = 0.12, delay = 0) {
  if (!S.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + delay;
    o.type = type; o.frequency.value = freq; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur);
  } catch {}
}
const sfx = {
  move: () => beep(300, 0.06, 'triangle', 0.18), cap: () => { beep(200, 0.09, 'sawtooth', 0.12); beep(140, 0.1, 'triangle', 0.15, 0.03); },
  check: () => { beep(660, 0.1, 'square', 0.07); beep(880, 0.12, 'square', 0.07, 0.1); },
  end: () => { beep(523, 0.15, 'sine', 0.15); beep(392, 0.25, 'sine', 0.15, 0.15); }, msg: () => beep(900, 0.05, 'sine', 0.08),
};

/* ---------- aperturas ---------- */
const OPEN = [
  ['e4', 'Apertura de Peón de Rey'], ['e4 e5', 'Juego abierto'], ['e4 e5 Nf3', 'Apertura de Caballo de Rey'], ['e4 e5 Nf3 Nc6', 'Apertura de Caballo de Rey'],
  ['e4 e5 Nf3 Nc6 Bb5', 'Apertura Española (Ruy López)'], ['e4 e5 Nf3 Nc6 Bc4', 'Apertura Italiana'], ['e4 e5 Nf3 Nc6 Bc4 Bc5', 'Giuoco Piano'],
  ['e4 e5 Nf3 Nc6 Bc4 Nf6', 'Defensa de los Dos Caballos'], ['e4 e5 Nf3 Nc6 d4', 'Apertura Escocesa'], ['e4 e5 Nf3 Nf6', 'Defensa Petrov'],
  ['e4 e5 Nf3 d6', 'Defensa Philidor'], ['e4 e5 f4', 'Gambito de Rey'], ['e4 e5 Nc3', 'Apertura Vienesa'], ['e4 e5 Bc4', 'Apertura del Alfil'],
  ['e4 c5', 'Defensa Siciliana'], ['e4 c5 Nf3 d6', 'Defensa Siciliana: Variante Najdorf/Dragón'], ['e4 c5 Nf3 Nc6', 'Defensa Siciliana: Variante Clásica'],
  ['e4 c5 Nf3 e6', 'Defensa Siciliana: Variante Scheveningen/Taimanov'], ['e4 c5 c3', 'Siciliana: Variante Alapin'],
  ['e4 e6', 'Defensa Francesa'], ['e4 e6 d4 d5', 'Defensa Francesa'], ['e4 c6', 'Defensa Caro-Kann'], ['e4 d5', 'Defensa Escandinava'],
  ['e4 d6', 'Defensa Pirc'], ['e4 Nf6', 'Defensa Alekhine'], ['e4 g6', 'Defensa Moderna'],
  ['d4', 'Apertura de Peón de Dama'], ['d4 d5', 'Juego cerrado'], ['d4 d5 c4', 'Gambito de Dama'], ['d4 d5 c4 e6', 'Gambito de Dama Rehusado'],
  ['d4 d5 c4 dxc4', 'Gambito de Dama Aceptado'], ['d4 d5 c4 c6', 'Defensa Eslava'], ['d4 d5 Bf4', 'Sistema Londres'], ['d4 Nf6 Bf4', 'Sistema Londres'],
  ['d4 Nf6', 'Defensa India'], ['d4 Nf6 c4 g6', 'Defensa India de Rey'], ['d4 Nf6 c4 e6 Nc3 Bb4', 'Defensa Nimzo-India'], ['d4 Nf6 c4 e6 Nf3 b6', 'Defensa India de Dama'],
  ['d4 f5', 'Defensa Holandesa'], ['d4 Nf6 Nf3 g6', 'Defensa India de Rey'], ['c4', 'Apertura Inglesa'], ['Nf3', 'Apertura Réti'], ['f4', 'Apertura Bird'],
  ['b3', 'Apertura Larsen'], ['g3', 'Apertura Catalana/Benko'], ['b4', 'Apertura Polaca'],
];
function openingName(log) {
  if (!log.length || log.some((x) => x.includes('→'))) return null;
  const norm = log.slice(0, 14).map((x) => x.replace(/[+#]/g, ''));
  let best = null;
  for (const [seq, name] of OPEN) {
    const a = seq.split(' ');
    if (a.length <= norm.length && a.every((x, i) => x === norm[i]) && (!best || a.length >= best.n)) best = { n: a.length, name };
  }
  return best && best.name;
}

/* ---------- conexión ---------- */
function connect() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  App.ws = ws;
  ws.onopen = () => {
    retry = 0; $('banner').classList.add('hidden');
    if (App.onOpen) App.onOpen();
    if (session) App.send({ type: 'join', code: session.code, token: session.token, name: $('name').value.trim() || savedName });
    else if (qRoom && savedName && !ADMIN && !App.state) App.send({ type: 'join', code: qRoom, name: savedName });
  };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } handle(m); };
  ws.onclose = () => {
    if (App.ws !== ws) return;
    const b = $('banner'); b.textContent = 'Conexión perdida. Reconectando…'; b.classList.remove('hidden');
    setTimeout(connect, Math.min(4000, 400 * ++retry));
  };
}

function showLobby() {
  $('game').classList.add('hidden'); $('over').classList.add('hidden');
  $('lobby').classList.toggle('hidden', ADMIN && !App.adminOK);
}
function resetLocal() {
  sel = null; premove = null; ann = { arrows: [], marks: [] }; App.hint = null; view = null; overShown = ''; anaOn = false; anaKey = ''; hideEval();
}
function handle(m) {
  switch (m.type) {
    case 'error':
      $('lobbyErr').textContent = m.error;
      if (m.gone) { session = null; localStorage.removeItem(SKEY); if (App.state) exitRoom(); }
      if (App.state) App.flash(m.error);
      break;
    case 'joined': {
      App.color = m.color; if (m.ice) iceServers = m.ice;
      if (m.token) { session = { code: m.code, token: m.token }; localStorage.setItem(SKEY, JSON.stringify(session)); }
      else if (m.spectator) { session = null; localStorage.removeItem(SKEY); }
      $('lobby').classList.add('hidden'); $('game').classList.remove('hidden');
      if (ADMIN) $('adminLogin').classList.add('hidden');
      $('chatLog').innerHTML = ''; $('lobbyErr').textContent = ''; unread = 0; updUnread();
      m.chat.forEach((c) => addChat(c, true));
      resetLocal();
      if (flipped === null || m.color) flipped = m.color === 'b';
      history.replaceState(null, '', (ADMIN ? '/admin' : '/') + '?room=' + m.code);
      if (micReady) rtcSend({ kind: 'ready' });
      break;
    }
    case 'state': {
      m._at = performance.now();
      const prev = App.state; App.state = m; App.color = m.you; sel = null;
      const same = prev && prev.code === m.code;
      if (same && m.log.length !== prev.log.length) ann = { arrows: [], marks: [] };
      if (same) {
        if (m.log.length > prev.log.length) {
          const last = m.log[m.log.length - 1] || '';
          if (m.status === 'over' && m.result) sfx.end(); else if (/\+|#/.test(last)) sfx.check(); else if (/x/.test(last)) sfx.cap(); else sfx.move();
        } else if (m.status === 'over' && prev.status !== 'over') sfx.end();
      }
      if (view !== null && (!same || view >= m.fens.length - 1)) view = null;
      const animate = same && m.log.length === prev.log.length + 1 && view === null && (m.you === null || m.you === m.turn);
      clockBase = m.clock ? { w: m.clock.w, b: m.clock.b, at: performance.now(), run: m.status === 'playing' ? m.turn : null } : null;
      // premovimiento: se ejecuta en cuanto sea tu turno
      if (premove) {
        const pm = premove; premove = null;
        if (m.status === 'playing' && m.you && m.turn === m.you && m.legal && (m.legal[pm.from] || []).includes(pm.to)) {
          const p = parseFen(m.fen)[8 - +pm.from[1]][pm.from.charCodeAt(0) - 97];
          App.send({ type: 'move', from: pm.from, to: pm.to, promotion: p && p.toLowerCase() === 'p' && /[18]$/.test(pm.to) ? 'q' : undefined });
        }
      }
      render();
      if (animate && m.lastMove) slide(m.lastMove);
      break;
    }
    case 'analysis':
      if (App.state && m.code === App.state.code) { App.hint = { fen: m.fen, move: m.move }; if (m.move) setEval(m.move.eval); drawArrows(); }
      break;
    case 'chat': addChat(m.msg); if (!m.msg.sys && m.msg.color !== App.color) sfx.msg(); break;
    case 'closed': App.flash(m.reason); exitRoom(); break;
    case 'rtc': onRtc(m.data); break;
  }
  if (App.onMsg) App.onMsg(m);
}

function exitRoom() {
  session = null; localStorage.removeItem(SKEY); App.state = null; App.color = null; resetLocal();
  stopVoice(false); showLobby();
  history.replaceState(null, '', ADMIN ? '/admin' : '/');
}

/* ---------- tablero ---------- */
function parseFen(fen) {
  return fen.split(' ')[0].split('/').map((row) => {
    const out = [];
    for (const ch of row) { if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) out.push(null); else out.push(ch); }
    return out;
  });
}
const sqName = (r, f) => 'abcdefgh'[f] + (8 - r);
const pieceAt = (sq) => parseFen(App.state.fen)[8 - +sq[1]][sq.charCodeAt(0) - 97];
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');
const isFlipped = () => (flipped === null ? App.color === 'b' : flipped);
const pkey = (p) => colorOf(p) + p.toUpperCase();
const curPly = () => (view === null ? App.state.fens.length - 1 : view);
const shownFen = () => (view === null ? App.state.fen : App.state.fens[view]);
const tcLabel = (k) => (k === 'none' ? 'Sin reloj' : k.replace('+', ' | ') + (k.includes('+') ? '' : ' min'));

function render() {
  const s = App.state; if (!s) return;
  const live = view === null;
  const flip = isFlipped();
  const fen = shownFen();
  const last = live ? s.lastMove : (view > 0 ? s.moves[view - 1] : null);
  const grid = parseFen(fen);
  const board = $('board'); board.innerHTML = '';
  let kingSq = null;
  if (live && s.check) for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = grid[r][f]; if (p && p.toLowerCase() === 'k' && colorOf(p) === s.turn) kingSq = sqName(r, f);
  }
  const legalTo = live && S.legal && sel && s.legal ? s.legal[sel] || [] : [];
  for (let i = 0; i < 64; i++) {
    const r = flip ? 7 - Math.floor(i / 8) : Math.floor(i / 8), f = flip ? 7 - (i % 8) : i % 8;
    const name = sqName(r, f), p = grid[r][f];
    const d = document.createElement('div');
    d.className = 'sq ' + ((r + f) % 2 ? 'd' : 'l'); d.dataset.sq = name;
    if (last && (last.from === name || last.to === name)) d.classList.add('last');
    if (live && sel === name) d.classList.add('sel');
    if (kingSq === name) d.classList.add('chk');
    if (live && premove && (premove.from === name || premove.to === name)) d.classList.add('pre');
    if (legalTo.includes(name)) { d.classList.add('dest'); if (p) d.classList.add('cap'); }
    if (p) { const e = document.createElement('div'); e.className = 'pc p-' + pkey(p); d.appendChild(e); }
    if (i % 8 === 0) { const c = document.createElement('span'); c.className = 'co r'; c.textContent = 8 - r; d.appendChild(c); }
    if (i >= 56) { const c = document.createElement('span'); c.className = 'co f'; c.textContent = 'abcdefgh'[f]; d.appendChild(c); }
    board.appendChild(d);
  }
  drawArrows();
  renderBars(parseFen(s.fen));
  renderMoves();
  renderInfo();
  $('evalBar').classList.toggle('flip', flip);

  const me = App.color;
  let st;
  if (!live) st = `⏪ Revisando la jugada ${view} de ${s.fens.length - 1}`;
  else if (s.status === 'waiting') st = '⏳ Esperando al rival… pulsa Invitar para compartir el enlace';
  else if (s.status === 'over') { const r = s.result; st = r.winner ? `🏁 ${r.reason}. Ganan ${r.winner === 'w' ? 'blancas' : 'negras'}` : `🤝 ${r.reason}`; }
  else if (!me) st = `👁 Observando · turno de ${s.turn === 'w' ? 'blancas' : 'negras'}`;
  else st = s.turn === me ? '✅ Tu turno' : (premove ? 'Premovimiento listo' : 'Turno del rival');
  if (live && s.check && s.status === 'playing') st += ' · ¡Jaque!';
  $('status').textContent = st;

  const playing = s.status === 'playing' && me;
  const oppC = me === 'w' ? 'b' : 'w';
  // ofertas
  curOffer = null;
  if (playing && s.drawOffer && s.drawOffer !== me) curOffer = 'draw';
  else if (playing && s.takebackOffer && s.takebackOffer !== me) curOffer = 'takeback';
  $('offers').classList.toggle('hidden', !curOffer);
  $('offerTxt').textContent = curOffer === 'draw' ? 'El rival ofrece tablas' : 'El rival pide deshacer su jugada';
  $('drawBtn').disabled = !playing || s.drawOffer === me;
  $('drawBtn').textContent = s.drawOffer === me ? '½ Ofrecidas' : '½ Tablas';
  $('tbkBtn').disabled = !playing || s.takebackOffer === me || s.log.length < (s.turn === me ? 2 : 1);
  $('tbkBtn').textContent = s.takebackOffer === me ? '↶ Pedido…' : '↶ Deshacer';
  $('resignBtn').disabled = !playing;
  $('resignBtn').textContent = s.log.length < 2 ? '🚫 Abortar' : '🏳 Abandonar';
  $('micBtn').disabled = !me;
  $('leaveBtn').textContent = me && s.status === 'playing' && s.log.length ? 'Abandonar y salir' : 'Salir';
  $('tbAna').disabled = !(s.status === 'over' || ADMIN);
  const n = s.fens.length - 1, cp = curPly();
  $('nFirst').disabled = $('nPrev').disabled = cp <= 0; $('nLast').disabled = $('nNext').disabled = cp >= n;
  const off = me && s.status === 'playing' && !s.online[oppC];
  $('oppOff').classList.toggle('hidden', !off);
  if (off) updateOff();
  const key = s.status === 'over' ? s.code + s.log.length + (s.result && s.result.reason) : '';
  if (key && key !== overShown && me) {
    overShown = key; const r = s.result;
    $('overTitle').textContent = !r.winner ? '🤝 Tablas' : r.winner === me ? '🏆 ¡Ganaste!' : '😔 Perdiste';
    $('overText').textContent = r.reason; $('over').classList.remove('hidden');
  } else if (!key) $('over').classList.add('hidden');
  $('rematchBtn').textContent = s.rematchOffer && s.rematchOffer !== me ? 'Aceptar revancha' : (s.rematchOffer === me ? 'Esperando…' : 'Revancha');
  $('rematchBtn').disabled = s.rematchOffer === me;
  if (anaOn) requestAna();
  if (App.onRender) App.onRender();
}

function fmtT(ms) { return ms < 60000 ? (ms / 1000).toFixed(1) + 's' : Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0'); }
function sanHtml(san, k) {
  const m = /^[KQRBN]/.exec(san);
  if (!m) return esc(san);
  return `<img class="fg" alt="${m[0]}" src="${pieceUrl(k % 2 ? 'b' : 'w', m[0])}">` + esc(san.slice(1));
}
function renderMoves() {
  const s = App.state, box = $('moves'), cp = curPly();
  const keep = box.scrollTop, atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.textContent = '';
  const op = openingName(s.log);
  $('opening').innerHTML = op ? `📖 <b>${esc(op)}</b>` : (s.log.length ? '' : 'Haz tu primera jugada');
  if (!s.log.length) return;
  for (let i = 0; i < s.log.length; i += 2) {
    const row = document.createElement('div'); row.className = 'r';
    const n = document.createElement('span'); n.className = 'n'; n.textContent = i / 2 + 1; row.appendChild(n);
    for (const k of [i, i + 1]) {
      if (k >= s.log.length) { row.appendChild(document.createElement('span')); continue; }
      const b = document.createElement('button'); b.dataset.ply = k + 1;
      b.innerHTML = `<span>${sanHtml(s.log[k], k)}</span>` + (s.times && s.times[k] != null ? `<span class="tm">${fmtT(s.times[k])}</span>` : '');
      if (cp === k + 1) b.classList.add('cur');
      b.onclick = () => goto(k + 1); row.appendChild(b);
    }
    box.appendChild(row);
  }
  const cur = box.querySelector('.cur');
  if (view === null || atEnd) box.scrollTop = box.scrollHeight; else box.scrollTop = keep;
  if (view !== null && cur) cur.scrollIntoView({ block: 'nearest' });
}
function renderInfo() {
  const s = App.state;
  const row = (a, b) => `<div><span>${a}</span><span>${esc(b)}</span></div>`;
  $('tabInfo').innerHTML = row('Sala', s.code) + row('Ritmo', tcLabel(s.tcKey)) + row('Blancas', s.names.w || '—') + row('Negras', s.names.b || '—') +
    row('Apertura', openingName(s.log) || '—') + row('Jugadas', Math.ceil(s.log.length / 2)) + row('Espectadores', s.spectators) +
    row('Estado', s.status === 'waiting' ? 'Esperando' : s.status === 'playing' ? 'En juego' : 'Terminada');
}
document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === t));
  $('tabMv').classList.toggle('hidden', t.dataset.tab !== 'mv'); $('tabInfo').classList.toggle('hidden', t.dataset.tab !== 'info');
}));
function goto(ply) {
  const n = App.state.fens.length - 1;
  ply = Math.max(0, Math.min(n, ply)); sel = null; premove = null;
  view = ply >= n ? null : ply; render();
}
$('nFirst').onclick = () => goto(0); $('nPrev').onclick = () => goto(curPly() - 1);
$('nNext').onclick = () => goto(curPly() + 1); $('nLast').onclick = () => goto(1e9);
document.addEventListener('keydown', (e) => {
  if (!App.state || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowLeft') goto(curPly() - 1); else if (e.key === 'ArrowRight') goto(curPly() + 1);
  else if (e.key === 'ArrowUp') goto(0); else if (e.key === 'ArrowDown') goto(1e9);
  else if (e.key === 'f') { flipped = !isFlipped(); render(); }
  else return; e.preventDefault();
});

function slide(mv) {
  const to = document.querySelector(`.sq[data-sq="${mv.to}"] .pc`), from = document.querySelector(`.sq[data-sq="${mv.from}"]`);
  if (!to || !from) return;
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  to.style.transition = 'none'; to.style.transform = `translate(${a.left - b.left}px,${a.top - b.top}px)`; to.style.zIndex = 5;
  to.getBoundingClientRect();
  to.style.transition = 'transform .16s ease-out'; to.style.transform = 'none';
  setTimeout(() => { to.style.zIndex = ''; to.style.transition = ''; }, 200);
}

function renderBars(grid) {
  const s = App.state, flip = isFlipped();
  const have = { w: {}, b: {} };
  for (const row of grid) for (const p of row) if (p && p.toLowerCase() !== 'k') { const c = colorOf(p), t = p.toLowerCase(); have[c][t] = (have[c][t] || 0) + 1; }
  const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const lost = (c) => { const out = []; for (const t of 'qrbnp') for (let i = (have[c][t] || 0); i < start[t]; i++) out.push(t); return out; };
  const score = (c) => Object.entries(have[c]).reduce((a, [t, n]) => a + VAL[t] * n, 0);
  const bar = (c, id) => {
    const o = c === 'w' ? 'b' : 'w';
    const cap = lost(o).map((t) => `<img class="ci" alt="" src="${pieceUrl(o, t)}">`).join('');
    const diff = score(c) - score(o);
    const name = s.names[c] || 'Esperando rival…';
    $(id).innerHTML = `<span class="av">${esc(name[0] || '?')}</span>` +
      `<span class="pi"><span class="nm"><span class="dot ${s.online[c] ? 'on' : ''}"></span>${esc(name)}${App.color === c ? ' (tú)' : ''}</span>` +
      `<span class="cap">${cap}${diff > 0 ? `<span class="mat">+${diff}</span>` : ''}</span></span>` + (s.clock ? `<span class="clk" data-c="${c}"></span>` : '');
  };
  bar(flip ? 'w' : 'b', 'topPl'); bar(flip ? 'b' : 'w', 'botPl');
  tickClocks();
}

function fmt(ms) {
  ms = Math.max(0, ms); const t = Math.ceil(ms / 1000);
  if (ms < 10000) return (ms / 1000).toFixed(1);
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}
function tickClocks() {
  if (!clockBase) return;
  const el = performance.now() - clockBase.at;
  document.querySelectorAll('.clk').forEach((e) => {
    const c = e.dataset.c; const ms = clockBase[c] - (clockBase.run === c ? el : 0);
    e.textContent = fmt(ms); e.classList.toggle('run', clockBase.run === c); e.classList.toggle('low', ms < 20000 && clockBase.run === c);
  });
}
setInterval(tickClocks, 100);

function updateOff() {
  const s = App.state; if (!s) return;
  const opp = App.color === 'w' ? 'b' : 'w';
  const ms = (s.offlineFor ? s.offlineFor[opp] : 0) + (performance.now() - (s._at || 0));
  const left = Math.max(0, 60 - Math.floor(ms / 1000));
  $('oppOffTxt').textContent = left > 0 ? `El rival se desconectó. Podrás reclamar la victoria en ${left}s` : 'El rival sigue desconectado.';
  $('claimBtn').classList.toggle('hidden', left > 0);
}
setInterval(() => { if (App.state && !$('oppOff').classList.contains('hidden')) updateOff(); }, 1000);

/* ---------- flechas y marcas (clic derecho), pistas ---------- */
function drawArrows() {
  const svg = $('arrows'); if (!App.state) { svg.innerHTML = ''; return; }
  const flip = isFlipped();
  const ctr = (sq) => { const f = sq.charCodeAt(0) - 97, r = 8 - +sq[1]; return [(flip ? 7 - f : f) + 0.5, (flip ? 7 - r : r) + 0.5]; };
  const arrow = (from, to, cls) => {
    const [x1, y1] = ctr(from), [x2, y2] = ctr(to);
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
    return `<line x1="${x1 + ux * 0.25}" y1="${y1 + uy * 0.25}" x2="${x2 - ux * 0.3}" y2="${y2 - uy * 0.3}" class="${cls}" stroke-width=".17" stroke-linecap="round" marker-end="url(#ah-${cls})"/>`;
  };
  let out = `<defs><marker id="ah-an" markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#ffaa00"/></marker>` +
    `<marker id="ah-hn" markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#2f7bff"/></marker></defs>`;
  for (const sq of ann.marks) { const [x, y] = ctr(sq); out += `<rect x="${x - 0.5}" y="${y - 0.5}" width="1" height="1" fill="#eb6150" opacity=".75"/>`; }
  const h = App.hint;
  if (h && h.move && h.fen === shownFen()) {
    const [x1, y1] = ctr(h.move.from);
    out += `<circle cx="${x1}" cy="${y1}" r=".42" fill="none" stroke="#2f7bff" stroke-width=".07" opacity=".85"/>` + arrow(h.move.from, h.move.to, 'hn');
  }
  for (const a of ann.arrows) out += arrow(a.from, a.to, 'an');
  svg.innerHTML = out;
}
const hintCss = document.createElement('style');
hintCss.textContent = '#arrows line.an{stroke:#ffaa00;opacity:.85}#arrows line.hn{stroke:#2f7bff;opacity:.85}';
document.head.appendChild(hintCss);
window.addEventListener('resize', drawArrows);

/* ---------- barra de evaluación ---------- */
function setEval(ev) {
  if (!ev) return;
  const pct = ev.kind === 'mate' ? (ev.v > 0 ? 100 : 0) : 100 / (1 + Math.exp(-ev.v / 400));
  $('evalFill').style.height = pct + '%';
  $('evalNum').textContent = ev.kind === 'mate' ? 'M' + Math.abs(ev.v) : (Math.abs(ev.v) / 100).toFixed(1);
  $('evalBar').classList.remove('hidden'); $('evalBar').classList.toggle('flip', isFlipped()); $('boardCol').classList.add('hasEval');
}
function hideEval() { $('evalBar').classList.add('hidden'); $('boardCol').classList.remove('hasEval'); }
function requestAna() {
  if (!App.state) return;
  const key = App.state.code + ':' + curPly() + ':' + App.state.fens.length;
  if (key === anaKey) return; anaKey = key;
  App.send({ type: 'analyze', ply: curPly() });
}
$('tbAna').onclick = () => {
  anaOn = !anaOn; $('tbAna').classList.toggle('on', anaOn); anaKey = '';
  if (anaOn) requestAna(); else { hideEval(); App.hint = null; drawArrows(); }
};

/* ---------- entrada: clic, arrastre, premovimientos ---------- */
function pseudoOk(from, to) {
  const p = pieceAt(from); if (!p || from === to) return false;
  const t = pieceAt(to); if (t && colorOf(t) === colorOf(p)) return false;
  const dx = Math.abs(to.charCodeAt(0) - from.charCodeAt(0)), dy = +to[1] - +from[1], ady = Math.abs(dy), k = p.toLowerCase();
  if (k === 'n') return (dx === 1 && ady === 2) || (dx === 2 && ady === 1);
  if (k === 'b') return dx === ady;
  if (k === 'r') return dx === 0 || ady === 0;
  if (k === 'q') return dx === ady || dx === 0 || ady === 0;
  if (k === 'k') return (dx <= 1 && ady <= 1) || (dx === 2 && ady === 0);
  const dir = colorOf(p) === 'w' ? 1 : -1, start = colorOf(p) === 'w' ? '2' : '7';
  if (dx === 0) return dy === dir || (dy === 2 * dir && from[1] === start);
  return dx === 1 && dy === dir;
}
const canMoveFrom = (name) => App.state && App.state.legal && App.state.legal[name];
const squareAt = (x, y) => { const t = document.elementFromPoint(x, y); const e = t && t.closest && t.closest('.sq'); return e && e.dataset.sq; };

$('board').addEventListener('contextmenu', (e) => e.preventDefault());
$('board').addEventListener('pointerdown', (e) => {
  const sqEl = e.target.closest('.sq'); if (!sqEl || !App.state) return;
  const name = sqEl.dataset.sq;
  if (e.button === 2) { // clic derecho: flechas / marcas / cancelar premovimiento
    e.preventDefault();
    const up = (ev) => {
      window.removeEventListener('pointerup', up);
      const to = squareAt(ev.clientX, ev.clientY); if (!to) return;
      if (to === name) {
        if (premove) { premove = null; sel = null; render(); return; }
        ann.marks = ann.marks.includes(to) ? ann.marks.filter((x) => x !== to) : [...ann.marks, to];
      } else {
        const i = ann.arrows.findIndex((a) => a.from === name && a.to === to);
        if (i >= 0) ann.arrows.splice(i, 1); else ann.arrows.push({ from: name, to });
      }
      drawArrows();
    };
    window.addEventListener('pointerup', up); return;
  }
  if (ann.arrows.length || ann.marks.length) { ann = { arrows: [], marks: [] }; drawArrows(); }
  if (view !== null) return;
  const s = App.state, me = App.color, p = pieceAt(name);
  if (App.teleport) { // modo admin: cualquier pieza a cualquier casilla
    if (sel && sel !== name) { teleportTo(sel, name); return; }
    if (p) { sel = name; render(); startDrag(e, name, p, 'tele'); } else { sel = null; render(); }
    return;
  }
  if (s.status !== 'playing' || !me) return;
  if (s.turn === me) {
    premove = null;
    if (sel && s.legal && (s.legal[sel] || []).includes(name)) { e.preventDefault(); return tryMove(sel, name); }
    if (p && canMoveFrom(name)) { sel = name; render(); startDrag(e, name, p, null); } else { sel = null; render(); }
  } else if (S.premove) {
    if (sel && sel !== name && !(p && colorOf(p) === me)) {
      if (pseudoOk(sel, name)) premove = { from: sel, to: name };
      sel = null; render(); return;
    }
    if (p && colorOf(p) === me) { sel = name; premove = null; render(); startDrag(e, name, p, 'pre'); }
    else { sel = null; premove = null; render(); }
  }
});
function teleportTo(from, to) {
  const p = pieceAt(from); let promotion = null;
  if (p && p.toLowerCase() === 'p' && /[18]$/.test(to)) promotion = 'q';
  App.send({ type: 'admin_teleport', code: App.state.code, from, to, promotion }); sel = null;
}
function startDrag(e, from, p, mode) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  drag = { from, p, mode, x: e.clientX, y: e.clientY, el: null };
  const size = $('board').clientWidth / 8;
  const move = (ev) => {
    if (!drag) return;
    if (!drag.el && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) > 5) {
      drag.el = document.createElement('div'); drag.el.className = 'drag p-' + pkey(p);
      drag.el.style.width = drag.el.style.height = size * 1.05 + 'px';
      document.body.appendChild(drag.el);
      const src = document.querySelector(`.sq[data-sq="${from}"]`); if (src) src.classList.add('src');
    }
    if (drag.el) { drag.el.style.left = ev.clientX + 'px'; drag.el.style.top = ev.clientY + 'px'; }
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
    const d = drag; drag = null; if (!d || !d.el) return;
    d.el.remove();
    const to = squareAt(ev.clientX, ev.clientY);
    if (to && to !== from) {
      if (d.mode === 'tele') return teleportTo(from, to);
      if (d.mode === 'pre') { if (pseudoOk(from, to)) premove = { from, to }; sel = null; return render(); }
      if (App.state.legal && (App.state.legal[from] || []).includes(to)) return tryMove(from, to);
    }
    render();
  };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
}
function tryMove(from, to) {
  const p = pieceAt(from);
  sel = null;
  if (p && p.toLowerCase() === 'p' && /[18]$/.test(to)) {
    if (S.autoq) return App.send({ type: 'move', from, to, promotion: 'q' });
    const m = document.createElement('div'); m.className = 'modal';
    const box = document.createElement('div'); box.className = 'promo';
    for (const k of ['q', 'r', 'b', 'n']) {
      const b = document.createElement('button'); b.className = 'p-' + App.color + k.toUpperCase(); b.setAttribute('aria-label', k);
      b.onclick = () => { m.remove(); App.send({ type: 'move', from, to, promotion: k }); };
      box.appendChild(b);
    }
    m.onclick = (ev) => { if (ev.target === m) { m.remove(); render(); } };
    m.appendChild(box); document.body.appendChild(m); return;
  }
  App.send({ type: 'move', from, to });
}

/* ---------- chat ---------- */
function updUnread() { $('unread').textContent = unread; $('unread').classList.toggle('hidden', !unread); }
function addChat(m, quiet) {
  const d = document.createElement('div');
  if (m.sys) { d.className = 'm sys'; d.textContent = m.text; }
  else { d.className = 'm'; const b = document.createElement('b'); b.className = m.color; b.textContent = m.from + ': '; d.append(b, document.createTextNode(m.text)); }
  const log = $('chatLog'); log.appendChild(d); log.scrollTop = log.scrollHeight;
  if (!quiet && !m.sys && m.color !== App.color && $('chatBody').classList.contains('hidden')) { unread++; updUnread(); }
}
$('chatHead').onclick = () => {
  const b = $('chatBody'); b.classList.toggle('hidden');
  $('chev').textContent = b.classList.contains('hidden') ? '▸' : '▾';
  if (!b.classList.contains('hidden')) { unread = 0; updUnread(); $('chatLog').scrollTop = 1e6; }
};
$('chatForm').onsubmit = (e) => {
  e.preventDefault(); const t = $('chatIn').value.trim(); if (!t || !App.color) return;
  App.send({ type: 'chat', text: t }); $('chatIn').value = '';
};

/* ---------- lobby y botones ---------- */
$('name').value = savedName;
const getName = () => { const n = $('name').value.trim() || 'Jugador'; localStorage.setItem('chess-name', n); return n; };
document.querySelectorAll('#tcGrid .pill').forEach((b) => (b.onclick = () => { tcSel = b.dataset.tc; document.querySelectorAll('#tcGrid .pill').forEach((x) => x.classList.toggle('on', x === b)); }));
document.querySelectorAll('#colGrid .pill').forEach((b) => (b.onclick = () => { colSel = b.dataset.col; document.querySelectorAll('#colGrid .pill').forEach((x) => x.classList.toggle('on', x === b)); }));
$('createBtn').onclick = () => { session = null; App.send({ type: 'create', name: getName(), color: colSel, tc: tcSel }); };
$('joinBtn').onclick = () => {
  const code = $('codeIn').value.trim().toUpperCase();
  if (!code) return ($('lobbyErr').textContent = 'Escribe el código de la sala');
  session = null; App.send({ type: 'join', code, name: getName() });
};
$('name').onkeydown = (e) => { if (e.key === 'Enter') ($('codeIn').value.trim() ? $('joinBtn') : $('createBtn')).click(); };
$('codeIn').onkeydown = (e) => { if (e.key === 'Enter') $('joinBtn').click(); };
if (qRoom) {
  $('codeIn').value = qRoom; $('createRow').classList.add('hidden'); document.querySelector('.or').classList.add('hidden');
  $('lobbyErr').style.color = 'var(--g)'; $('lobbyErr').textContent = `Te invitaron a la sala ${qRoom}: escribe tu nombre y pulsa Entrar`;
  if (!ADMIN) $('name').focus();
}
const inviteUrl = () => location.origin + '/?room=' + (App.state ? App.state.code : '');
$('tbInv').onclick = () => {
  const url = inviteUrl();
  (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => App.flash('Enlace copiado'), () => prompt('Copia el enlace:', url));
};
function leaveRoom() {
  const s = App.state;
  if (s && App.color && s.status === 'playing' && s.log.length && !confirm('Abandonar contará como derrota. ¿Seguro?')) return;
  App.send({ type: 'leave' }); exitRoom();
}
$('tbNew').onclick = leaveRoom; $('leaveBtn').onclick = leaveRoom;
$('resignBtn').onclick = () => {
  const s = App.state; if (!s) return;
  if (s.log.length < 2) App.send({ type: 'abort' }); else if (confirm('¿Abandonar la partida?')) App.send({ type: 'resign' });
};
$('drawBtn').onclick = () => App.send({ type: 'draw' });
$('tbkBtn').onclick = () => App.send({ type: 'takeback' });
$('offYes').onclick = () => App.send({ type: curOffer === 'takeback' ? 'takeback' : 'draw' });
$('offNo').onclick = () => App.send({ type: 'decline' });
$('claimBtn').onclick = () => App.send({ type: 'claim' });
$('rematchBtn').onclick = () => App.send({ type: 'rematch' });
$('overClose').onclick = () => $('over').classList.add('hidden');
$('flipBtn').onclick = () => { flipped = !isFlipped(); render(); };

/* ---------- ajustes ---------- */
$('tbSet').onclick = () => {
  if ($('settings')) return;
  const m = document.createElement('div'); m.className = 'modal'; m.id = 'settings';
  const sel2 = (id, opts, val) => `<select id="${id}">${opts.map(([v, t]) => `<option value="${v}"${v === val ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  const chk = (id, v) => `<input type="checkbox" id="${id}"${v ? ' checked' : ''}>`;
  m.innerHTML = `<div class="card"><h2>⚙️ Ajustes</h2>
    <div class="setrow"><span>Tablero</span>${sel2('sTheme', [['green', 'Verde'], ['brown', 'Madera'], ['blue', 'Azul'], ['gray', 'Gris']], S.theme)}</div>
    <div class="setrow"><span>Piezas</span>${sel2('sPieces', [['cburnett', 'Clásicas'], ['merida', 'Merida']], S.pieces)}</div>
    <div class="setrow"><span>Coordenadas</span>${sel2('sCoords', [['on', 'Mostrar'], ['off', 'Ocultar']], S.coords)}</div>
    <div class="setrow"><span>Mostrar jugadas legales</span>${chk('sLegal', S.legal)}</div>
    <div class="setrow"><span>Premovimientos</span>${chk('sPre', S.premove)}</div>
    <div class="setrow"><span>Coronar siempre a dama</span>${chk('sAutoq', S.autoq)}</div>
    <div class="setrow"><span>Sonidos</span>${chk('sSound', S.sound)}</div>
    <div class="tiny" style="margin:.7em 0">Clic derecho: flechas y marcas · Flechas ← → : revisar jugadas · F: girar</div>
    <button class="btn" id="sClose">Listo</button></div>`;
  document.body.appendChild(m);
  const upd = () => {
    S = { theme: $('sTheme').value, pieces: $('sPieces').value, coords: $('sCoords').value, legal: $('sLegal').checked, premove: $('sPre').checked, autoq: $('sAutoq').checked, sound: $('sSound').checked };
    if (!S.premove) premove = null;
    applySettings(); if (App.state) render();
  };
  m.querySelectorAll('select,input').forEach((x) => (x.onchange = upd));
  $('sClose').onclick = () => m.remove(); m.onclick = (e) => { if (e.target === m) m.remove(); };
};

/* ---------- voz (WebRTC; señalización por el servidor) ---------- */
let pc = null, localStream = null, micReady = false, peerReady = false, pendingIce = [], iceRestarts = 0;
const rtcSend = (data) => App.send({ type: 'rtc', data });
const vstate = (t) => { $('voiceState').textContent = t; };

$('micBtn').onclick = async () => {
  if (micReady) return stopVoice(true);
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return vstate('La voz requiere HTTPS o localhost');
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch { return vstate('No se pudo acceder al micrófono (revisa el permiso)'); }
  micReady = true;
  $('micBtn').textContent = '🔇 Salir de voz'; $('muteBtn').classList.remove('hidden');
  vstate('Esperando que el rival active la voz…');
  rtcSend({ kind: 'ready' });
  if (peerReady && App.color === 'w') makeOffer(false);
};
$('muteBtn').onclick = () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0]; t.enabled = !t.enabled;
  $('muteBtn').textContent = t.enabled ? 'Silenciar' : 'Activar micro';
};
function newPc() {
  closePc();
  pc = new RTCPeerConnection({ iceServers });
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  pc.ontrack = (e) => { $('remoteAudio').srcObject = e.streams[0]; $('remoteAudio').play().catch(() => vstate('Toca la pantalla para oír al rival')); };
  pc.onicecandidate = (e) => e.candidate && rtcSend({ kind: 'ice', candidate: e.candidate });
  pc.onconnectionstatechange = () => {
    if (!pc) return;
    const st = pc.connectionState;
    if (st === 'connected') { vstate('🔊 Voz conectada'); iceRestarts = 0; }
    else if (st === 'disconnected') vstate('Voz inestable…');
    else if (st === 'failed') {
      if (App.color === 'w' && iceRestarts++ < 3) { vstate('Reintentando voz…'); makeOffer(true); }
      else vstate('Falló la voz (red restrictiva). Prueba a desactivarla y activarla otra vez.');
    }
  };
  return pc;
}
function closePc() { if (pc) { pc.onconnectionstatechange = null; pc.close(); pc = null; } pendingIce = []; $('remoteAudio').srcObject = null; }
async function makeOffer(restart) {
  if (!localStream) return;
  if (!restart || !pc) newPc();
  const o = await pc.createOffer({ iceRestart: !!restart }); await pc.setLocalDescription(o);
  rtcSend({ kind: 'offer', sdp: pc.localDescription }); vstate('Conectando voz…');
}
async function flushIce() { for (const c of pendingIce) { try { await pc.addIceCandidate(c); } catch {} } pendingIce = []; }
async function onRtc(d) {
  try {
    if (!d || typeof d !== 'object') return;
    if (d.kind === 'ready') { peerReady = true; if (micReady) { if (App.color === 'w') makeOffer(false); else rtcSend({ kind: 'ready' }); } }
    else if (d.kind === 'bye') { peerReady = false; closePc(); if (micReady) vstate('El rival salió de la voz'); }
    else if (d.kind === 'offer' && micReady) {
      if (!pc || !d.sdp || pc.signalingState === 'closed') newPc();
      await pc.setRemoteDescription(d.sdp); await flushIce();
      const a = await pc.createAnswer(); await pc.setLocalDescription(a);
      rtcSend({ kind: 'answer', sdp: pc.localDescription }); vstate('Conectando voz…');
    } else if (d.kind === 'answer' && pc) { await pc.setRemoteDescription(d.sdp); await flushIce(); }
    else if (d.kind === 'ice') { if (pc && pc.remoteDescription) await pc.addIceCandidate(d.candidate); else pendingIce.push(d.candidate); }
  } catch (e) { console.warn('rtc', e); }
}
function stopVoice(notify) {
  if (notify && micReady) rtcSend({ kind: 'bye' });
  closePc();
  if (localStream) localStream.getTracks().forEach((t) => t.stop());
  localStream = null; micReady = false; peerReady = false;
  $('micBtn').textContent = '🎤 Activar voz'; $('muteBtn').classList.add('hidden'); $('muteBtn').textContent = 'Silenciar'; vstate('');
}
document.addEventListener('click', () => { const a = $('remoteAudio'); if (a.srcObject && a.paused) a.play().catch(() => {}); });

connect();
