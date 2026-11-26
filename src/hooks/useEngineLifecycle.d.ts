export interface UseEngineLifecycleParams {
  engineMode?: string;
  backendUrl?: string;
  onOutputRef?: { current: ((data: unknown) => void) | null };
  onReadyRef?: { current: ((engine: unknown) => void) | null };
}

export interface UseEngineLifecycleResult {
  engine: { current: unknown };
  engineReady: boolean;
  engineError: string | null;
  setEngineError: (value: string | null) => void;
  setEngineReady: (value: boolean) => void;
}

export function useEngineLifecycle(params: UseEngineLifecycleParams): UseEngineLifecycleResult;