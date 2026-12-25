import http from 'node:http';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { io, Socket } from 'socket.io-client';
import { closeFirebaseApp, auth, db } from '../config/firebase';
import { assertTestFirebaseEnvironment } from '../config/testFirebase';
import { attachTrackingSockets } from '../services/trackingSockets';

const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' ? describe : describe.skip;
integration('Viewer session revocation', () => {
  jest.setTimeout(30_000);
  it('disconnects a mirrored revoked session and rejects reconnect', async () => {
    assertTestFirebaseEnvironment();
    const uid = `socket-revocation-${randomUUID()}`;
    const email = `${uid}@example.test`, password = 'synthetic-local-password';
    await auth.createUser({ uid, email, password });
    await db.collection('users').doc(uid).set({ role: 'student', status: 'active' });
    const login = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    expect(login.ok).toBe(true);
    const token = (await login.json() as { idToken: string }).idToken;
    const server = http.createServer();
    const sockets = new Server(server);
    const stop = attachTrackingSockets(sockets);
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const connect = (): Socket => io(origin, { autoConnect: false, reconnection: false, transports: ['websocket'], auth: { token } });
    const first = connect(), second = connect();
    const event = (socket: Socket, name: string) => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Expected socket ${name}`)), 10_000);
      socket.once(name, () => { clearTimeout(timer); resolve(); });
    });
    try {
      const connected = event(first, 'connect'); first.connect(); await connected;
      const disconnected = event(first, 'disconnect');
      await db.collection('users').doc(uid).update({ sessionRevokedAt: Math.floor(Date.now() / 1000) });
      await disconnected;
      expect(first.connected).toBe(false);
      const rejected = event(second, 'connect_error'); second.connect(); await rejected;
      expect(second.connected).toBe(false);
    } finally {
      first.disconnect(); second.disconnect(); stop(); await new Promise<void>(resolve => sockets.close(() => resolve()));
      await closeFirebaseApp();
    }
  });
});
