import { useState, useEffect, useRef } from 'react';
import { createEngine } from '../engine';

/**
 * Owns the Stockfish engine instance lifecycle: creation, connect,
 * cleanup, and page-unload handlers.
 *
 * Eval/classification logic lives in the consuming hook and is wired
 * through callback refs so this effect only re-runs when engineMode or
 * backendUrl change.
 *
 * @param {object} params
 * @param {string} params.engineMode - 'browser' | 'backend'
 * @param {string} params.backendUrl - backend URL (backend mode only)
 * @param {React.MutableRefObject<Function|null>} params.onOutputRef - ref to output handler
 * @param {React.MutableRefObject<Function|null>} params.onReadyRef - ref to ready handler
 */
export function useEngineLifecycle({ engineMode, backendUrl, onOutputRef, onReadyRef }) {
  const engineRef = useRef(null);
  const [engineReady, setEngineReady] = useState(false);
  const [engineError, setEngineError] = useState(null);

  useEffect(() => {
    const engine = createEngine(engineMode, backendUrl);
    engineRef.current = engine;

    const cleanupOutput = engine.onOutput((data) => {
      if (typeof onOutputRef?.current === 'function') {
        onOutputRef.current(data);
      }
    });

    engine.onConnect(() => {
      if (typeof onReadyRef?.current === 'function') {
        onReadyRef.current(engine);
      }
    });

    const cleanupEngine = () => {
      engine.sendCommand?.('stop');
      engine.sendCommand?.('ucinewgame');
      engine.disconnect?.();
    };
    window.addEventListener('beforeunload', cleanupEngine);
    window.addEventListener('pagehide', cleanupEngine);

    return () => {
      window.removeEventListener('beforeunload', cleanupEngine);
      window.removeEventListener('pagehide', cleanupEngine);
      cleanupOutput();
      engine.sendCommand?.('stop');
      engine.sendCommand?.('ucinewgame');
      engine.disconnect?.();
      engineRef.current = null;
      setEngineReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineMode, backendUrl]);

  return { engine: engineRef, engineReady, engineError, setEngineError, setEngineReady };
}