# Architecture Brainstorm — ChessWeb

## Problem Statement

How might we evolve ChessWeb's frontend architecture so that engine analysis, online multiplayer, and puzzle modes share a coherent, testable, and reliable foundation — without a risky big-bang rewrite?

## Current Architecture Snapshot

- **App:** React 19 SPA, `react-router-dom` 7, route-level code splitting via `lazy()`.
- **Engine:** Facade `createEngine(mode, backendUrl)` (browser WASM Stockfish vs. backend Socket.IO). Interface: `{ onConnect, sendCommand, onOutput, disconnect }`.
- **State:** Mixed. `useState`/`useRef` heavy in `useChessEngine` (~300 lines) and `useOnlineGame` (~500 lines). `onlinePageReducer` covers board state only; game lifecycle lives in hook state.
- **Multiplayer:** Client-broadcast over Supabase Realtime (move, chat, clock, takeback, draw, resign). Slot claiming via Supabase RPC. No server-authoritative move validation.
- **Data:** Supabase (auth, realtime, RPC), `localStorage` (game state, history). `gameHistory` module + migration helpers.
- **Tests:** Jest + RTL + Playwright. Multiplayer E2E needs two browser contexts.

## Assumptions I'm Making

1. The dominant pain is **multiplayer desync / reliability** and **hook complexity**, not missing features.
2. Team is small; changes must be **incremental and reversible** (no big-bang rewrite).
3. No budget/time for a backend rewrite; Supabase (Postgres + RLS + Realtime) is the only server surface.
4. Performance targets (LCP ≤ 2.5s, CLS ≤ 0.10, TBT ≤ 300ms) remain binding.
5. Engine correctness (chess.js + Stockfish) must not regress.

## Phase 1 — Divergent Variations

1. **Modular hook decomposition.** Split `useChessEngine` into `useEngineLifecycle`, `useEngineEval`, `useMoveClassification`; split `useOnlineGame` into `useChannel`, `usePresence`, `useGameActions`. Keep patterns, shrink units.
2. **Reducer unification.** One reducer + context per feature (analysis game, online game) instead of useState soup. Explicit transitions, easier to test.
3. **Engine as a service.** Extract Stockfish into a standalone module with pub/sub (observer pattern) decoupled from React. Reusable across pages, testable without rendering.
4. **Feature-sliced modules.** Organize by feature (`features/analysis`, `features/online`, `features/puzzles`) each owning components/hooks/state/lib. Barrel exports define public API.
5. **Server-authoritative multiplayer.** Move game state to Postgres (moves table with sequence numbers, RLS). Client broadcasts intent; server validates & broadcasts committed state. Aligns with multiplayer reliability skill.
6. **Offline-first data layer.** IndexedDB + sync for game history and in-progress games. Enables offline play and reliable persistence.
7. **Game-mode plugin interface.** Common board component + engine consuming a `GameMode` adapter (analysis/online/puzzle/rush). Reduces duplication of board wiring.
8. **Gradual TypeScript.** Strict TS, branded IDs (`GameId`, `PlayerId`), discriminated unions for game status. Catches boundary bugs at compile time.

## Phase 2 — Converge

### Cluster A — "Refactor in place" (Variations 1, 4, 7)
- **Value:** Low risk, immediate maintainability win, unblocks testing.
- **Feasibility:** High. No new infra. Can be done file-by-file.
- **Differentiation:** Mostly internal; users see fewer bugs.
- **Hidden bets:** Refactoring alone won't fix multiplayer desync.

### Cluster B — "State machine + service layer" (Variations 2, 3, 8)
- **Value:** Testable transitions, decoupled engine, type safety.
- **Feasibility:** Medium. Reducer/service refactor touches many call sites; TS migration is gradual.
- **Differentiation:** Engine service enables reuse; branded types prevent ID mix-ups.
- **Hidden bets:** Effort may balloon; need strict scope discipline.

### Cluster C — "Authoritative multiplayer + offline-first" (Variations 5, 6)
- **Value:** Highest reliability payoff; aligns with multiplayer skill principles.
- **Feasibility:** High effort. Requires DB schema + RLS + migrations + client rewrite of move flow.
- **Differentiation:** Real product differentiator (no desync, reconnection recovery).
- **Hidden bets:** Latency of server round-trip for moves; need optimistic UI + reconciliation.

## Stress-Test (three criteria)

| Direction | User Value | Feasibility | Differentiation |
|---|---|---|---|
| A (Refactor in place) | Medium (fewer bugs) | High | Low |
| B (State machine + service) | Medium-High (testability) | Medium | Medium |
| C (Authoritative MP + offline) | High (reliability) | Low-Medium | High |

## Hidden Assumptions to Validate

- **A:** Assumes hook size is the bottleneck, not missing tests. (Test: does splitting reduce bug count?)
- **B:** Assumes a single reducer can model analysis + online + puzzle game state uniformly. (Risk: states diverge; may need separate reducers sharing a board primitive.)
- **C:** Assumes Supabase Realtime + Postgres can deliver move round-trips under ~100ms for acceptable UX. (Must measure before committing.)
- **All:** Assumes incremental migration is possible without breaking E2E. (Need feature flags / parallel paths.)

## Recommended Direction

**Start with Cluster A (refactor in place) as the foundation, then layer Cluster B's engine-as-a-service + reducer unification on the online game first, and defer Cluster C (authoritative multiplayer) to a dedicated milestone after measuring Supabase round-trip latency.**

Rationale: A makes B possible; B's engine service + online reducer directly address the two biggest complexity hotspots (`useChessEngine`, `useOnlineGame`) and improve testability; C is high-value but high-risk and should be gated on a latency measurement spike.

## MVP Scope (first slice)

- Extract `useEngineLifecycle` (init/connect/disconnect/cleanup) from `useChessEngine`. Keep eval + classification in `useChessEngine` consuming it.
- Extract `useChannel` (subscribe/cleanup) from `useOnlineGame`.
- Introduce `features/` folder skeleton (analysis, online, puzzles) with barrel exports; move one page at a time, no behavior change.
- Add a latency spike: measure Supabase RPC + broadcast round-trip for a move (logged, not shipped).
- **Tests:** existing Jest/Playwright must still pass after each slice (no regressions).

## Not Doing (and Why)

- **No global state library (Redux/Zustand) yet.** React context + useReducer suffices at current scale; adding a lib is premature.
- **No full TypeScript rewrite.** Gradual: new modules in TS, legacy stays JS until touched.
- **No backend engine.** Browser WASM is the default; backend mode stays optional.
- **No mobile app.** Web-first; responsive CSS covers mobile.
- **No authoritative multiplayer in this slice.** Gated on latency spike results.

## Open Questions

- Can `useEngineLifecycle` be shared between AnalysisPage and OnlinePage (engine used for opponent auto-move)?
- Should the online reducer absorb clock/chat state, or keep those in dedicated hooks?
- What's the measured Supabase move round-trip (p50/p95)? (Spike needed.)
- Is there appetite for a TS migration, or stay JS + JSDoc?

## Next Recommended Engineering Task

Run the latency spike (Supabase RPC + broadcast round-trip for a move) and, in parallel, extract `useEngineLifecycle` from `useChessEngine` behind existing tests. Report measurements before deciding on authoritative multiplayer.