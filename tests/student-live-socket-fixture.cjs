// Local test transport only. This fixture deliberately uses synthetic credentials and no Firebase.
const http = require('node:http');
const { Server } = require('socket.io');
const server = http.createServer();
const io = new Server(server);
io.use((socket, next) => ['synthetic-initial', 'synthetic-refreshed'].includes(socket.handshake.auth.token) ? next() : next(new Error('Access denied')));
const point = (id, latitude) => ({ busId: id, latitude, longitude: 78, timestamp: Date.now(), source: 'phone_gps', isStale: false });
io.on('connection', socket => {
  const renewed = socket.handshake.auth.token === 'synthetic-refreshed';
  socket.once('subscribe:fleet', () => {
    const epoch = renewed ? 'renewed' : 'initial';
    socket.emit('fleet:locations', { epoch, sequence: 1, full: true, locations: renewed ? { 'bus-b': point('bus-b', 11) } : { 'bus-a': point('bus-a', 10) } });
    if (!renewed) {
      setTimeout(() => socket.emit('fleet:locations', { epoch, sequence: 2, full: false, locations: { 'bus-a': point('bus-a', 10.5) } }), 150);
      setTimeout(() => socket.disconnect(true), 450);
    }
  });
});
server.listen(0, '127.0.0.1', () => process.stdout.write(`${server.address().port}\n`));
