export interface SearchTracker {
  readonly counter: number;
  readonly currentSearchId: number | null;
  readonly isSearching: boolean;
  reserve(): number;
  activate(id: number): void;
  finish(): void;
  markStopped(): void;
  reset(): void;
}

export function createSearchTracker(): SearchTracker;
