// Engine facade: picks backend (Socket.IO) or in-browser WASM Stockfish.
// Exposes one interface so App.js is engine-agnostic:
//   { onConnect(cb), sendCommand(cmd), onOutput(cb), disconnect() }
//
// Mode is chosen by REACT_APP_ENGINE_MODE:
//   'browser' (default) -> self-contained, no backend (works on Vercel)
//   'backend'           -> original Socket.IO + Node backend
import { io } from 'socket.io-client';
import { createBrowserEngine } from './browserEngine';
import { isGoCommand } from './uciUtil';
import { createSearchTracker } from './searchTracker';

export function createEngine(mode = 'browser', backendUrl) {
  if (mode === 'backend') {
    const socket = io(backendUrl);
    const outputListeners = new Set();
    const tracker = createSearchTracker();

    socket.on('stockfish_output', (d) =>
      outputListeners.forEach((l) => l({ ...d, searchId: d.searchId ?? tracker.currentSearchId }))
    );
    socket.on('stockfish_error', (e) =>
      outputListeners.forEach((l) => l({ type: 'error', message: e, searchId: tracker.currentSearchId }))
    );

    return {
      start() {
        if (!socket.connected) {
          socket.connect();
        }
      },
      stop() {
        if (tracker.isSearching && socket.connected) {
          socket.emit('command', 'stop');
          tracker.markStopped();
        }
        socket.disconnect();
        outputListeners.clear();
      },
      onConnect(cb) {
        socket.on('connect', cb);
      },
      sendCommand(cmd) {
        if (!socket.connected) return null;

        // Cancel any running search before starting a new one or switching positions.
        if (isGoCommand(cmd) && tracker.isSearching) {
          socket.emit('command', 'stop');
        }

        socket.emit('command', cmd);

        if (isGoCommand(cmd)) {
          const id = tracker.reserve();
          tracker.activate(id);
          return id;
        }

        if (cmd === 'stop' || cmd === 'ucinewgame') {
          tracker.markStopped();
        }

        return null;
      },
      onOutput(cb) {
        outputListeners.add(cb);
        return () => outputListeners.delete(cb);
      },
      disconnect() {
        this.stop();
      },
    };
  }

  const browserEngine = createBrowserEngine();
  return {
    start() {
      browserEngine.start();
    },
    stop() {
      browserEngine.stop();
    },
    onConnect(cb) {
      return browserEngine.onReady(cb);
    },
    sendCommand(cmd) {
      return browserEngine.sendCommand(cmd);
    },
    onOutput(cb) {
      return browserEngine.onOutput(cb);
    },
    disconnect() {
      browserEngine.stop();
    },
  };
}
