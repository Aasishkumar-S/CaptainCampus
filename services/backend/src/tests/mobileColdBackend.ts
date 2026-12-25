import express from 'express';
import { AddressInfo } from 'node:net';
import { closeFirebaseApp } from '../config/firebase';
import { assertTestFirebaseEnvironment } from '../config/testFirebase';
import api from '../routes';
import { errorHandler } from '../middleware/errorHandler';

assertTestFirebaseEnvironment();
if (process.env.NODE_ENV !== 'test' || !process.send) throw new Error('Cold backend requires isolated IPC test environment');
const app = express(); app.use(express.json()); app.use('/api/v1', api); app.use(errorHandler);
const server = app.listen(0, '127.0.0.1', () => process.send!({ port: (server.address() as AddressInfo).port }));
process.once('message', message => {
  if (message === 'stop') server.close(() => { void closeFirebaseApp().finally(() => process.exit(0)); });
});
