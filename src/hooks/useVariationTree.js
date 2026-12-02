import { useCallback, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import { toast } from 'react-toastify';
import { validateFen, validatePgn } from '../lib/validation';
import { emptyTree, START_FEN, childFor, pathTo, loadPgn, moveFrom, cloneNodes } from '../lib/variationTree';

/**
 * useVariationTree
 *
 * Board state for the analysis page as a move graph: the current line is a
 * path of node ids, not an index into one flat array.
 *
 * Surface matches useGameHistory so the page swaps over without a rewrite:
 *   fen, moves, moveHistory, historyPointer, game, lastMove,
 *   applyMove, pushHistory, undo, redo, jumpToMove, applyMoveSequence,
 *   reset, importFen, importPgn, setPositionOnEngine, setMoves
 *
 * Two behaviours differ on purpose:
 *   undo / redo / jumpToMove only move the pointer; they never drop moves.
 *   Playing from an earlier position records a variation, so the line you
 *   were on stays one click away.
 */
export function useVariationTree() {
  const [tree, setTree] = useState(() => emptyTree());

  const path = useMemo(() => pathTo(tree.nodes, tree.pointer), [tree]);
  const fen = tree.nodes[tree.pointer].fen;
  const moves = useMemo(() => path.map((id) => tree.nodes[id].san), [tree, path]);
  const moveHistory = useMemo(() => [tree.nodes[0].fen, ...path.map((id) => tree.nodes[id].fen)], [tree, path]);
  const historyPointer = path.length;
  const game = useMemo(() => new Chess(fen), [fen]);

  const lastMove = useMemo(() => {
    if (!path.length) return null;
    const leaf = tree.nodes[path[path.length - 1]];
    const probeSquares = moveFrom(tree.nodes, leaf.parent, leaf.san);
    return probeSquares ? { from: probeSquares.from, to: probeSquares.to } : null;
  }, [tree, path]);

  /** Play a SAN move from the current position (recording a variation when needed). */
  const applyMove = useCallback((moveResult) => {
    const san = typeof moveResult === 'string' ? moveResult : moveResult && moveResult.san;
    if (!san) return;
    setTree((prev) => {
      const nodes = cloneNodes(prev.nodes);
      const id = childFor(nodes, prev.pointer, san);
      return id === null ? prev : { nodes, pointer: id };
    });
  }, []);

  /** Snap back to an earlier node on the current line, keeping what came after. */
  const jumpToMove = useCallback((pointer) => {
    setTree((prev) => (prev.nodes[pointer] ? { nodes: prev.nodes, pointer } : prev));
  }, []);

  const undo = useCallback(() => jumpToMove(tree.nodes[tree.pointer].parent), [tree, jumpToMove]);

  const redo = useCallback(() => {
    const [first] = tree.nodes[tree.pointer].children;
    if (first !== undefined) jumpToMove(first);
  }, [tree, jumpToMove]);

  const reset = useCallback((sendCommand) => {
    setTree(emptyTree());
    if (typeof sendCommand === 'function') sendCommand(`position fen ${START_FEN}`);
  }, []);

  /** Re-exported for callers that used useGameHistory's helper directly. */
  const setPositionOnEngine = useCallback((sendCommand, newFen) => {
    if (typeof sendCommand !== 'function') return;
    sendCommand('ucinewgame');
    sendCommand(`position fen ${newFen}`);
  }, []);

  const importFen = useCallback((fenStr, sendCommand) => {
    const validation = validateFen(fenStr);
    if (!validation.valid) {
      toast.error(validation.error || 'Invalid FEN');
      throw new Error(validation.error || 'Invalid FEN');
    }
    setTree(emptyTree(validation.normalized));
    if (typeof sendCommand === 'function') sendCommand(`position fen ${validation.normalized}`);
    return validation.normalized;
  }, []);

  const importPgn = useCallback((pgnStr, sendCommand) => {
    const validation = validatePgn(pgnStr);
    if (!validation.valid) {
      toast.error(validation.error || 'Invalid PGN');
      throw new Error(validation.error || 'Invalid PGN');
    }
    const next = loadPgn(pgnStr);
    setTree(next);
    const newFen = next.nodes[next.pointer].fen;
    if (typeof sendCommand === 'function') sendCommand(`position fen ${newFen}`);
    return newFen;
  }, []);

  return { tree, fen, moves, moveHistory, historyPointer, game, lastMove, applyMove, jumpToMove, undo, redo, reset, importFen, importPgn, setPositionOnEngine };
}
