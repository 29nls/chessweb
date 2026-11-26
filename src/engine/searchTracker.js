// Shared search-tracking state for Stockfish engine instances.
//
// Both the browser WASM engine and the Socket.IO backend engine need to
// correlate UCI `go` commands with the output they produce via a monotonic
// search ID and an `isSearching` flag. Centralising this state machine here
// keeps the two implementations in sync and makes it testable in isolation.
//
// A tracker is per-engine-instance: never share one across engines.

/**
 * Create a fresh search tracker.
 *
 * Search IDs are allocated in two phases so that a queued command can reserve
 * an ID synchronously (and return it to the caller) while only activating it
 * once the command actually reaches the worker/socket:
 *   - reserve()   -> returns the next monotonic ID (counter++)
 *   - activate(id) -> marks that ID as the current search and sets isSearching
 *
 * finish() / markStopped() clear the searching flag; reset() clears everything.
 */
export function createSearchTracker() {
  let counter = 0;
  let currentSearchId = null;
  let isSearching = false;

  return {
    get counter() {
      return counter;
    },
    get currentSearchId() {
      return currentSearchId;
    },
    get isSearching() {
      return isSearching;
    },
    reserve() {
      return ++counter;
    },
    activate(id) {
      currentSearchId = id;
      isSearching = true;
    },
    // Called when a search completes (bestmove received).
    finish() {
      isSearching = false;
    },
    // Called for an explicit stop / ucinewgame / teardown.
    markStopped() {
      isSearching = false;
    },
    reset() {
      isSearching = false;
      currentSearchId = null;
    },
  };
}
