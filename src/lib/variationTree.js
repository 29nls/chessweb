import { Chess } from 'chess.js';

/**
 * Move graph for the analysis board.
 *
 * nodes[0] is the start position. Every node keeps its children, so a line
 * played earlier is never lost: undoing only moves `pointer` back up, and
 * playing a different move there records a variation.
 *
 * Node ids are assignment order; `parent` links them into the graph and
 * `pathTo` walks that link chain back to the root.
 */

function makeNode(fen, san, parent) {
  return { fen, san, parent, children: [], cls: null };
}

export const START_FEN = new Chess().fen();

/** Fresh tree at `fen` (defaults to the initial position). */
export function emptyTree(fen = START_FEN) {
  const game = new Chess(fen);
  return { nodes: [makeNode(game.fen(), null, -1)], pointer: 0 };
}

/** Node ids root-to-leaf; one per ply, root excluded. */
export function pathTo(nodes, id) {
  const out = [];
  let cur = id;
  while (cur > 0) {
    out.unshift(cur);
    cur = nodes[cur].parent;
  }
  return out;
}

export function currentPath(tree) {
  return pathTo(tree.nodes, tree.pointer);
}

export function currentLine(tree) {
  return currentPath(tree).map((id) => tree.nodes[id].san);
}

/** Chess instance at the current position. */
export function gameAt(nodes, path) {
  const id = path.length ? path[path.length - 1] : 0;
  return new Chess(nodes[id].fen);
}

/** Copy-on-write clone: callers may append to a pushed node's children safely. */
export function cloneNodes(nodes) {
  return nodes.map((n) => ({ ...n, children: n.children.slice() }));
}

/** Resolve a SAN move at `node`, reusing the existing child when there is one. */
function childFor(nodes, node, san) {
  const game = new Chess(nodes[node].fen);
  let move;
  try {
    move = game.move(san, { sloppy: true });
  } catch (err) {
    return null; // chess.js throws on an illegal move instead of returning null
  }
  if (!move) return null;

  const found = nodes[node].children.find((c) => nodes[c].san === move.san);
  if (found !== undefined) return found;

  nodes.push(makeNode(game.fen(), move.san, node));
  const id = nodes.length - 1;
  nodes[node].children.push(id);
  return id;
}

/** Try SAN from a node; `null` when illegal. */
export function moveFrom(nodes, node, san) {
  const game = new Chess(nodes[node].fen);
  let move;
  try {
    move = game.move(san, { sloppy: true });
  } catch (err) {
    return null;
  }
  if (!move) return null;
  return { san: move.san, fen: game.fen(), from: move.from, to: move.to };
}

/** Materialize a PGN move list (plain SAN also works) into a tree. */
export function loadPgn(pgn) {
  const game = new Chess();
  game.loadPgn(pgn, { fen: true });
  let tree = emptyTree();
  game.history().forEach((san) => {
    const nodes = tree.nodes.map((n) => ({ ...n, children: n.children.slice() }));
    const id = childFor(nodes, tree.pointer, san);
    tree = id === null ? tree : { nodes, pointer: id };
  });
  return tree;
}

export { childFor };
