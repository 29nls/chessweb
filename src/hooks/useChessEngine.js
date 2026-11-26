import { useState, useEffect, useRef, useCallback } from 'react';
import { Chess } from 'chess.js';
import { isGoCommand } from '../engine/uciUtil';
import { calculateLoss, classifyMove } from '../MoveClassification';
import { clampEngineSettings } from '../lib/validation';
import { useEngineLifecycle } from './useEngineLifecycle';

export function normalizeEvaluationToWhite(score, turn) {
  return turn === 'b' ? { ...score, value: -score.value } : score;
}

/**
 * useChessEngine
 * Manages Stockfish initialization, evaluation, and move classification.
 * Engine instance lifecycle is delegated to useEngineLifecycle.
 */
export function useChessEngine({ threads, hashSize, fen, onBestMove, multiPv = 1 }) {
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [stockfishEval, setStockfishEval] = useState({ score: null, type: 'cp' });
  const [moveClassifications, setMoveClassifications] = useState([]);
  const [multiPvLines, setMultiPvLines] = useState([]);

  const engineMode = process.env.REACT_APP_ENGINE_MODE || 'browser';
  const backendUrl = process.env.REACT_APP_BACKEND_URL || 'http://localhost:3001';

  const evalBeforeRef = useRef(null);
  const pendingClassifyRef = useRef(false);
  const pendingSideRef = useRef(null);
  const pendingIsEngineRef = useRef(false);
  const stockfishEvalRef = useRef(stockfishEval);
  const fenRef = useRef(fen);
  const multiPvRef = useRef(multiPv);
  const onBestMoveRef = useRef(onBestMove);
  const currentSearchIdRef = useRef(null);

  const threadsRef = useRef(threads);
  const hashSizeRef = useRef(hashSize);
  const multiPvRefForConnect = useRef(multiPv);

  // Callback refs wired into useEngineLifecycle so the lifecycle effect
  // only re-runs when engineMode/backendUrl change.
  const onOutputRef = useRef(null);
  const onReadyRef = useRef(null);

  const lifecycle = useEngineLifecycle({ engineMode, backendUrl, onOutputRef, onReadyRef });
  const { engine, engineReady, engineError, setEngineError, setEngineReady } = lifecycle;

  // Keep refs synced
  useEffect(() => {
    stockfishEvalRef.current = stockfishEval;
    fenRef.current = fen;
    multiPvRef.current = multiPv;
  }, [stockfishEval, fen, multiPv]);

  useEffect(() => {
    onBestMoveRef.current = onBestMove;
  }, [onBestMove]);

  useEffect(() => {
    threadsRef.current = threads;
    hashSizeRef.current = hashSize;
    multiPvRefForConnect.current = multiPv;
  }, [threads, hashSize, multiPv]);

  const sendCommand = useCallback((command) => {
    if (typeof command === 'string') {
      const lower = command.toLowerCase();
      if (lower.startsWith('position') || isGoCommand(command)) {
        engine.current?.sendCommand?.('stop');
      }
    }

    let searchId;
    if (engine.current) {
      searchId = engine.current.sendCommand(command);
    }

    if (typeof command === 'string' && isGoCommand(command)) {
      currentSearchIdRef.current = searchId;
      setIsAnalyzing(true);
      setStockfishEval({ score: null, type: 'cp' });
      setMultiPvLines([]);
    }

    if (command === 'ucinewgame') {
      currentSearchIdRef.current = null;
      pendingClassifyRef.current = false;
      setIsAnalyzing(false);
    }
    if (command === 'stop') {
      pendingClassifyRef.current = false;
      setIsAnalyzing(false);
    }
  }, [engine]);

  // Separate effect: send setoption when settings change, no engine recreation.
  useEffect(() => {
    if (engine.current && engineReady) {
      sendCommand(`setoption name Threads value ${threads}`);
      sendCommand(`setoption name Hash value ${hashSize}`);
      sendCommand(`setoption name MultiPV value ${multiPv}`);
    }
  }, [threads, hashSize, multiPv, sendCommand, engineReady, engine]);

  // Output handler (large). Registered via ref so lifecycle effect stays stable.
  const handleOutput = useCallback((data) => {
    const isCurrentSearch =
      data.searchId == null || data.searchId === currentSearchIdRef.current;

    if (data.type === 'error') {
      setEngineError(data.message || 'Engine error');
      return;
    }

    if (data.type === 'info' && data.score) {
      if (!isCurrentSearch) return;

      const idx = (data.multipv || 1) - 1;
      const normalizedScore = normalizeEvaluationToWhite(data.score, fenRef.current.split(' ')[1]);
      const lineEval = {
        score: normalizedScore.value,
        type: data.score.type,
        depth: data.depth,
        pv: data.pv || [],
        nodes: data.nodes,
        nps: data.nps,
        tbhits: data.tbhits,
      };

      if (idx === 0) {
        setStockfishEval(lineEval);
      }

      setMultiPvLines((prev) => {
        const updated = [...prev];
        updated[idx] = lineEval;
        return updated;
      });

      if (pendingClassifyRef.current && isCurrentSearch) {
        let beforeScore = evalBeforeRef.current;
        let afterScore = data.score.value;

        const evalTurn = pendingSideRef.current;
        if (evalTurn === 'w') {
          afterScore = -afterScore;
        }

        if (data.score.type === 'mate') {
          beforeScore = beforeScore || 0;
          afterScore = afterScore > 0 ? 10000 : -10000;
        }

        const side = pendingSideRef.current;
        const isEngine = pendingIsEngineRef.current;
        const loss = calculateLoss(beforeScore, afterScore, side);
        const classification = classifyMove(loss, beforeScore, afterScore, isEngine);

        setMoveClassifications((prev) => [...prev, classification]);
        pendingClassifyRef.current = false;
        pendingIsEngineRef.current = false;
        pendingSideRef.current = null;
      }
    } else if (data.type === 'bestmove') {
      if (!isCurrentSearch) return;

      setIsAnalyzing(false);
      setMultiPvLines([]);
      const turn = fenRef.current.split(' ')[1];
      evalBeforeRef.current = stockfishEvalRef.current.score;
      pendingClassifyRef.current = true;
      pendingSideRef.current = turn;
      pendingIsEngineRef.current = true;

      const bestMoveCb = onBestMoveRef.current;
      if (bestMoveCb) {
        const gameCopy = new Chess(fenRef.current);
        try {
          const moveResult = gameCopy.move(data.move, { sloppy: true });
          if (moveResult) {
            bestMoveCb(gameCopy, moveResult);
          }
        } catch (err) {
          // Ignore invalid moves
        }
      }
    }
  }, [setEngineError]);

  const handleReady = useCallback((eng) => {
    setEngineReady(true);
    setEngineError(null);
    const safe = clampEngineSettings({
      threads: threadsRef.current,
      hashSize: hashSizeRef.current,
      multiPv: multiPvRefForConnect.current,
    });
    sendCommand('uci');
    sendCommand(`setoption name Threads value ${safe.threads}`);
    sendCommand(`setoption name Hash value ${safe.hashSize}`);
    sendCommand(`setoption name MultiPV value ${safe.multiPv}`);
    sendCommand('isready');
  }, [sendCommand, setEngineError, setEngineReady]);

  // Sync callback refs during render so lifecycle always calls latest.
  onOutputRef.current = handleOutput;
  onReadyRef.current = handleReady;

  // Reset current search id on unmount (lifecycle handles engine teardown).
  useEffect(() => {
    return () => {
      currentSearchIdRef.current = null;
    };
  }, []);

  const prepareClassification = useCallback((side) => {
    evalBeforeRef.current = stockfishEvalRef.current.score;
    pendingClassifyRef.current = true;
    pendingSideRef.current = side;
    pendingIsEngineRef.current = false;
  }, []);

  const cancelClassification = useCallback(() => {
    pendingClassifyRef.current = false;
  }, []);

  const resetEval = useCallback(() => {
    setStockfishEval({ score: null, type: 'cp' });
  }, []);

  const resetClassifications = useCallback(() => {
    setMoveClassifications([]);
  }, []);

  const sliceClassifications = useCallback((end) => {
    setMoveClassifications((prev) => prev.slice(0, end));
  }, []);

  const addClassification = useCallback((label) => {
    setMoveClassifications((prev) => [...prev, label]);
  }, []);

  return {
    engineReady,
    engineError,
    isAnalyzing,
    stockfishEval,
    moveClassifications,
    multiPvLines,
    sendCommand,
    prepareClassification,
    cancelClassification,
    resetEval,
    resetClassifications,
    sliceClassifications,
    addClassification,
    engineMode,
    backendUrl,
  };
}