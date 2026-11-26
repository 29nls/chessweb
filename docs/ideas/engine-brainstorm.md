# Engine Architecture Brainstorm — ChessWeb

## Problem Statement

How might we make ChessWeb's engine layer (browser WASM + backend adapter + search tracking + UCI parsing) robust, testable, and uniform across modes — without breaking the existing Stockfish integration or analysis UX?

## Current Engine Snapshot

- **Facade:** `createEngine(mode, backendUrl)` returns `{ onConnect, sendCommand, onOutput, disconnect }`. Browser vs. backend.
- **Browser engine:** `createBrowserEngine()` factory. Owns Web Worker, UCI parsing, info throttling (~80ms), stop-ack Promise queue (500ms safety), search tracking.
- **Backend engine:** Socket.IO adapter. Uses shared `createSearchTracker`.
- **Search tracking:** Centralized `createSearchTracker()` (reserve/activate/finish/markStopped/reset).
- **UCI utils:** `isGoCommand`, `isPositionCommand`, `buildGoCommand` (clamped params).
- **Types:** `EngineScore`, `EngineInfo`, `EngineBestMove`, `EngineError`, `EngineOutput`, `Engine`.
- **Consumers:** `useChessEngine` (React hook), `useOnlineGame` (auto-move opponent), tests.

## Assumptions I'm Making

1. Browser WASM is the primary path; backend mode is secondary/optional.
2. Info throttling and stop-ack queue are load-bearing for main-thread responsiveness.
3. Search IDs are the contract for correlating output; consumers depend on them.
4. No new engine binary or NNUE changes; only plumbing/abstraction.
5. Tests must keep passing (browserEngine + engineFacade suites).

## Phase 1 — Divergent Variations

1. **Unify engine interface with `start()`/`stop()`**. Browser engine exposes `start`/`stop`; backend doesn't. Add `start()`/`stop()` to the facade contract (or rename to `connect`/`disconnect`) so consumers are mode-agnostic.
2. **Extract UCI parser module.** `handleLine` parsing (info/bestmove/uciok/readyok) is inline in browserEngine. Pull into a pure `parseUciLine(line)` returning structured events, testable without a worker.
3. **Pluggable output pipeline.** Throttling + flush are hardcoded. Make throttling an injectable policy (or a composable `ThrottledEmitter`) so tests can disable it.
4. **Engine as a service singleton pool.** Instead of one engine per `useChessEngine` mount, share a single browser engine instance across pages (ref-counted), reducing worker churn and memory.
5. **Command queue abstraction.** The Promise-based stop-ack queue is browser-specific. Extract a reusable `CommandQueue` that both modes can use; backend currently has no queue (relies on socket ordering).
6. **Stronger typing.** Convert engine modules to TypeScript (or at least stricter JSDoc) so `EngineOutput` narrowing is enforced at call sites.
7. **Engine health/restart.** Browser worker can die silently. Add heartbeat (`isready`/`readyok`) watchdog with auto-restart and re-emit of last settings.
8. **Move classification decoupling.** `calculateLoss`/`classifyMove` live in `MoveClassification.js` (UI layer). Move engine-side classification into the engine module returning `{ move, classification }`? Or keep as-is but make pure/testable.
9. **MultiPV-first API.** Instead of raw UCI, expose `analyze(fen, { depth, multiPv })` returning an async iterable of `EngineInfo` + final `EngineBestMove`.
10. **Worker pool / multi-engine.** Allow N parallel engines for simultaneous analysis (e.g., opening explorer). Currently single worker.

## Phase 2 — Converge

### Cluster A — "Harden & unify interface" (Variations 1, 2, 5, 7)
- **Value:** Mode-agnostic consumers, pure testable parser, reliability (heartbeat).
- **Feasibility:** Medium. Interface change ripples to useChessEngine/onConnect. Parser extraction is pure refactor (low risk). Queue extraction medium.
- **Hidden bets:** Renaming start/stop could break the facade contract tests; keep backwards compat.

### Cluster B — "Modernize API" (Variations 9, 6, 8)
- **Value:** Ergonomic analysis API, type safety.
- **Feasibility:** High effort; `analyze()` async iterable changes consumer patterns significantly.
- **Hidden bets:** May over-engineer; current consumers are simple.

### Cluster C — "Performance & scale" (Variations 4, 10, 3)
- **Value:** Less worker churn, parallel analysis.
- **Feasibility:** Medium-High. Shared instance needs ref-counting and lifecycle management; multi-engine complex.
- **Hidden bets:** Shared engine state (current position) must be carefully managed; not trivial.

## Stress-Test

| Direction | User Value | Feasibility | Differentiation |
|---|---|---|---|
| A (Harden/unify) | Medium-High (reliability) | Medium | Medium |
| B (Modernize API) | Medium (DX) | Low-Medium | Low (internal) |
| C (Perf/scale) | Medium (faster UX) | Medium | Medium |

## Hidden Assumptions to Validate

- **A:** Assumes the parser extraction won't change throttling semantics. (Test: identical info/bestmove ordering after refactor.)
- **A:** Heartbeat adds `isready` traffic; must not interfere with active search. (Gate on idle.)
- **B:** Assumes consumers want async-iterable; current `onOutput` callback model works fine. (May be premature.)
- **C:** Assumes shared engine is safe given position state. (Risk: two pages analyzing different positions clobber each other.)

## Recommended Direction

**Cluster A first, in three thin slices:**
1. Extract pure `parseUciLine` (and `emitInfo` shape) into `uciParser.js` with unit tests — zero behavior change.
2. Add `start()`/`stop()` to the backend facade (delegating to socket connect/disconnect) and document the unified contract; keep `onConnect`/`disconnect` as aliases.
3. Add a browser worker heartbeat watchdog (idle-only `isready` every 5s; restart on missing `readyok` within 2s) behind a flag, measured before enabling.

Defer B (modern API) and C (shared/pooled engines) until A lands and measurements exist.

## MVP Scope (first slice)

- Create `src/engine/uciParser.js` exporting `parseUciLine(line) -> { type, ... } | null`.
- Refactor `browserEngine.handleLine` to call it; keep throttling/flush logic unchanged.
- Add tests for `parseUciLine` (info, bestmove with ponder, uciok, readyok, unknown).
- Ensure `browserEngine.test.js` still passes.

## Not Doing (and Why)

- **No async-iterable `analyze()` API yet.** Current callback model works; premature abstraction.
- **No shared/pooled engine.** Position-state coupling risk; measure worker churn first.
- **No TS conversion of engine.** JSDoc + .d.ts sufficient; matches existing convention.
- **No multi-engine.** Out of scope; single worker covers current features.

## Open Questions

- Should `parseUciLine` also normalize mate scores to a common shape, or stay raw?
- Is the 500ms stop-ack timeout still appropriate, or should it be configurable?
- Does info throttling interact badly with move classification (which needs the final info before bestmove)? (Current flush handles it.)
- Should the backend adapter gain the same stop-ack queue for parity?

## Next Recommended Engineering Task

Extract `parseUciLine` into `src/engine/uciParser.js` with unit tests, refactor `browserEngine` to use it, and verify `browserEngine.test.js` + `engineFacade.test.js` still pass. Then add the browser heartbeat watchdog as an opt-in flag.