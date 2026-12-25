import { pilot } from '../lib/pilot';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import type { ApiResponse } from '@captain-campus/shared_types';
import { useAuth } from './useAuth';
import { apiClient, ApiError } from '@/lib/api';
import { auth } from '@/lib/firebase';
import { applyFleetFrame, type FleetLocations, type FleetState } from '@/lib/fleetFrames';

export const fleetLocationsKey = ['fleet-locations'];
const fallbackMs = 30_000;
const silenceMs = 16_000;

export function useFleetLocations() {
  const { status, user } = useAuth();
  const uid = user?.uid;
  const cache = useQueryClient();
  const [live, setLive] = useState(false);
  const queryKey = [...fleetLocationsKey, uid];
  const query = useQuery({
    queryKey,
    enabled: status === 'authorized' && !!uid && !live,
    retry: false,
    refetchInterval: current => live || (current.state.error instanceof ApiError && [401, 403].includes(current.state.error.status)) ? false : fallbackMs,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () => {
      if (auth.currentUser?.uid !== uid) throw new Error('Session changed.');
      const { data } = await apiClient.get<ApiResponse<FleetLocations>>('/transit/locations');
      if (auth.currentUser?.uid !== uid || !data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Location data is unavailable.');
      return data;
    },
  });
  useEffect(() => {
    setLive(false);
    if (status !== 'authorized' || !uid) return;
    const scopedKey = [...fleetLocationsKey, uid];
    let stopped = false, attempt = 0, generation = 0;
    let socket: Socket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let frame: FleetState | null = null;
    let forceRefresh = false;
    const current = () => !stopped && auth.currentUser?.uid === uid;
    const clear = () => { frame = null; setLive(false); cache.setQueryData(scopedKey, {}); };
    const close = () => { generation++; clearTimeout(watchdog); socket?.removeAllListeners(); socket?.disconnect(); socket = undefined; };
    function reconnect() {
      close(); if (!current()) return;
      if (frame) clear(); else setLive(false);
      clearTimeout(retry);
      const ms = Math.min(60_000, 2000 * 2 ** Math.min(attempt++, 5));
      retry = setTimeout(() => void connect(), ms + Math.random() * 1000);
    }
    function armWatchdog() { clearTimeout(watchdog); watchdog = setTimeout(reconnect, silenceMs); }
    async function connect() {
      if (!current()) return;
      const ticket = ++generation;
      try {
        const token = await auth.currentUser!.getIdToken(forceRefresh);
        forceRefresh = false;
        if (!current() || ticket !== generation) return;
        const base = new URL(pilot?.api || import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000/api/v1', window.location.origin);
        const client = io(pilot?.socket ?? base.origin, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false, timeout: 10_000 });
        socket = client;
        client.on('connect', () => { if (!current() || ticket !== generation) return; frame = null; client.emit('subscribe:fleet'); armWatchdog(); });
        client.on('fleet:locations', (raw: unknown) => {
          if (!current() || ticket !== generation) return;
          const result = applyFleetFrame(frame, raw);
          if (!result) return;
          if (result.resync) { clear(); client.emit('subscribe:fleet'); return; }
          frame = result.state; attempt = 0; armWatchdog();
          void cache.cancelQueries({ queryKey: scopedKey, exact: true });
          cache.setQueryData(scopedKey, frame.locations); setLive(true);
        });
        client.on('connect_error', (error: Error) => {
          if (!current() || ticket !== generation) return;
          if (error.message === 'Access denied') { close(); clear(); return; }
          if (error.message === 'Authentication failed') forceRefresh = true;
          reconnect();
        });
        client.on('disconnect', reason => { if (ticket !== generation || !current()) return; if (reason === 'io server disconnect') forceRefresh = true; reconnect(); });
      } catch { if (current() && ticket === generation) reconnect(); }
    }
    void connect();
    return () => { stopped = true; clearTimeout(retry); close(); void cache.cancelQueries({ queryKey: scopedKey, exact: true }); cache.setQueryData(scopedKey, {}); };
  }, [status, uid, cache]);
  return query;
}
