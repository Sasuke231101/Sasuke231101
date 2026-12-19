'use strict';
const ADMIN = !!window.ADMIN_MODE;
const SKEY = window.ADMIN_MODE ? 'chess-session-admin' : 'chess-session';
const $ = (id) => document.getElementById(id);
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

let ws, state = null, myColor = null, sel = null, teleport = false, hintMove = null;
let session = JSON.parse(localStorage.getItem(SKEY) || 'null'); // {code, token}
let adminOK = false, rooms = [], retry = 0;

/* ---------- conexión ---------- */
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onopen = () => {
    retry = 0;
    if (ADMIN && adminPass) send({ type: 'admin_login', password: adminPass });
    if (session) send({ type: 'join', code: session.code, token: session.token, name: $('name').value });
    else if (window.autoJoin) { window.autoJoin = false; send({ type: 'join', code: qRoom, name: savedName }); }
  };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = () => setTimeout(connect, Math.min(5000, 500 * ++retry));
}
const send = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
let adminPass = ADMIN ? (localStorage.getItem('chess-admin-pw') || '') : '';

function handle(m) {
  switch (m.type) {
    case 'error': $('lobbyErr').textContent = m.error; if (!state) session = null; if (state) flash(m.error); break;
    case 'joined':
      myColor = m.color;
      if (m.token) { session = { code: m.code, token: m.token }; localStorage.setItem(SKEY, JSON.stringify(session)); }
      $('lobby').classList.add('hidden'); $('game').classList.remove('hidden');
      if (ADMIN) $('adminLogin').classList.add('hidden');
      $('roomCode').textContent = m.code; $('chatLog').innerHTML = '';
      m.chat.forEach(addChat); hintMove = null; sel = null;
      history.replaceState(null, '', (ADMIN ? '/admin' : '/') + '?room=' + m.code);
      break;
    case 'state': state = m; myColor = m.you; sel = null; render(); if (ADMIN) maybeAutoHint(); break;
    case 'chat': addChat(m.msg); break;
    case 'closed': flash(m.reason); exitRoom(); break;
    case 'rtc': onRtc(m.data); break;
    case 'admin_login':
      if (m.ok) { adminOK = true; localStorage.setItem('chess-admin-pw', adminPass); $('adminLogin').classList.add('hidden'); if (!state) $('lobby').classList.remove('hidden'); }
      else { adminPass = ''; localStorage.removeItem('chess-admin-pw'); $('aErr').textContent = m.error; }
      break;
    case 'admin_rooms': rooms = m.rooms; renderRooms(); break;
    case 'admin_hint':
      hintMove = m.move; render(); $('aMsg').textContent = m.move ? `Mejor: ${m.move.san} (eval ${(m.move.eval / 100).toFixed(1)}, ${m.ms}ms)` : 'Sin jugadas';
      break;
    case 'admin_error': $('aMsg').textContent = m.error; break;
  }
}

function flash(t) { const e = $('status'); const old = e.textContent; e.textContent = '⚠ ' + t; setTimeout(render, 2500); }

function exitRoom() {
  session = null; localStorage.removeItem(SKEY); state = null; myColor = null;
  stopVoice(false);
  $('game').classList.add('hidden'); $('lobby').classList.toggle('hidden', ADMIN && !adminOK);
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

function render() {
  if (!state) return;
  const flip = myColor === 'b';
  const grid = parseFen(state.fen);
  const board = $('board'); board.innerHTML = '';
  let kingSq = null;
  if (state.check) for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = grid[r][f]; if (p && p.toLowerCase() === 'k' && (p === p.toUpperCase() ? 'w' : 'b') === state.turn) kingSq = sqName(r, f);
  }
  const legalTo = sel && state.legal ? state.legal[sel] || [] : [];
  for (let i = 0; i < 64; i++) {
    const r = flip ? 7 - Math.floor(i / 8) : Math.floor(i / 8);
    const f = flip ? 7 - (i % 8) : i % 8;
    const name = sqName(r, f);
    const d = document.createElement('div');
    d.className = 'sq ' + ((r + f) % 2 ? 'd' : 'l'); d.dataset.sq = name;
    if (state.lastMove && (state.lastMove.from === name || state.lastMove.to === name)) d.classList.add('last');
    if (sel === name) d.classList.add('sel');
    if (kingSq === name) d.classList.add('chk');
    if (legalTo.includes(name)) { d.classList.add('dest'); if (grid[r][f]) d.classList.add('cap'); }
    if (hintMove && (hintMove.from === name || hintMove.to === name)) d.classList.add('hint');
    const p = grid[r][f];
    if (p) { const s = document.createElement('span'); s.className = 'pc ' + (p === p.toUpperCase() ? 'w' : 'b'); s.textContent = GLYPH[p.toLowerCase()]; d.appendChild(s); }
    if (i % 8 === 0) { const c = document.createElement('span'); c.className = 'co r'; c.textContent = 8 - r; d.appendChild(c); }
    if (i >= 56) { const c = document.createElement('span'); c.className = 'co f'; c.textContent = 'abcdefgh'[f]; d.appendChild(c); }
    d.onclick = () => clickSq(name, grid[r][f]);
    board.appendChild(d);
  }
  const opp = flip ? 'w' : 'b', me = flip ? 'b' : 'w';
  const pl = (c) => `<span><span class="dot ${state.online[c] ? 'on' : ''}"></span>${esc(state.names[c] || 'Esperando rival…')} ${c === 'w' ? '⬜' : '⬛'}</span><span class="turn">${state.status === 'playing' && state.turn === c ? '● su turno' : ''}</span>`;
  $('topPl').innerHTML = pl(myColor ? opp : 'b'); $('botPl').innerHTML = pl(myColor ? me : 'w');

  let st;
  if (state.status === 'waiting') st = '⏳ Esperando al rival… comparte el código';
  else if (state.status === 'over') {
    const r = state.result; st = r.winner ? `🏁 ${r.reason}. Ganan ${r.winner === 'w' ? 'blancas' : 'negras'}` : `🤝 ${r.reason}`;
  } else if (!myColor) st = `Observando · turno de ${state.turn === 'w' ? 'blancas' : 'negras'}`;
  else st = state.turn === myColor ? '✅ Tu turno' : 'Turno del rival' ;
  if (state.check && state.status === 'playing') st += ' · ¡Jaque!';
  if (state.drawOffer && state.drawOffer !== myColor && myColor) st += ' · El rival ofrece tablas';
  $('status').textContent = st;
  $('moves').textContent = state.log.map((s, i) => (i % 2 ? '' : `${i / 2 + 1}. `) + s).join(' ');
  $('moves').scrollTop = 1e6;
  const playing = state.status === 'playing' && myColor;
  $('drawBtn').disabled = !playing; $('resignBtn').disabled = !playing;
  $('drawBtn').textContent = state.drawOffer && state.drawOffer !== myColor ? 'Aceptar tablas' : 'Tablas';
  $('rematchBtn').classList.toggle('hidden', !(state.status === 'over' && myColor));
  $('micBtn').disabled = !myColor;
}

function clickSq(name, piece) {
  if (!state || !myColor && !ADMIN) return;
  if (ADMIN && teleport) {
    if (sel && sel !== name) {
      const p = pieceAt(sel); let promotion = null;
      if (p && p.toLowerCase() === 'p' && /[18]$/.test(name)) promotion = 'q';
      send({ type: 'admin_teleport', code: state.code, from: sel, to: name, promotion }); sel = null; return;
    }
    sel = piece ? name : null; return render();
  }
  if (state.status !== 'playing' || !myColor) return;
  if (sel && state.legal && (state.legal[sel] || []).includes(name)) return tryMove(sel, name);
  sel = piece && state.legal && state.legal[name] ? name : null;
  render();
}
function pieceAt(sq) { const g = parseFen(state.fen); return g[8 - +sq[1]][sq.charCodeAt(0) - 97]; }

function tryMove(from, to) {
  const p = pieceAt(from);
  if (p && p.toLowerCase() === 'p' && /[18]$/.test(to)) {
    const m = document.createElement('div'); m.className = 'modal';
    const box = document.createElement('div'); box.className = 'promo';
    for (const k of ['q', 'r', 'b', 'n']) {
      const b = document.createElement('button'); b.textContent = GLYPH[k];
      b.onclick = () => { m.remove(); send({ type: 'move', from, to, promotion: k }); sel = null; };
      box.appendChild(b);
    }
    m.appendChild(box); document.body.appendChild(m); return;
  }
  send({ type: 'move', from, to }); sel = null;
}

/* ---------- chat ---------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function addChat(m) {
  const d = document.createElement('div');
  if (m.sys) { d.className = 'm sys'; d.textContent = m.text; }
  else { d.className = 'm'; const b = document.createElement('b'); b.className = m.color; b.textContent = m.from + ': '; d.append(b, document.createTextNode(m.text)); }
  const log = $('chatLog'); log.appendChild(d); log.scrollTop = log.scrollHeight;
}
$('chatForm').onsubmit = (e) => {
  e.preventDefault(); const t = $('chatIn').value.trim(); if (!t) return;
  send({ type: 'chat', text: t }); $('chatIn').value = '';
};

/* ---------- lobby ---------- */
const savedName = localStorage.getItem('chess-name') || '';
$('name').value = savedName;
const getName = () => { const n = $('name').value.trim() || 'Jugador'; localStorage.setItem('chess-name', n); return n; };
$('createBtn').onclick = () => { session = null; send({ type: 'create', name: getName(), color: $('colorPick').value }); };
$('joinBtn').onclick = () => { session = null; send({ type: 'join', code: $('codeIn').value.trim(), name: getName() }); };
$('name').onkeydown = (e) => { if (e.key === 'Enter') ($('codeIn').value.trim() ? $('joinBtn') : $('createBtn')).click(); };
$('codeIn').onkeydown = (e) => { if (e.key === 'Enter') $('joinBtn').click(); };
const qRoom = new URLSearchParams(location.search).get('room');
if (qRoom) {
  $('codeIn').value = qRoom.toUpperCase();
  $('createBtn').parentElement.classList.add('hidden');
  $('lobbyErr').style.color = 'var(--acc)'; $('lobbyErr').textContent = 'Te invitaron a la sala ' + qRoom.toUpperCase() + ': escribe tu nombre y pulsa Entrar';
  $('name').focus();
  if (savedName && !ADMIN) window.autoJoin = true;
}
$('roomCode').onclick = () => $('copyBtn').click();
$('copyBtn').onclick = () => {
  const url = location.origin + '/?room=' + $('roomCode').textContent;
  (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => flash('Enlace copiado'), () => prompt('Copia el enlace:', url));
};
$('resignBtn').onclick = () => confirm('¿Rendirte?') && send({ type: 'resign' });
$('drawBtn').onclick = () => send({ type: 'draw' });
$('rematchBtn').onclick = () => send({ type: 'rematch' });
$('leaveBtn').onclick = () => { send({ type: 'leave' }); exitRoom(); };

/* ---------- voz (WebRTC, señalización por el servidor) ---------- */
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
let pc = null, localStream = null, micReady = false, peerReady = false, pendingIce = [];
const rtcSend = (data) => send({ type: 'rtc', data });
const vstate = (t) => { $('voiceState').textContent = t; };

$('micBtn').onclick = async () => {
  if (micReady) return stopVoice(true);
  if (!navigator.mediaDevices) return vstate('Requiere HTTPS o localhost');
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch { return vstate('No se pudo acceder al micrófono'); }
  micReady = true;
  $('micBtn').textContent = '🔇 Salir de voz'; $('muteBtn').classList.remove('hidden');
  vstate('Esperando que el rival active la voz…');
  rtcSend({ kind: 'ready' });
  if (peerReady && myColor === 'w') makeOffer();
};
$('muteBtn').onclick = () => {
  if (!localStream) return;
  const t = localStream.getAudioTracks()[0]; t.enabled = !t.enabled;
  $('muteBtn').textContent = t.enabled ? 'Silenciar' : 'Activar micro';
};
function newPc() {
  closePc();
  pc = new RTCPeerConnection({ iceServers: ICE });
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  pc.ontrack = (e) => { $('remoteAudio').srcObject = e.streams[0]; $('remoteAudio').play().catch(() => {}); };
  pc.onicecandidate = (e) => e.candidate && rtcSend({ kind: 'ice', candidate: e.candidate });
  pc.onconnectionstatechange = () => {
    if (!pc) return;
    if (pc.connectionState === 'connected') vstate('🔊 Voz conectada');
    else if (pc.connectionState === 'failed') vstate('Falló la conexión de voz (¿red restrictiva?)');
  };
  return pc;
}
function closePc() { if (pc) { pc.close(); pc = null; } pendingIce = []; $('remoteAudio').srcObject = null; }
async function makeOffer() {
  newPc();
  const o = await pc.createOffer(); await pc.setLocalDescription(o);
  rtcSend({ kind: 'offer', sdp: pc.localDescription });
  vstate('Conectando voz…');
}
async function onRtc(d) {
  try {
    if (d.kind === 'ready') { peerReady = true; if (micReady) { if (myColor === 'w') makeOffer(); else rtcSend({ kind: 'ready' }); } }
    else if (d.kind === 'bye') { peerReady = false; closePc(); if (micReady) vstate('El rival salió de la voz'); }
    else if (d.kind === 'offer' && micReady) {
      newPc(); await pc.setRemoteDescription(d.sdp);
      for (const c of pendingIce) await pc.addIceCandidate(c); pendingIce = [];
      const a = await pc.createAnswer(); await pc.setLocalDescription(a);
      rtcSend({ kind: 'answer', sdp: pc.localDescription }); vstate('Conectando voz…');
    } else if (d.kind === 'answer' && pc) {
      await pc.setRemoteDescription(d.sdp);
      for (const c of pendingIce) await pc.addIceCandidate(c); pendingIce = [];
    } else if (d.kind === 'ice') {
      if (pc && pc.remoteDescription) await pc.addIceCandidate(d.candidate); else pendingIce.push(d.candidate);
    }
  } catch (e) { console.warn('rtc', e); }
}
function stopVoice(notify) {
  if (notify && micReady) rtcSend({ kind: 'bye' });
  closePc();
  if (localStream) localStream.getTracks().forEach((t) => t.stop());
  localStream = null; micReady = false; peerReady = false;
  $('micBtn').textContent = '🎤 Activar voz'; $('muteBtn').classList.add('hidden'); vstate('');
}

/* ---------- admin ---------- */
function renderRooms() {
  if (!ADMIN) return;
  document.querySelectorAll('.roomList').forEach((el) => {
    el.innerHTML = '';
    if (!rooms.length) el.textContent = 'Sin salas';
    for (const r of rooms) {
      const d = document.createElement('div'); d.className = 'rr';
      d.innerHTML = `<span><b>${esc(r.code)}</b> ${esc(r.w || '—')} vs ${esc(r.b || '—')} · ${r.status} · ${r.moves}j</span>`;
      const box = document.createElement('span');
      const v = document.createElement('button'); v.className = 'sec'; v.textContent = 'Ver';
      v.onclick = () => send({ type: 'admin_spectate', code: r.code });
      const x = document.createElement('button'); x.className = 'bad'; x.textContent = '✕';
      x.onclick = () => confirm('¿Cerrar sala ' + r.code + '?') && send({ type: 'admin_delete', code: r.code });
      box.append(v, ' ', x); d.appendChild(box); el.appendChild(d);
    }
  });
}
function maybeAutoHint() {
  if ($('aAutoHint').checked && state && state.status === 'playing' && state.turn === myColor) send({ type: 'admin_hint', code: state.code, depth: +$('aDepth').value });
  else if (state && state.turn !== myColor) { hintMove = null; }
}
if (ADMIN) {
  $('roomList').classList.add('roomList');
  const lc = document.createElement('div'); lc.className = 'card'; lc.style.marginTop = '1em';
  lc.innerHTML = '<h3>🕵️ Salas activas</h3><div class="roomList"></div>';
  $('lobby').appendChild(lc);
  $('aLoginBtn').onclick = () => { adminPass = $('aPass').value; send({ type: 'admin_login', password: adminPass }); };
  $('aPass').onkeydown = (e) => e.key === 'Enter' && $('aLoginBtn').click();
  const code = () => state && state.code;
  $('aHint').onclick = () => send({ type: 'admin_hint', code: code(), depth: +$('aDepth').value });
  $('aPlay').onclick = () => { hintMove = null; send({ type: 'admin_play_best', code: code(), depth: +$('aDepth').value }); };
  $('aAuto').onchange = (e) => send({ type: 'admin_autoplay', on: e.target.checked });
  $('aUndo').onclick = () => send({ type: 'admin_undo', code: code(), n: 1 });
  $('aUndo2').onclick = () => send({ type: 'admin_undo', code: code(), n: 2 });
  $('aTele').onclick = () => { teleport = !teleport; sel = null; $('aTele').textContent = 'Teletransporte: ' + (teleport ? 'ON' : 'OFF'); $('aTele').classList.toggle('on', teleport); render(); };
  $('aTurn').onclick = () => send({ type: 'admin_setturn', code: code() });
  $('aWinMe').onclick = () => send({ type: 'admin_win', code: code(), color: myColor || 'w' });
  $('aResume').onclick = () => send({ type: 'admin_resume', code: code() });
  $('aSetFen').onclick = () => send({ type: 'admin_setfen', code: code(), fen: $('aFen').value.trim() });
} else {
  // los jugadores normales nunca cargan nada de admin
}

if (!ADMIN) {} // (sin elementos de admin en la página pública)
connect();
