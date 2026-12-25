import { staging, pilotMember } from '../config/pilot';
import { admitPilot, pilotOpen } from './pilotControl';
import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import type { LiveLocationWithStatus } from '@captain-campus/shared_types';
import { auth, db } from '../config/firebase';
import { COLLECTIONS } from '@captain-campus/shared_types';
import { getTransitLocations } from '../utils/transitLocations';

type Locations = Record<string, LiveLocationWithStatus>;
export type FleetFrame = { epoch: string; sequence: number; serverAt: number; full: boolean; locations: Record<string, LiveLocationWithStatus | null> };
const fleetRoom = 'tracking:fleet';
const maxSocketsPerUser = 3;
const maxPendingPerIp = 64;
const maxHandshakesPerMinute = 1200;

function eligible(snapshot: FirebaseFirestore.DocumentSnapshot): boolean {
  return snapshot.exists && (!staging || (snapshot.get('pilot') === true &&
    pilotMember(snapshot.id, snapshot.data(), snapshot.get('email')))) && ['student', 'admin', 'super_admin'].includes(snapshot.get('role')) &&
    (snapshot.get('status') ?? 'active') === 'active';
}

export function fleetDelta(previous: Locations, current: Locations): FleetFrame['locations'] {
  const changes: FleetFrame['locations'] = Object.create(null);
  for (const [id, location] of Object.entries(current)) {
    if (JSON.stringify(previous[id]) !== JSON.stringify(location)) changes[id] = location;
  }
  for (const id of Object.keys(previous)) if (!Object.prototype.hasOwnProperty.call(current, id)) changes[id] = null;
  return changes;
}

export function attachTrackingSockets(io: Server) {
  const metrics = { handshakes: 0, authChecks: 0, profileReads: 0, publications: 0, outboundBytes: 0 };
  const clients = new Map<string, { members: Set<Socket>; ready: Promise<boolean>; active: boolean; revokedAt: number; stop: () => void }>();
  const admission = new Map<string, { attempts: number; pending: number; until: number }>();
  const sessions = new WeakMap<Socket, { token: string; exp: number; authTime: number }>();
  const epoch = randomUUID();
  let sequence = 0;
  let previous: Locations = {};
  let lastFrame: FleetFrame | undefined;

  function acquireProfile(uid: string, socket: Socket) {
    let entry = clients.get(uid);
    if (!entry) {
      let resolveReady: (allowed: boolean) => void = () => {};
      const ready = new Promise<boolean>(resolve => { resolveReady = resolve; });
      entry = { members: new Set(), ready, active: false, revokedAt: 0, stop: () => {} };
      const watched = entry;
      clients.set(uid, watched);
      const changed = (allowed: boolean, revokedAt = 0) => {
        watched.revokedAt = revokedAt;
        watched.active = allowed; resolveReady(allowed);
        for (const member of watched.members) {
          const session = sessions.get(member);
          if (!allowed || (session && session.authTime <= revokedAt)) member.disconnect(true);
        }
      };
      watched.stop = db.collection(COLLECTIONS.USERS).doc(uid).onSnapshot(snapshot => {
        const revokedAt = snapshot.get('sessionRevokedAt');
        metrics.profileReads++; changed(eligible(snapshot), typeof revokedAt === 'number' ? revokedAt : 0);
      }, () => changed(false));
    }
    if (entry.members.size >= maxSocketsPerUser) throw new Error('Viewer limit reached');
    entry.members.add(socket);
    const watched = entry;
    let released = false;
    const release = () => {
      if (released) return; released = true;
      watched.members.delete(socket);
      if (!watched.members.size) { watched.stop(); if (clients.get(uid) === watched) clients.delete(uid); }
    };
    // Engine.IO closure also covers a connection abandoned before namespace admission.
    socket.conn.once('close', release); socket.once('disconnect', release);
    return { entry: watched, release };
  }

  io.use(async (socket, next) => {
    if (!admitPilot(16384)) return next(new Error('Pilot paused'));
    const ip = socket.handshake.address;
    const now = Date.now();
    for (const [key, value] of admission) if (!value.pending && value.until <= now) admission.delete(key);
    const limit = admission.get(ip) ?? { attempts: 0, pending: 0, until: now + 60_000 };
    if (limit.until <= now) { limit.attempts = 0; limit.until = now + 60_000; }
    if (limit.pending >= maxPendingPerIp || limit.attempts >= maxHandshakesPerMinute) return next(new Error('Try again later'));
    limit.attempts++; limit.pending++; admission.set(ip, limit); metrics.handshakes++;
    let release: (() => void) | undefined;
    try {
      const token = socket.handshake.auth?.token;
      delete socket.handshake.auth.token;
      if (typeof token !== 'string' || token.length > 8192) return next(new Error('Authentication required'));
      metrics.authChecks++;
      const decoded = await auth.verifyIdToken(token, true);
      if (staging && !pilotMember(decoded.uid, (await db.collection(COLLECTIONS.USERS).doc(decoded.uid).get()).data(), decoded.email))
        return next(new Error('Account is outside the pilot'));
      if (socket.conn.readyState !== 'open') return next(new Error('Connection closed'));
      const profile = acquireProfile(decoded.uid, socket); release = profile.release;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const permitted = await Promise.race([profile.entry.ready, new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 10_000); })]);
      clearTimeout(timer);
      if (!permitted || !profile.entry.active || decoded.auth_time <= profile.entry.revokedAt || socket.conn.readyState !== 'open') { release(); return next(new Error('Access denied')); }
      socket.data.uid = decoded.uid;
      sessions.set(socket, { token, exp: decoded.exp * 1000, authTime: decoded.auth_time });
      next();
    } catch { release?.(); next(new Error('Authentication failed')); }
    finally { limit.pending--; }
  });
  io.on('connection', socket => {
    const session = sessions.get(socket);
    if (!session) return socket.disconnect(true);
    const allowed = () => {
      const profile = clients.get(socket.data.uid);
      return Date.now() < session.exp && profile?.active === true && session.authTime > profile.revokedAt;
    };
    const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, session.exp - Date.now()));
    let checking = false;
    const revokeCheck = setInterval(async () => {
      if (checking) return;
      checking = true;
      try { metrics.authChecks++; await auth.verifyIdToken(session.token, true); if (!allowed()) socket.disconnect(true); }
      catch { socket.disconnect(true); } finally { checking = false; }
    }, 60_000);
    const countPacket = (packet: { data?: unknown }) => {
      if (typeof packet.data === 'string') metrics.outboundBytes += Buffer.byteLength(packet.data);
      else if (Buffer.isBuffer(packet.data)) metrics.outboundBytes += packet.data.length;
    };
    socket.conn.on('packetCreate', countPacket);
    socket.once('disconnect', () => { clearTimeout(expiry); clearInterval(revokeCheck); socket.conn.off('packetCreate', countPacket); sessions.delete(socket); });
    let subscribedAt = 0;
    socket.on('subscribe:fleet', () => {
      if (!allowed()) return socket.disconnect(true);
      if (Date.now() - subscribedAt < 1000) return;
      subscribedAt = Date.now();
      void socket.join(fleetRoom);
      if (lastFrame && Date.now() - lastFrame.serverAt <= 10_000) socket.emit('fleet:locations', { ...lastFrame, full: true, locations: previous });
      else lastFrame = undefined;
    });
    socket.on('unsubscribe:fleet', () => { void socket.leave(fleetRoom); });
    socket.on('subscribe:bus', (busId: unknown) => {
      if (!allowed()) return socket.disconnect(true);
      if (typeof busId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(busId) || socket.rooms.size >= 7) return;
      void socket.join(`bus:${busId}`);
    });
    socket.on('unsubscribe:bus', (busId: unknown) => { if (typeof busId === 'string') void socket.leave(`bus:${busId}`); });
  });
  let publishing = false;
  const timer = setInterval(async () => {
    if (!pilotOpen()) { io.disconnectSockets(true); return; }
    if (publishing) return;
    const rooms = [...io.sockets.adapter.rooms.keys()].filter(room => room.startsWith('bus:'));
    const fleet = io.sockets.adapter.rooms.has(fleetRoom);
    if (!fleet && !rooms.length) { lastFrame = undefined; previous = {}; return; }
    publishing = true;
    try {
      const current = await getTransitLocations().catch(() => ({} as Locations));
      const full = !lastFrame || sequence % 12 === 0;
      const frame: FleetFrame = { epoch, sequence: ++sequence, serverAt: Date.now(), full, locations: full ? current : fleetDelta(previous, current) };
      previous = current; lastFrame = frame; metrics.publications++;
      if (staging && !admitPilot(Buffer.byteLength(JSON.stringify(frame)) * io.sockets.sockets.size)) {
        io.disconnectSockets(true);
        return;
      }
      if (fleet) io.to(fleetRoom).emit('fleet:locations', frame);
      for (const room of rooms) { const busId = room.slice(4); io.to(room).emit('bus:location', { busId, location: current[busId] ?? null }); }
    } finally { publishing = false; }
  }, 5000);
  const stop = () => { clearInterval(timer); for (const entry of clients.values()) entry.stop(); clients.clear(); };
  return Object.assign(stop, { metrics: () => ({ ...metrics, connected: io.sockets.sockets.size, profileListeners: clients.size }) });
}
