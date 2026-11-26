import { useRef, useCallback } from 'react';
import { sanitizeChatText, sanitizeReaction } from '../lib/validation';

/**
 * Owns the Supabase Realtime channel lifecycle for an online game:
 * creation, subscription, presence tracking, and teardown.
 *
 * Game-specific logic is delegated to callbacks provided via `ctxRef.current`,
 * which the consuming hook keeps up to date during render (same pattern as
 * useEngineLifecycle). This keeps the effect/subscription stable while still
 * reading the latest handlers.
 *
 * ctxRef.current is expected to expose:
 *   playerIdRef, supabase (optional), and the refs/setters used below.
 */
export function useChannel({ supabase, ctxRef }) {
  const channelRef = useRef(null);
  const lobbyChannelRef = useRef(null);

  const updateLobbyPresence = useCallback(async (code, status, numPlayers) => {
    if (!lobbyChannelRef.current) return;
    try {
      await lobbyChannelRef.current.track({
        isHost: true,
        gameCode: code,
        status: status,
        players: numPlayers,
        joined_at: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('Failed to update lobby presence:', err);
    }
  }, []);

  const cleanup = useCallback(() => {
    if (channelRef.current) {
      supabase?.removeChannel(channelRef.current);
      channelRef.current = null;
    }
    if (lobbyChannelRef.current) {
      supabase?.removeChannel(lobbyChannelRef.current);
      lobbyChannelRef.current = null;
    }
    const ctx = ctxRef?.current || {};
    // Clear callback refs
    if (ctx.onMoveReceivedRef) ctx.onMoveReceivedRef.current = null;
    if (ctx.onGameStartRef) ctx.onGameStartRef.current = null;
    if (ctx.onStateRequestedRef) ctx.onStateRequestedRef.current = null;
    if (ctx.onSyncStateReceivedRef) ctx.onSyncStateReceivedRef.current = null;
    if (ctx.onTakebackRequestedRef) ctx.onTakebackRequestedRef.current = null;
    if (ctx.onTakebackRespondedRef) ctx.onTakebackRespondedRef.current = null;
    if (ctx.onDrawOfferedRef) ctx.onDrawOfferedRef.current = null;
    if (ctx.onDrawRespondedRef) ctx.onDrawRespondedRef.current = null;
    if (typeof ctx.clearChatRefs === 'function') ctx.clearChatRefs();
    if (typeof ctx.resetClockState === 'function') ctx.resetClockState();
  }, [supabase, ctxRef]);

  const subscribe = useCallback((code, color) => {
    if (!supabase) {
      const ctx = ctxRef?.current || {};
      if (typeof ctx.setError === 'function') ctx.setError('Supabase not configured. Check your .env file.');
      return;
    }

    cleanup();

    const ctx = ctxRef?.current || {};
    const playerIdRef = ctx.playerIdRef;

    if (color === 'white') {
      const lobbyChannel = supabase.channel('lobby:games');
      lobbyChannel.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          updateLobbyPresence(code, 'waiting', 1);
        }
      });
      lobbyChannelRef.current = lobbyChannel;
    }

    const channel = supabase.channel(`game:${code}`, {
      config: {
        broadcast: { self: false },
        presence: { key: playerIdRef?.current },
      },
    });

    channel.on('broadcast', { event: 'move' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current && ctx.onMoveReceivedRef?.current) {
        ctx.onMoveReceivedRef.current(payload);
      }
    });

    channel.on('broadcast', { event: 'resign' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current) {
        const winnerColor = payload.color === 'white' ? 'black' : 'white';
        if (typeof ctx.setGameResult === 'function') ctx.setGameResult({ winner: winnerColor, reason: `${payload.color} resigned` });
        if (typeof ctx.setGameStatus === 'function') ctx.setGameStatus('finished');
      }
    });

    channel.on('broadcast', { event: 'game_over' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current) {
        if (typeof ctx.setGameResult === 'function') ctx.setGameResult({ winner: payload.winner, reason: payload.reason });
        if (typeof ctx.setGameStatus === 'function') ctx.setGameStatus('finished');
      }
    });

    channel.on('broadcast', { event: 'chat_message' }, ({ payload }) => {
      if (payload?.playerId === playerIdRef?.current || !ctx.chatMessageRef?.current) return;
      const text = sanitizeChatText(payload.text);
      if (text) ctx.chatMessageRef.current(text, payload.color, payload.playerId);
    });

    channel.on('broadcast', { event: 'reaction' }, ({ payload }) => {
      if (payload?.playerId === playerIdRef?.current || !ctx.chatReactionRef?.current) return;
      const emoji = sanitizeReaction(payload.emoji);
      if (emoji) ctx.chatReactionRef.current(emoji, payload.color, payload.playerId);
    });

    channel.on('broadcast', { event: 'takeback_request' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current && ctx.onTakebackRequestedRef?.current) {
        ctx.onTakebackRequestedRef.current(payload.playerId);
      }
    });

    channel.on('broadcast', { event: 'takeback_response' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current && ctx.onTakebackRespondedRef?.current) {
        ctx.onTakebackRespondedRef.current(payload.accepted, payload.playerId);
      }
    });

    channel.on('broadcast', { event: 'clock_sync' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current && ctx.clockSyncRef?.current) {
        ctx.clockSyncRef.current(payload.whiteTime, payload.blackTime, payload.activeColor);
      }
    });

    channel.on('broadcast', { event: 'draw_offer' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current && ctx.onDrawOfferedRef?.current) {
        ctx.onDrawOfferedRef.current(payload.playerId);
      }
    });

    channel.on('broadcast', { event: 'draw_response' }, ({ payload }) => {
      if (payload.playerId !== playerIdRef?.current && ctx.onDrawRespondedRef?.current) {
        ctx.onDrawRespondedRef.current(payload.accepted, payload.playerId);
      }
    });

    channel.on('broadcast', { event: 'request_state' }, ({ payload }) => {
      if ((color === 'white' || color === 'black') && ctx.onStateRequestedRef?.current) {
        ctx.onStateRequestedRef.current(payload.spectatorId);
      }
    });

    channel.on('broadcast', { event: 'sync_state' }, ({ payload }) => {
      if (payload.targetId === playerIdRef?.current && ctx.onSyncStateReceivedRef?.current) {
        ctx.onSyncStateReceivedRef.current(payload.fen, payload.moves, payload.history);
      }
    });

    channel.on('presence', { event: 'sync' }, () => {
      const state = channel.presenceState();

      let pCount = 0;
      let sCount = 0;

      Object.values(state).forEach(presences => {
        if (presences.length > 0) {
          const p = presences[0];
          if (p.role === 'player') pCount++;
          if (p.role === 'spectator') sCount++;
        }
      });

      if (typeof ctx.setSpectatorCount === 'function') ctx.setSpectatorCount(sCount);
      if (typeof ctx.setOpponentConnected === 'function') ctx.setOpponentConnected(pCount >= 2);

      if (color === 'white') {
        updateLobbyPresence(code, pCount >= 2 ? 'playing' : 'waiting', pCount);
      }

      // Race condition detection
      let blackCount = 0;
      let whiteCount = 0;
      Object.values(state).forEach(presences => {
        presences.forEach(p => {
          if (p.role === 'player') {
            if (p.color === 'black') blackCount++;
            if (p.color === 'white') whiteCount++;
          }
        });
      });

      if (color === 'black' && blackCount > 1) {
        if (typeof ctx.setError === 'function') ctx.setError('Another player joined as Black at the same time. Please try again.');
        if (lobbyChannelRef.current) supabase.removeChannel(lobbyChannelRef.current);
        if (channelRef.current) supabase.removeChannel(channelRef.current);
        channelRef.current = null;
        lobbyChannelRef.current = null;
        if (typeof ctx.clearGameState === 'function') ctx.clearGameState();
        if (typeof ctx.setGameStatus === 'function') ctx.setGameStatus('idle');
        if (typeof ctx.setGameCode === 'function') ctx.setGameCode('');
        if (typeof ctx.setPlayerColor === 'function') ctx.setPlayerColor(null);
        if (typeof ctx.setOpponentConnected === 'function') ctx.setOpponentConnected(false);
        if (typeof ctx.setSpectatorCount === 'function') ctx.setSpectatorCount(0);
        return;
      }
      if (color === 'white' && whiteCount > 1) {
        if (typeof ctx.setError === 'function') ctx.setError('Another player created a game with the same code. Please try again.');
        if (lobbyChannelRef.current) supabase.removeChannel(lobbyChannelRef.current);
        if (channelRef.current) supabase.removeChannel(channelRef.current);
        channelRef.current = null;
        lobbyChannelRef.current = null;
        if (typeof ctx.clearGameState === 'function') ctx.clearGameState();
        if (typeof ctx.setGameStatus === 'function') ctx.setGameStatus('idle');
        if (typeof ctx.setGameCode === 'function') ctx.setGameCode('');
        if (typeof ctx.setPlayerColor === 'function') ctx.setPlayerColor(null);
        if (typeof ctx.setOpponentConnected === 'function') ctx.setOpponentConnected(false);
        if (typeof ctx.setSpectatorCount === 'function') ctx.setSpectatorCount(0);
        return;
      }

      if (pCount >= 2) {
        if (typeof ctx.setGameStatus === 'function') {
          ctx.setGameStatus(prev => {
            if (prev === 'waiting') {
              if (typeof ctx.saveGameState === 'function' && ctx.gameCode) ctx.saveGameState(ctx.gameCode, color, 'playing');
              if (ctx.onGameStartRef?.current) ctx.onGameStartRef.current();
              return 'playing';
            }
            return prev;
          });
        }
      }
    });

    channel.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.track({
          player_id: playerIdRef?.current,
          role: color === 'spectator' ? 'spectator' : 'player',
          color: color,
          joined_at: new Date().toISOString(),
        });

        if (color === 'spectator') {
          channel.send({
            type: 'broadcast',
            event: 'request_state',
            payload: { spectatorId: playerIdRef?.current, requesterId: playerIdRef?.current },
          });
        }
      }
    });

    channelRef.current = channel;
  }, [supabase, ctxRef, cleanup, updateLobbyPresence]);

  return { channelRef, lobbyChannelRef, subscribe, cleanup };
}