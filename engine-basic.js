'use strict';
// Motor sencillo (minimax + poda alfa-beta) para las pistas / jugadas automáticas del admin.
const { Chess } = require('chess.js');

const VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const CENTER = (r, f) => {
  const d = Math.max(Math.abs(r - 3.5), Math.abs(f - 3.5));
  return Math.round((3.5 - d) * 6);
};

function evaluate(g) {
  let s = 0;
  const b = g.board();
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = b[r][f];
    if (!p) continue;
    let v = VAL[p.type];
    if (p.type !== 'k') v += CENTER(r, f);
    if (p.type === 'p') v += (p.color === 'w' ? (6 - r) : (r - 1)) * 4; // avance de peones
    s += p.color === 'w' ? v : -v;
  }
  return s; // positivo = ventaja blancas
}

function order(moves) {
  return moves.sort((a, b) => score(b) - score(a));
  function score(m) {
    let x = 0;
    if (m.captured) x += 10 * VAL[m.captured] - VAL[m.piece];
    if (m.promotion) x += 800;
    if (m.san.includes('+')) x += 50;
    return x;
  }
}

function search(g, depth, alpha, beta) {
  if (g.isCheckmate()) return g.turn() === 'w' ? -100000 - depth : 100000 + depth;
  if (g.isDraw()) return 0;
  if (depth === 0) return evaluate(g);
  const moves = order(g.moves({ verbose: true }));
  if (g.turn() === 'w') {
    let best = -Infinity;
    for (const m of moves) {
      g.move(m); best = Math.max(best, search(g, depth - 1, alpha, beta)); g.undo();
      alpha = Math.max(alpha, best); if (alpha >= beta) break;
    }
    return best;
  }
  let best = Infinity;
  for (const m of moves) {
    g.move(m); best = Math.min(best, search(g, depth - 1, alpha, beta)); g.undo();
    beta = Math.min(beta, best); if (alpha >= beta) break;
  }
  return best;
}

function bestMove(chess, depth = 3) {
  const g = new Chess(chess.fen());
  const moves = order(g.moves({ verbose: true }));
  if (!moves.length) return null;
  const white = g.turn() === 'w';
  let best = null; let bestScore = white ? -Infinity : Infinity;
  for (const m of moves) {
    g.move(m);
    const sc = search(g, depth - 1, -Infinity, Infinity);
    g.undo();
    if (white ? sc > bestScore : sc < bestScore) { bestScore = sc; best = m; }
  }
  return { from: best.from, to: best.to, promotion: best.promotion || null, san: best.san, eval: bestScore };
}

module.exports = { bestMove };
