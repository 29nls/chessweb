// Browser Stockfish (WebAssembly) engine — no backend required.
//
// Loads the WASM build from /stockfish/ (self-hosted in public/stockfish)
// as a Web Worker. It speaks plain UCI over postMessage, identical to the
// backend's stdout, so parsing/output mirrors backend/server.js. This lets
// ChessWeb run fully client-side (e.g. on Vercel) with zero backend.
//
// Uses the official nmrugg/stockfish.js "lite single" build: single-threaded
// (no SharedArrayBuffer / COOP-COEP headers) with the NNUE net EMBEDDED in
// the .wasm, so it works as a static deploy with no extra net file.
// The worker fetches its .wasm by swapping .js -> .wasm on its own path, so
// the two files MUST share the same basename.
//
// This module now exports a FACTORY (`createBrowserEngine`) so each caller
// gets an independent engine instance with its own worker, listeners, search
// tracking and command queue. A default singleton instance is still exported
// as `browserEngine` for backwards compatibility.

import { isGoCommand } from './uciUtil';
import { createSearchTracker } from './searchTracker';
import { parseUciLine } from './uciParser';

const STOP_ACK_TIMEOUT_MS = 500;
const INFO_THROTTLE_MS = 80;

export function createBrowserEngine(options = {}) {
  const heartbeatEnabled = !!options.heartbeat;
  const WORKER_URL = process.env.PUBLIC_URL
    ? `${process.env.PUBLIC_URL}/stockfish/stockfish-19-lite-single.js`
    : '/stockfish/stockfish-19-lite-single.js';

  let worker = null;
  let ready = false;
  let restartTimer = null;
  const outputListeners = new Set();
  const readyListeners = new Set();

  // ── Search request tracking ──────────────────────────────
  // Shared state machine (see searchTracker.js).
  const tracker = createSearchTracker();

  // ── Promise-based command queue for stop-ack ordering ────
  let executionChain = Promise.resolve();
  let stopAckResolver = null;
  let stopAckTimer = null;

  // ── Info throttling ──────────────────────────────────────
  let throttledInfo = null;
  let infoTimer = null;

  // ── Heartbeat watchdog (opt-in) ─────────────────────────
  let heartbeatTimer = null;
  let heartbeatPending = false;
  let heartbeatTimeout = null;

  function parse(raw) {
    if (!raw) return;
    const text = typeof raw === 'string' ? raw : String(raw?.data ?? '');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) handleLine(trimmed);
    }
  }

  function resolveStopAck() {
    if (stopAckTimer) {
      clearTimeout(stopAckTimer);
      stopAckTimer = null;
    }
    if (stopAckResolver) {
      stopAckResolver();
      stopAckResolver = null;
    }
  }

  function waitForStopAck() {
    return new Promise((resolve) => {
      stopAckResolver = resolve;
      stopAckTimer = setTimeout(() => {
        stopAckResolver = null;
        resolve();
      }, STOP_ACK_TIMEOUT_MS);
    });
  }

  function handleLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    const parsed = parseUciLine(trimmed);
    if (!parsed) return;

    if (parsed.type === 'info') {
      emitInfo({
        type: 'info',
        searchId: tracker.currentSearchId,
        raw: parsed.raw,
        score: parsed.score,
        pv: parsed.pv,
        depth: parsed.depth,
        nodes: parsed.nodes,
        nps: parsed.nps,
        tbhits: parsed.tbhits,
        multipv: parsed.multipv,
      });
    } else if (parsed.type === 'bestmove') {
      // Flush any pending throttled info so the final evaluation is delivered
      // before the bestmove is processed (critical for move classification).
      flushPendingInfo();
      emit({ type: 'bestmove', searchId: tracker.currentSearchId, move: parsed.move });

      // Mark the current search as finished and resolve any pending stop-ack.
      tracker.finish();
      resolveStopAck();
    } else if (parsed.type === 'uciok' || parsed.type === 'readyok') {
      if (parsed.type === 'readyok' && heartbeatPending) {
        heartbeatPending = false;
        if (heartbeatTimeout) { clearTimeout(heartbeatTimeout); heartbeatTimeout = null; }
        scheduleHeartbeat();
      }
      if (!ready) {
        ready = true;
        readyListeners.forEach((cb) => cb());
        if (heartbeatEnabled) scheduleHeartbeat();
      }
    }
  }

  function emit(data) {
    outputListeners.forEach((cb) => cb(data));
  }

  function emitInfo(infoData) {
    throttledInfo = infoData;

    if (!infoTimer) {
      // First info in a burst — emit immediately, then set throttle window
      emit(throttledInfo);
      infoTimer = setTimeout(() => {
        infoTimer = null;
        // If a newer info line arrived during throttle, emit it
        if (throttledInfo && throttledInfo !== infoData) {
          emit(throttledInfo);
        }
        throttledInfo = null;
      }, INFO_THROTTLE_MS);
    }
  }

  function flushPendingInfo() {
    if (infoTimer) {
      clearTimeout(infoTimer);
      infoTimer = null;
    }
    if (throttledInfo) {
      emit(throttledInfo);
      throttledInfo = null;
    }
  }

  function start() {
    if (worker) return;
    try {
      worker = new Worker(WORKER_URL);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[BrowserEngine] failed to load worker:', err.message);
      emit({ type: 'error', message: `Failed to load Stockfish worker: ${err.message}` });
      return;
    }
    worker.onmessage = (e) => parse(typeof e.data === 'string' ? e.data : e.data?.data);
    worker.onerror = (err) => {
      // eslint-disable-next-line no-console
      console.error('[BrowserEngine] worker error:', err.message);
      emit({ type: 'error', message: err.message });
    };
    worker.postMessage('uci');
  }

  function stop() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (stopAckTimer) {
      clearTimeout(stopAckTimer);
      stopAckTimer = null;
    }
    if (infoTimer) {
      clearTimeout(infoTimer);
      infoTimer = null;
      throttledInfo = null;
    }
    if (heartbeatTimer) { clearTimeout(heartbeatTimer); heartbeatTimer = null; }
    if (heartbeatTimeout) { clearTimeout(heartbeatTimeout); heartbeatTimeout = null; }
    heartbeatPending = false;
    ready = false;
    tracker.reset();
    // Reset the Promise chain so any pending commands are dropped.
    executionChain = Promise.resolve();
    // Resolve any pending stop-ack wait so the chain doesn't hang.
    resolveStopAck();
    // Clear all listeners to prevent stale callbacks on re-mount
    readyListeners.clear();
    outputListeners.clear();
    if (worker) {
      worker.terminate();
      worker = null;
    }
  }

  function sendCommand(command) {
    if (!worker) start();

    // If the worker failed to initialize, do not attempt to post.
    if (!worker) {
      emit({ type: 'error', message: 'Engine worker is not available' });
      return null;
    }

    let allocatedId = null;
    if (isGoCommand(command)) {
      allocatedId = tracker.reserve();
    }

    // Append an async task to the chain. The task will wait for any active
    // search to stop before posting commands that would change the position.
    executionChain = executionChain.then(async () => {
      const lower = command.toLowerCase();

      // If an explicit stop is sent, halt the worker and wait for bestmove.
      if (lower === 'stop') {
        if (tracker.isSearching) {
          worker.postMessage('stop');
          await waitForStopAck();
        }
        return;
      }

      // Commands that would start a new search or change the position must
      // wait for any running search to fully stop first.
      const needsCleanState = (lower.startsWith('position') || lower === 'ucinewgame' || isGoCommand(command)) && tracker.isSearching;
      if (needsCleanState) {
        worker.postMessage('stop');
        await waitForStopAck();
        if (!worker) return;
      }

      if (isGoCommand(command)) {
        tracker.activate(allocatedId);
      }

      if (!worker) return;

      try {
        worker.postMessage(command);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[BrowserEngine] failed to post command:', err.message);
        emit({ type: 'error', message: `Failed to send command: ${err.message}` });
      }
    }).catch((err) => {
      // Prevent a single failed command from breaking the entire queue.
      // eslint-disable-next-line no-console
      console.error('[BrowserEngine] command failed:', err.message);
    });

    return allocatedId;
  }

  function onOutput(cb) {
    outputListeners.add(cb);
    return () => outputListeners.delete(cb);
  }

  function onReady(cb) {
    if (ready) {
      cb();
      return () => {};
    }
    readyListeners.add(cb);
    start();
    return () => readyListeners.delete(cb);
  }

  function scheduleHeartbeat() {
    if (!heartbeatEnabled) return;
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null;
      if (!worker || !ready) return;
      if (tracker.isSearching) {
        // Defer while a search is running.
        scheduleHeartbeat();
        return;
      }
      try {
        heartbeatPending = true;
        worker.postMessage('isready');
      } catch (e) {
        heartbeatPending = false;
      }
      if (heartbeatTimeout) clearTimeout(heartbeatTimeout);
      heartbeatTimeout = setTimeout(() => {
        heartbeatTimeout = null;
        if (!heartbeatPending) return;
        // No readyok received — restart the worker.
        heartbeatPending = false;
        restartWorker();
      }, 2000);
    }, 5000);
  }

  function restartWorker() {
    if (!worker) return;
    try { worker.terminate(); } catch (e) { /* ignore */ }
    worker = null;
    ready = false;
    tracker.reset();
    executionChain = Promise.resolve();
    resolveStopAck();
    if (infoTimer) { clearTimeout(infoTimer); infoTimer = null; throttledInfo = null; }
    start();
  }

  return {
    start,
    stop,
    sendCommand,
    onOutput,
    onReady,
    searchTracker: tracker,
  };
}

// Backwards-compatible default singleton instance.
export const browserEngine = createBrowserEngine();
export default browserEngine;
