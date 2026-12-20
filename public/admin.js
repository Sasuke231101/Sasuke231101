'use strict';
// Panel de administrador (solo se carga en /admin). El servidor valida cada comando.
const $a = (id) => document.getElementById(id);
const AKEY = 'chess-admin-token';
let rooms = [];
App.adminOK = false;

App.onOpen = () => {
  const t = localStorage.getItem(AKEY);
  if (t) App.send({ type: 'admin_auth', token: t });
};
const code = () => App.state && App.state.code;
const elo = () => { const v = +$a('aElo').value; return v >= 3200 ? 0 : v; };
$a('aElo').oninput = () => { $a('aEloTxt').textContent = elo() ? `~${elo()} ELO` : 'Máxima'; };

$a('aLoginBtn').onclick = () => { $a('aErr').textContent = ''; App.send({ type: 'admin_login', password: $a('aPass').value }); };
$a('aPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $a('aLoginBtn').click(); });

App.onMsg = (m) => {
  switch (m.type) {
    case 'admin_login':
      if (m.ok) {
        App.adminOK = true; if (m.token) localStorage.setItem(AKEY, m.token);
        $a('adminLogin').classList.add('hidden');
        if (!App.state) $a('lobby').classList.remove('hidden');
      } else { localStorage.removeItem(AKEY); $a('aErr').textContent = m.error || ''; }
      break;
    case 'admin_rooms': rooms = m.rooms; renderRooms(); break;
    case 'admin_hint':
      App.setHint(m); showEval(m.move);
      $a('aMsg').textContent = m.move ? `Mejor: ${m.move.san} (${m.move.engine === 'stockfish' ? 'Stockfish' : 'motor básico'}, ${m.ms} ms)` : 'Sin jugadas';
      break;
    case 'admin_error': $a('aMsg').textContent = '⚠ ' + m.error; break;
  }
};
App.onRender = () => {
  if (!$a('aAutoHint').checked) return;
  const s = App.state;
  if (s && s.status === 'playing' && s.turn === App.color) hint();
};
function showEval(mv) {
  if (!mv) return;
  App.setEval(mv.eval);
  const e = mv.eval, txt = e.kind === 'mate' ? `Mate en ${Math.abs(e.v)} (${e.v > 0 ? 'blancas' : 'negras'})` : `${e.v >= 0 ? '+' : ''}${(e.v / 100).toFixed(2)}`;
  $a('evalBox').textContent = 'Evaluación (blancas): ' + txt + (mv.pv && mv.pv.length ? ' · ' + mv.pv.slice(0, 4).join(' ') : '');
}
function renderRooms() {
  document.querySelectorAll('.roomList').forEach((el) => {
    el.textContent = ''; if (!rooms.length) el.textContent = 'Sin salas';
    for (const r of rooms) {
      const d = document.createElement('div'); d.className = 'rr';
      const sp = document.createElement('span');
      const b = document.createElement('b'); b.textContent = r.code;
      sp.append(b, ` ${r.w || '—'}${r.wOnline ? '' : '⚫'} vs ${r.b || '—'}${r.bOnline ? '' : '⚫'} · ${r.status} · ${r.moves}j · ${r.tc === 'none' ? 'sin reloj' : r.tc}`);
      const box = document.createElement('span');
      const v = document.createElement('button'); v.className = 'sec'; v.textContent = 'Ver';
      v.onclick = () => App.send({ type: 'admin_spectate', code: r.code });
      const x = document.createElement('button'); x.className = 'bad'; x.textContent = '✕';
      x.onclick = () => confirm('¿Cerrar la sala ' + r.code + '?') && App.send({ type: 'admin_delete', code: r.code });
      box.append(v, ' ', x); d.append(sp, box); el.appendChild(d);
    }
  });
}
let hintBusy = false;
function hint() {
  if (!code() || hintBusy) return; hintBusy = true; setTimeout(() => { hintBusy = false; }, 400);
  App.send({ type: 'admin_hint', code: code(), elo: elo() });
}
const playBest = () => { App.setHint(null); App.send({ type: 'admin_play_best', code: code(), elo: elo() }); };
const toggleTele = () => {
  App.teleport = !App.teleport; $a('aTele').firstChild.textContent = '✨ Teletransporte: ' + (App.teleport ? 'ON ' : 'OFF ');
  $a('aTele').classList.toggle('on', App.teleport);
};
$a('aHint').onclick = hint; $a('aPlay').onclick = playBest; $a('aTele').onclick = toggleTele;
const auto = () => App.send({ type: 'admin_autoplay', on: $a('aAuto').checked, elo: elo() });
$a('aAuto').onchange = auto; $a('aElo').onchange = () => $a('aAuto').checked && auto();
$a('aUndo').onclick = () => App.send({ type: 'admin_undo', code: code(), n: 1 });
$a('aUndo2').onclick = () => App.send({ type: 'admin_undo', code: code(), n: 2 });
$a('aTurn').onclick = () => App.send({ type: 'admin_setturn', code: code() });
$a('aWinMe').onclick = () => App.send({ type: 'admin_win', code: code(), color: App.color || 'w' });
$a('aResume').onclick = () => App.send({ type: 'admin_resume', code: code() });
$a('aSetFen').onclick = () => App.send({ type: 'admin_setfen', code: code(), fen: $a('aFen').value.trim() });
$a('aTimeMe').onclick = () => App.send({ type: 'admin_time', code: code(), color: App.color || 'w', delta: 30000 });
$a('aTimeOpp').onclick = () => App.send({ type: 'admin_time', code: code(), color: (App.color || 'w') === 'w' ? 'b' : 'w', delta: -30000 });
document.addEventListener('keydown', (e) => {
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.ctrlKey || e.metaKey || !App.state) return;
  const k = e.key.toLowerCase();
  if (k === 'h') hint(); else if (k === 'p') playBest(); else if (k === 'u') $a('aUndo').click(); else if (k === 't') toggleTele();
});
