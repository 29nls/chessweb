import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { supabase, historySupabase } from '../supabaseClient';
import { getHistoryOwnerId } from '../lib/gameHistoryAuth';
import { parseSupabaseError, logSupabaseError } from '../lib/supabaseErrors';
import { useGameClock } from './useGameClock';
import { useChat } from './useChat';
import { useChannel } from './useChannel';
import {
  generateCode,
  getPlayerId,
  saveGameState,
  clearGameState,
  getSavedGameState,
  TIME_CONTROL_PRESETS,
} from '../lib/onlineGameUtils';

async function callSlotRpc(functionName, params) {
  if (!historySupabase) return { unavailable: true };

  const ownerId = await getHistoryOwnerId();
  if (!ownerId) return { unavailable: true };

  return historySupabase.rpc(functionName, params);
}

// Re-export for backward compatibility
export { TIME_CONTROL_PRESETS };

// ─── Main hook ──────────────────────────────────────────

export function useOnlineGame() {
  // Core game state
  const [gameStatus, setGameStatus] = useState('idle');
  const [gameCode, setGameCode] = useState('');
  const [playerColor, setPlayerColor] = useState(null);
  const [opponentConnected, setOpponentConnected] = useState(false);
  const [gameResult, setGameResult] = useState(null);
  const [error, setError] = useState(null);
  const [spectatorCount, setSpectatorCount] = useState(0);

  // Shared infrastructure refs
  const playerIdRef = useRef(getPlayerId());

  // Game callback refs
  const onMoveReceivedRef = useRef(null);
  const onGameStartRef = useRef(null);
  const onStateRequestedRef = useRef(null);
  const onSyncStateReceivedRef = useRef(null);
  const onTakebackRequestedRef = useRef(null);
  const onTakebackRespondedRef = useRef(null);
  const onDrawOfferedRef = useRef(null);
  const onDrawRespondedRef = useRef(null);

  // Player color ref (used in clock callbacks and saveGameState)
  const playerColorRef = useRef(playerColor);
  useEffect(() => { playerColorRef.current = playerColor; }, [playerColor]);

  // Move sequence counter
  const moveSequenceRef = useRef(0);

  // ─── Context ref for useChannel ───────────────────────
  const ctxRef = useRef({});

  // ─── Channel lifecycle (useChannel) ───────────────────
  const { channelRef, subscribe, cleanup: channelCleanup } = useChannel({
    supabase,
    ctxRef,
  });

  // ─── Flag fall handler (wired to useGameClock) ────────
  const handleFlagFall = useCallback((loserColor) => {
    const winner = loserColor === 'white' ? 'black' : 'white';
    setGameResult({ winner, reason: 'Time forfeit' });
    setGameStatus('finished');
    if (channelRef.current) {
      channelRef.current.send({
        type: 'broadcast', event: 'game_over',
        payload: { winner, reason: 'Time forfeit', playerId: playerIdRef.current },
      });
    }
    if (gameCode) saveGameState(gameCode, playerColorRef.current, 'finished');
  }, [gameCode, channelRef]);

  // ─── Composed hooks ───────────────────────────────────
  const clock = useGameClock({
    channelRef,
    playerIdRef,
    playerColor,
    gameCode,
    onFlagFall: handleFlagFall,
  });

  const chat = useChat({
    channelRef,
    playerIdRef,
    playerColor,
  });

  // Extract stable identities from composed hooks
  const chatMessageRef = chat.onChatMessageRef;
  const chatReactionRef = chat.onReactionRef;
  const clockSyncRef = clock.onClockSyncRef;
  const clearChatRefs = chat.clearChatRefs;
  const resetClockState = clock.resetClockState;
  const setTimeControlFn = clock.setTimeControl;

  // ─── Cleanup ──────────────────────────────────────────
  const cleanup = channelCleanup;

  // ─── Keep ctxRef synced during render ─────────────────
  ctxRef.current = {
    playerIdRef,
    onMoveReceivedRef,
    onGameStartRef,
    onStateRequestedRef,
    onSyncStateReceivedRef,
    onTakebackRequestedRef,
    onTakebackRespondedRef,
    onDrawOfferedRef,
    onDrawRespondedRef,
    chatMessageRef,
    chatReactionRef,
    clockSyncRef,
    clearChatRefs,
    resetClockState,
    setSpectatorCount,
    setOpponentConnected,
    setError,
    setGameStatus,
    setGameCode,
    setPlayerColor,
    setGameResult,
    clearGameState,
    saveGameState,
    playerColorRef,
    gameCode,
  };

  // ─── Reconnect ────────────────────────────────────────
  useEffect(() => {
    const saved = getSavedGameState();
    if (saved && (saved.status === 'waiting' || saved.status === 'playing')) {
      setGameCode(saved.code);
      setPlayerColor(saved.color);
      setGameStatus(saved.status === 'playing' ? 'playing' : 'waiting');
      subscribe(saved.code, saved.color);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Game actions ─────────────────────────────────────

  const createGame = useCallback(async (timeMs) => {
    const code = generateCode();
    if (supabase) {
      try {
        const result = await callSlotRpc('claim_chess_game_slot', {
          p_game_code: code,
          p_color: 'white',
          p_time_control_ms: timeMs || 0,
        });
        if (result.unavailable) {
          setError('Supabase anonymous authentication is unavailable. Please try again later.');
          return false;
        }
        const { data, error: claimError } = result;
        const claim = Array.isArray(data) ? data[0] : data;
        if (claimError) {
          const parsed = parseSupabaseError(claimError);
          logSupabaseError('createGame.claimError', claimError);
          setError(parsed.friendly);
          return false;
        }
        if (!claim?.claimed) {
          setError('Could not reserve a game slot. The server may be busy, so please try again.');
          return false;
        }
      } catch (rawError) {
        const parsed = parseSupabaseError(rawError);
        logSupabaseError('createGame.catch', rawError);
        setError(parsed.friendly);
        return false;
      }
    }
    if (timeMs != null) {
      setTimeControlFn(timeMs);
    }
    setGameCode(code);
    setPlayerColor('white');
    setGameStatus('waiting');
    setGameResult(null);
    setError(null);
    saveGameState(code, 'white', 'waiting');
    subscribe(code, 'white');
    return code;
  }, [subscribe, setTimeControlFn]);

  const checkSlotAvailability = useCallback(async (code, desiredColor) => {
    if (!supabase) return true;
    try {
      const tempChannel = supabase.channel(`game:${code}`, {
        config: { presence: { key: 'checker_' + getPlayerId() } },
      });

      return new Promise((resolve) => {
        const timeout = setTimeout(() => { tempChannel.unsubscribe(); resolve(true); }, 5000);

        tempChannel.on('presence', { event: 'sync' }, () => {
          clearTimeout(timeout);
          const state = tempChannel.presenceState();
          tempChannel.unsubscribe();

          let blackTaken = false;
          Object.values(state).forEach(presences => {
            presences.forEach(p => {
              if (p.color === 'black' && p.role === 'player') blackTaken = true;
            });
          });

          resolve(desiredColor === 'black' ? !blackTaken : true);
        });

        tempChannel.subscribe();
      });
    } catch (err) {
      console.warn('useOnlineGame: Failed to check slot availability:', err);
      return true;
    }
  }, []);

  const joinGame = useCallback(async (code) => {
    const normalized = code.trim().toUpperCase();
    if (normalized.length !== 6) {
      setError('Code must be 6 characters');
      return false;
    }

    if (supabase) {
      try {
        const result = await callSlotRpc('claim_chess_game_slot', {
          p_game_code: normalized,
          p_color: 'black',
          p_time_control_ms: 0,
        });
        if (result.unavailable) {
          setError('Supabase anonymous authentication is unavailable. Please try again later.');
          return false;
        }
        const { data, error: claimError } = result;
        const claim = Array.isArray(data) ? data[0] : data;
        if (claimError) {
          const parsed = parseSupabaseError(claimError);
          logSupabaseError('joinGame.claimError', claimError);
          setError(parsed.friendly);
          return false;
        }
        if (!claim?.claimed) {
          setError('This game already has two players. Try spectating instead.');
          return false;
        }
        setTimeControlFn(claim.time_control_ms || 0);
      } catch (rawError) {
        const parsed = parseSupabaseError(rawError);
        logSupabaseError('joinGame.catch', rawError);
        setError(parsed.friendly);
        return false;
      }
    } else {
      const slotAvailable = await checkSlotAvailability(normalized, 'black');
      if (!slotAvailable) {
        setError('This game already has two players. Try spectating instead.');
        return false;
      }
    }

    setGameCode(normalized);
    setPlayerColor('black');
    setGameStatus('waiting');
    setGameResult(null);
    setError(null);
    saveGameState(normalized, 'black', 'waiting');
    subscribe(normalized, 'black');
    return true;
  }, [subscribe, checkSlotAvailability, setTimeControlFn]);

  const joinAsSpectator = useCallback((code) => {
    const normalized = code.trim().toUpperCase();
    if (normalized.length !== 6) {
      setError('Invalid Game Code');
      return false;
    }
    setGameCode(normalized);
    setPlayerColor('spectator');
    setGameStatus('playing');
    setGameResult(null);
    setError(null);
    saveGameState(normalized, 'spectator', 'playing');
    subscribe(normalized, 'spectator');
    return true;
  }, [subscribe]);

  const sendMove = useCallback((moveData, sequence) => {
    if (channelRef.current) {
      const payload = {
        ...moveData,
        playerId: playerIdRef.current,
        moveId: moveData.moveId || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        sequence: sequence != null ? sequence : (moveSequenceRef.current + 1),
      };

      channelRef.current.send({
        type: 'broadcast',
        event: 'move',
        payload,
      });

      moveSequenceRef.current = payload.sequence;
    }
  }, [channelRef]);

  const requestSyncState = useCallback(() => {
    if (!channelRef.current) return;
    if (playerColor === 'spectator') return;
    channelRef.current.send({
      type: 'broadcast',
      event: 'request_state',
      payload: { spectatorId: playerIdRef.current, requesterId: playerIdRef.current },
    });
  }, [playerColor, channelRef]);

  const sendSyncState = useCallback((targetId, fen, moves, history) => {
    if (channelRef.current) {
      channelRef.current.send({
        type: 'broadcast',
        event: 'sync_state',
        payload: { targetId, fen, moves, history },
      });
    }
  }, [channelRef]);

  const resign = useCallback(() => {
    if (channelRef.current && playerColor !== 'spectator') {
      channelRef.current.send({
        type: 'broadcast',
        event: 'resign',
        payload: { playerId: playerIdRef.current, color: playerColor },
      });
      const winnerColor = playerColor === 'white' ? 'black' : 'white';
      setGameResult({ winner: winnerColor, reason: 'You resigned' });
      setGameStatus('finished');
      if (gameCode) saveGameState(gameCode, playerColor, 'finished');
    }
  }, [playerColor, gameCode, channelRef]);

  const broadcastGameOver = useCallback((winner, reason) => {
    if (channelRef.current) {
      channelRef.current.send({
        type: 'broadcast',
        event: 'game_over',
        payload: { winner, reason, playerId: playerIdRef.current },
      });
    }
    setGameResult({ winner, reason });
    setGameStatus('finished');
    if (gameCode) saveGameState(gameCode, playerColor, 'finished');
  }, [gameCode, playerColor, channelRef]);

  const sendTakebackRequest = useCallback(() => {
    if (channelRef.current && playerColor !== 'spectator') {
      channelRef.current.send({
        type: 'broadcast',
        event: 'takeback_request',
        payload: { playerId: playerIdRef.current, color: playerColor },
      });
    }
  }, [playerColor, channelRef]);

  const sendTakebackResponse = useCallback((accepted) => {
    if (channelRef.current && playerColor !== 'spectator') {
      channelRef.current.send({
        type: 'broadcast',
        event: 'takeback_response',
        payload: { playerId: playerIdRef.current, accepted },
      });
      if (accepted && onTakebackRespondedRef.current) {
        onTakebackRespondedRef.current(true, playerIdRef.current);
      }
    }
  }, [playerColor, channelRef]);

  const offerDraw = useCallback(() => {
    if (channelRef.current && playerColor !== 'spectator') {
      channelRef.current.send({
        type: 'broadcast',
        event: 'draw_offer',
        payload: { playerId: playerIdRef.current, color: playerColor },
      });
    }
  }, [playerColor, channelRef]);

  const sendDrawResponse = useCallback((accepted) => {
    if (channelRef.current && playerColor !== 'spectator') {
      channelRef.current.send({
        type: 'broadcast',
        event: 'draw_response',
        payload: { playerId: playerIdRef.current, accepted },
      });
      if (accepted) {
        channelRef.current.send({
          type: 'broadcast',
          event: 'game_over',
          payload: { winner: 'draw', reason: 'Draw by agreement', playerId: playerIdRef.current },
        });
        setGameResult({ winner: 'draw', reason: 'Draw by agreement' });
        setGameStatus('finished');
        if (gameCode) saveGameState(gameCode, playerColor, 'finished');
      }
    }
  }, [gameCode, playerColor, channelRef]);

  const leaveGame = useCallback(async () => {
    if (supabase && gameCode && playerColor !== 'spectator') {
      try {
        await callSlotRpc('release_chess_game_slot', {
          p_game_code: gameCode,
        });
      } catch (err) {
        logSupabaseError('release_chess_game_slot', err);
      }
    }
    cleanup();
    clearGameState();
    setGameStatus('idle');
    setGameCode('');
    setPlayerColor(null);
    setOpponentConnected(false);
    setSpectatorCount(0);
    setGameResult(null);
    setError(null);
  }, [cleanup, gameCode, playerColor]);

  // ─── Callback registrations ───────────────────────────

  const registerOnMoveReceived = useCallback((cb) => { onMoveReceivedRef.current = cb; }, []);
  const registerOnGameStart = useCallback((cb) => { onGameStartRef.current = cb; }, []);
  const registerOnStateRequested = useCallback((cb) => { onStateRequestedRef.current = cb; }, []);
  const registerOnSyncStateReceived = useCallback((cb) => { onSyncStateReceivedRef.current = cb; }, []);
  const registerOnTakebackRequested = useCallback((cb) => { onTakebackRequestedRef.current = cb; }, []);
  const registerOnTakebackResponded = useCallback((cb) => { onTakebackRespondedRef.current = cb; }, []);
  const registerOnDrawOffered = useCallback((cb) => { onDrawOfferedRef.current = cb; }, []);
  const registerOnDrawResponded = useCallback((cb) => { onDrawRespondedRef.current = cb; }, []);

  // ─── Cleanup on unmount ───────────────────────────────

  useEffect(() => {
    return () => cleanup();
  }, [cleanup]);

  // ─── Memoized return object ───────────────────────────

  return useMemo(() => ({
    // State
    gameStatus,
    gameCode,
    playerColor,
    opponentConnected,
    spectatorCount,
    gameResult,
    error,

    // Clock state (delegated)
    timeControlMs: clock.timeControlMs,
    whiteTime: clock.whiteTime,
    blackTime: clock.blackTime,

    // Clock actions (delegated)
    startClock: clock.startClock,
    stopClock: clock.stopClock,
    sendClockSync: clock.sendClockSync,
    setTimeControl: clock.setTimeControl,
    setClockTimesFromSync: clock.setClockTimesFromSync,

    // Core game actions
    createGame,
    joinGame,
    joinAsSpectator,
    sendMove,
    sendSyncState,
    resign,
    broadcastGameOver,
    leaveGame,
    sendTakebackRequest,
    sendTakebackResponse,
    offerDraw,
    sendDrawResponse,

    // Chat actions (delegated)
    sendChatMessage: chat.sendChatMessage,
    sendReaction: chat.sendReaction,

    // Callback registrations
    onMoveReceived: registerOnMoveReceived,
    onGameStart: registerOnGameStart,
    onClockSync: clock.registerOnClockSync,
    onStateRequested: registerOnStateRequested,
    onSyncStateReceived: registerOnSyncStateReceived,
    requestSyncState,
    onTakebackRequested: registerOnTakebackRequested,
    onTakebackResponded: registerOnTakebackResponded,
    onDrawOffered: registerOnDrawOffered,
    onDrawResponded: registerOnDrawResponded,
    onChatMessage: chat.registerOnChatMessage,
    onReaction: chat.registerOnReaction,
  }), [
    gameStatus, gameCode, playerColor, opponentConnected,
    spectatorCount, gameResult, error,
    clock.timeControlMs, clock.whiteTime, clock.blackTime,
    clock.startClock, clock.stopClock, clock.sendClockSync,
    clock.setTimeControl, clock.setClockTimesFromSync,
    clock.registerOnClockSync,
    createGame, joinGame, joinAsSpectator, sendMove, sendSyncState, requestSyncState,
    resign, broadcastGameOver, leaveGame,
    sendTakebackRequest, sendTakebackResponse,
    offerDraw, sendDrawResponse,
    chat.sendChatMessage, chat.sendReaction,
    chat.registerOnChatMessage, chat.registerOnReaction,
    registerOnMoveReceived, registerOnGameStart,
    registerOnStateRequested, registerOnSyncStateReceived,
    registerOnTakebackRequested, registerOnTakebackResponded,
    registerOnDrawOffered, registerOnDrawResponded,
  ]);
}