'use strict';
// Proceso hijo: ejecuta Stockfish (wasm/asm) sin bloquear el servidor.
const sf = require('stockfish')();
let job = null; const queue = [];
let ready = false;

function post(c) { sf.postMessage(c); }
sf.onmessage = (l) => {
  l = typeof l === 'string' ? l : l && l.data;
  if (typeof l !== 'string') return;
  if (l === 'readyok' && !ready) { ready = true; process.send({ ready: true }); return; }
  if (!job) return;
  if (l.startsWith('info') && l.includes(' score ')) {
    const m = /score (cp|mate) (-?\d+)/.exec(l);
    if (m) job.score = { kind: m[1], v: +m[2] };
    const p = / pv (.+)$/.exec(l); if (p) job.pv = p[1].split(' ').filter((x) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(x)).slice(0, 6);
  } else if (l.startsWith('bestmove')) {
    const j = job; job = null;
    process.send({ id: j.id, best: l.split(' ')[1], score: j.score, pv: j.pv });
    next();
  }
};
function next() {
  if (job || !queue.length || !ready) return;
  job = queue.shift();
  if (job.elo) { post('setoption name UCI_LimitStrength value true'); post('setoption name UCI_Elo value ' + job.elo); }
  else post('setoption name UCI_LimitStrength value false');
  post('ucinewgame');
  post('position fen ' + job.fen);
  post(`go movetime ${job.movetime}` + (job.depth ? ` depth ${job.depth}` : ''));
}
process.on('message', (m) => { queue.push(m); next(); });
post('uci'); post('isready');
