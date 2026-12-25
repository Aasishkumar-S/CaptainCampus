import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { GpsPublisher } from './GpsPublisher';

test('rejects non-loopback destinations and missing device credentials', () => {
  assert.throws(() => new GpsPublisher('https://example.test/api/v1', 'fixture'), /loopback/);
  assert.throws(() => new GpsPublisher('http://127.0.0.1:4010/api/v1', ''), /provisioned/);
});

test('sends device-specific identity and does not forward credentials on redirect', async (t) => {
  const received: Array<{ path: string | undefined; device: unknown; tokenMatches: boolean }> = [];
  const server = createServer((req, res) => {
    received.push({ path: req.url, device: req.headers['x-device-id'], tokenMatches: req.headers['x-device-token'] === 'fixture-device-token' });
    req.resume();
    if (received.length === 1) res.writeHead(200).end();
    else res.writeHead(307, { Location: '/redirected' }).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const publisher = new GpsPublisher(`http://127.0.0.1:${address.port}/api/v1/`, 'fixture-device-token');
  const payload = { busId: 'fixture-bus', deviceId: 'fixture-device', latitude: 10, longitude: 78, timestamp: Date.now(), speed: 30, heading: 0, accuracy: 3, source: 'simulator' as const };
  assert.equal(await publisher.publishLocation(payload), true);
  assert.equal(await publisher.publishLocation(payload), false);
  assert.deepEqual(received, Array.from({ length: 2 }, () => ({
    path: '/api/v1/telemetry/location', device: 'fixture-device', tokenMatches: true,
  })));
});
