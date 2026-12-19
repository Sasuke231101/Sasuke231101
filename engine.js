'use strict';
// Interfaz del motor: Stockfish en un proceso hijo, con motor básico de respaldo.
const { fork } = require('child_process');
const path = require('path');
const { Chess } = require('chess.js');
const basic = require('./engine-basic');

let worker = null, ready = false, seq = 0;
const pending = new Map();

function start() {
  try {
    worker = fork(path.join(__dirname, 'engine-worker.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  } catch { worker = null; return; }
  ready = false;
  worker.on('message', (m) => {
    if (m.ready) { ready = true; return; }
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id); clearTimeout(p.timer); p.resolve(m);
  });
  const die = () => {
    worker = null; ready = false;
    for (const [, p] of pending) { clearTimeout(p.timer); p.resolve(null); }
    pending.clear();
    setTimeout(start, 2000).unref();
  };
  worker.on('exit', die); worker.on('error', die);
}
start();

function fallback(fen, depth) {
  const b = basic.bestMove(new Chess(fen), Math.min(3, depth || 3));
  return b && { from: b.from, to: b.to, promotion: b.promotion, san: b.san, eval: { kind: 'cp', v: b.eval }, engine: 'basic' };
}

/** Devuelve {from,to,promotion,san,eval:{kind:'cp'|'mate',v} (perspectiva blancas),pv,engine} o null */
async function analyze(fen, { elo = 0, movetime = 1000 } = {}) {
  const g = new Chess(fen);
  if (g.isGameOver()) return null;
  if (!worker || !ready) return fallback(fen);
  const id = ++seq;
  const res = await new Promise((resolve) => {
    const timer = setTimeout(() => { pending.delete(id); resolve(null); if (worker) worker.kill(); }, movetime + 8000);
    pending.set(id, { resolve, timer });
    worker.send({ id, fen, movetime, elo: elo >= 1320 && elo < 3190 ? elo : 0 });
  });
  if (!res || !res.best || res.best === '(none)') return fallback(fen);
  const from = res.best.slice(0, 2), to = res.best.slice(2, 4), promotion = res.best[4] || null;
  let san;
  try { san = g.move({ from, to, promotion: promotion || undefined }).san; } catch { return fallback(fen); }
  let ev = res.score || { kind: 'cp', v: 0 };
  if (fen.split(' ')[1] === 'b') ev = { kind: ev.kind, v: -ev.v }; // a perspectiva de blancas
  return { from, to, promotion, san, eval: ev, pv: res.pv || [], engine: 'stockfish' };
}

module.exports = { analyze };
