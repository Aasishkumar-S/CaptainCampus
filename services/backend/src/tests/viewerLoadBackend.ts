import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { closeFirebaseApp, rtdb } from '../config/firebase';
import { assertTestFirebaseEnvironment } from '../config/testFirebase';
import api from '../routes';
import { errorHandler } from '../middleware/errorHandler';
import { defaultLimiter, locationIpLimiter } from '../middleware/rateLimiter';
import { startTransitLocationFeed, transitLocationMetrics } from '../utils/transitLocations';
import { attachTrackingSockets } from '../services/trackingSockets';

assertTestFirebaseEnvironment();
if (process.env.NODE_ENV !== 'test' || !process.send) throw new Error('Viewer load requires isolated IPC test environment');
const app = express(); app.use(express.json()); app.use('/api', defaultLimiter, locationIpLimiter); app.use('/api/v1', api); app.use(errorHandler);
const server = http.createServer(app);
const io = new Server(server);
const stopFeed = startTransitLocationFeed();
const stopSockets = attachTrackingSockets(io);
let peak = process.memoryUsage().rss;
const monitor = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 100);
server.listen(0, '127.0.0.1', () => process.send!({ ready: true, port: (server.address() as AddressInfo).port }));
process.on('message', message => {
  if (message === 'resetPeak') { peak = process.memoryUsage().rss; return; }
  if (message === 'metrics') {
    const bytes = (rtdb as unknown as { _delegate: { _repo: { stats_: { get(): Record<string, number> } } } })._delegate._repo.stats_.get();
    process.send!({ metrics: true, rss: process.memoryUsage().rss, peak, cpu: process.cpuUsage(), sockets: stopSockets.metrics(),
      transit: transitLocationMetrics(), rtdbSent: bytes.bytes_sent ?? 0, rtdbReceived: bytes.bytes_received ?? 0, pid: process.pid });
  }
  if (message === 'stop') {
    clearInterval(monitor); stopSockets(); stopFeed(); io.close(() => { void closeFirebaseApp().finally(() => process.exit(0)); });
  }
});
