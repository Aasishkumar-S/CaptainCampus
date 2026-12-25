import 'dotenv/config';

import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { Server as SocketIOServer } from 'socket.io';

// Initialize Firebase Admin SDK
import { db } from './config/firebase';
import { secureRequest, staging, safetyRequest } from './config/pilot';
import { monitorPilot, pilotOpen } from './services/pilotControl';
import { pilotAccess } from './middleware/pilot';

import { requestLogger } from './middleware/requestLogger';
import { defaultLimiter, locationIpLimiter } from './middleware/rateLimiter';
import { AppError, errorHandler } from './middleware/errorHandler';
import apiRouter from './routes';
import { startTransitLocationFeed } from './utils/transitLocations';
import { attachTrackingSockets } from './services/trackingSockets';
import { startArrivalAlerts } from './services/arrivalAlerts';

const app = express();
const server = http.createServer(app);

// Configure Socket.IO
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';
const io = new SocketIOServer(server, {
  ...(staging ? { transports: ['websocket'] as ['websocket'],
    allowRequest: (req: http.IncomingMessage, cb: (reason: string | null, allowed: boolean) => void) =>
      cb(null, secureRequest(req) && pilotOpen()) } : {}),
  cors: {
    origin: corsOrigin.split(','),
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

const stopTransitFeed = staging ? () => {} : startTransitLocationFeed();
const stopSocketFeed = attachTrackingSockets(io);
const arrivalAlerts = staging ? undefined : startArrivalAlerts();
let stopPilotFeed: (() => void) | undefined;
const closePilot = () => {
  io.disconnectSockets(true);
  stopPilotFeed?.();
};
const stopMonitoring = monitorPilot(db, closePilot, () => {
  const stop = startTransitLocationFeed();
  const worker = startArrivalAlerts();
  stopPilotFeed = () => { worker.stop(); stop(); };
});
server.once('close', () => {
  stopMonitoring(); stopPilotFeed?.(); arrivalAlerts?.stop(); stopTransitFeed(); stopSocketFeed();
});

// Security and standard middlewares
app.use(helmet());
if (staging) app.use(pilotAccess);
app.use(
  cors({
    origin: corsOrigin.split(','),
    credentials: true,
  })
);
app.use(requestLogger);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Rate limiting on API routes
app.use('/api', (req, res, next) => {
  if (staging && safetyRequest(req.method, req.originalUrl.split('?')[0])) return next();
  return defaultLimiter(req, res, next);
}, locationIpLimiter);

// Mount main API v1 router
app.use('/api/v1', apiRouter);

// Central error handler
app.use((_req, _res, next) => next(new AppError('API endpoint not found', 404, 'ENDPOINT_NOT_FOUND')));
app.use(errorHandler);

// Global unhandled error handlers
process.on('uncaughtException', (err: Error) => {
  console.error('[FATAL] Uncaught Exception:', err);
  // Optional: Graceful shutdown or alerting
});

process.on('unhandledRejection', (reason: unknown) => {
  console.error('[FATAL] Unhandled Rejection:', reason);
});

// Start listening
const PORT = Number(process.env.PORT) || 4000;
server.listen(PORT, () => {
  const isEmulator = Boolean(
    process.env.FIREBASE_AUTH_EMULATOR_HOST ||
    process.env.FIREBASE_FIRESTORE_EMULATOR_HOST
  );
  console.log(`=======================================================`);
  console.log(` Captain Campus Backend API is running!`);
  console.log(` Port:            ${PORT}`);
  console.log(` Environment:     ${process.env.NODE_ENV || 'development'}`);
  console.log(` Emulator Mode:   ${isEmulator ? 'ENABLED' : 'DISABLED'}`);
  if (isEmulator) {
    console.log(` Auth Emulator:      ${process.env.FIREBASE_AUTH_EMULATOR_HOST}`);
    console.log(` Firestore Emulator: ${process.env.FIREBASE_FIRESTORE_EMULATOR_HOST}`);
    console.log(` RTDB Emulator:      ${process.env.FIREBASE_DATABASE_EMULATOR_HOST}`);
  }
  console.log(`=======================================================`);
});

export { app, server, io };
