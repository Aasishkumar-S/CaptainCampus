import '../../../../staging.dart';
import 'dart:async';
import 'dart:math';
import 'package:socket_io_client/socket_io_client.dart' as io;
import '../../../../core/network/api_client.dart';
import '../../../../core/network/transit_contract.dart';
import '../models/live_location_model.dart';

typedef FleetLocations = Map<String, LiveLocationModel>;

class FleetFrameState {
  const FleetFrameState(this.epoch, this.sequence, this.locations);
  final String epoch;
  final int sequence;
  final FleetLocations locations;
}

/// Null means a duplicate or earlier frame. A format exception requires resync.
FleetFrameState? applyFleetFrame(FleetFrameState? previous, dynamic raw) {
  final frame = transitObject(raw);
  final epoch = frame['epoch'];
  final sequence = frame['sequence'];
  final full = frame['full'];
  final values = frame['locations'];
  if (epoch is! String ||
      sequence is! int ||
      sequence < 1 ||
      full is! bool ||
      values is! Map) {
    throw const FormatException('Invalid fleet frame');
  }
  if (previous?.epoch == epoch && sequence <= previous!.sequence) return null;
  if (!full &&
      (previous == null ||
          previous.epoch != epoch ||
          sequence != previous.sequence + 1)) {
    throw const FormatException('Fleet frame gap');
  }
  final locations = <String, LiveLocationModel>{
    if (!full) ...previous!.locations,
  };
  for (final entry in values.entries) {
    final id = entry.key;
    if (id is! String || !RegExp(r'^[A-Za-z0-9_-]{1,256}$').hasMatch(id)) {
      throw const FormatException('Invalid fleet bus');
    }
    if (entry.value == null) {
      locations.remove(id);
    } else {
      final value = transitObject(entry.value);
      if (value['busId'] != id || value['isStale'] is! bool) {
        throw const FormatException('Invalid fleet location');
      }
      locations[id] = LiveLocationModel.fromJson(value, defaultBusId: id);
    }
  }
  return FleetFrameState(epoch, sequence, Map.unmodifiable(locations));
}

/// Subscription lifetime belongs to the UID-scoped Riverpod repository. No socket,
/// reconnection timer or previous user's snapshot survives cancellation.
Stream<FleetLocations> watchFleetLocations(ApiClient api) {
  late final StreamController<FleetLocations> controller;
  io.Socket? socket;
  Timer? reconnectTimer, fallbackTimer, watchdog;
  FleetFrameState? frame;
  bool disposed = false, terminal = false, snapshotPending = false;
  bool forceRefresh = false;
  int generation = 0, retryAttempt = 0, snapshotTicket = 0;
  DateTime? lastSnapshotAttempt;
  final random = Random();
  bool active() => !disposed && !terminal && api.viewerSessionActive;
  void closeSocket() {
    generation++;
    watchdog?.cancel();
    socket?.dispose();
    socket = null;
  }

  void clearProjection() {
    frame = null;
    snapshotTicket++;
    if (active()) controller.add({});
  }

  void deny() {
    terminal = true;
    frame = null;
    snapshotTicket++;
    closeSocket();
    reconnectTimer?.cancel();
    fallbackTimer?.cancel();
    if (!disposed) {
      controller.add({});
      controller.addError(ApiException(
          message: 'Live location access unavailable', statusCode: 403));
    }
  }

  Future<void> snapshot() async {
    if (!active() || frame != null || snapshotPending) return;
    final now = DateTime.now();
    if (lastSnapshotAttempt != null &&
        now.difference(lastSnapshotAttempt!) < const Duration(seconds: 30)) {
      return;
    }
    lastSnapshotAttempt = now;
    snapshotPending = true;
    final ticket = snapshotTicket;
    try {
      final data = transitObject(transitData(await api
          .get('/transit/locations')
          .timeout(const Duration(seconds: 12))));
      if (!active() || frame != null || ticket != snapshotTicket) return;
      controller.add(data.map((id, value) => MapEntry(id,
          LiveLocationModel.fromJson(transitObject(value), defaultBusId: id))));
    } on ApiException catch (error, stack) {
      if (!active() || ticket != snapshotTicket) return;
      if (error.statusCode == 401 || error.statusCode == 403) {
        deny();
      } else {
        controller.addError(error, stack);
      }
    } catch (error, stack) {
      if (active() && frame == null && ticket == snapshotTicket) {
        controller.addError(error, stack);
      }
    } finally {
      snapshotPending = false;
    }
  }

  late Future<void> Function() connect;
  void reconnect() {
    closeSocket();
    if (!active()) return;
    if (frame != null) clearProjection();
    unawaited(snapshot());
    reconnectTimer?.cancel();
    final seconds = min(60, 2 * (1 << min(retryAttempt++, 5)));
    reconnectTimer = Timer(
        Duration(seconds: seconds, milliseconds: random.nextInt(1000)),
        () => unawaited(connect()));
  }

  void armWatchdog() {
    watchdog?.cancel();
    watchdog = Timer(const Duration(seconds: 16), reconnect);
  }

  connect = () async {
    if (!active()) return;
    final ticket = ++generation;
    try {
      final token = await api.viewerToken(forceRefresh: forceRefresh);
      forceRefresh = false;
      if (!active() || ticket != generation) return;
      final endpoint = staging
          ? Uri.parse(stagingApi).origin.replaceFirst('https:', 'wss:')
          : Uri.parse(api.baseUrl).origin;
      final client = io.io(
          endpoint,
          io.OptionBuilder()
              .setTransports(['websocket'])
              .disableAutoConnect()
              .disableReconnection()
              .enableForceNew()
              .setTimeout(10000)
              .setAuth({'token': token})
              .build());
      socket = client;
      client.onConnect((_) {
        if (!active() || ticket != generation) return;
        frame = null;
        client.emit('subscribe:fleet');
        armWatchdog();
      });
      client.on('fleet:locations', (raw) {
        if (!active() || ticket != generation) return;
        try {
          final next = applyFleetFrame(frame, raw);
          if (next == null) return;
          frame = next;
          snapshotTicket++;
          retryAttempt = 0;
          armWatchdog();
          controller.add(next.locations);
        } catch (_) {
          clearProjection();
          client.emit('subscribe:fleet');
        }
      });
      client.onConnectError((error) {
        if (!active() || ticket != generation) return;
        if (error.toString().contains('Access denied')) {
          deny();
          return;
        }
        if (error.toString().contains('Authentication failed')) {
          forceRefresh = true;
        }
        reconnect();
      });
      client.onDisconnect((reason) {
        if (!active() || ticket != generation) return;
        if (reason == 'io server disconnect') forceRefresh = true;
        reconnect();
      });
      client.connect();
    } catch (_) {
      if (active() && ticket == generation) reconnect();
    }
  };
  void start() {
    unawaited(snapshot());
    unawaited(connect());
    fallbackTimer = Timer.periodic(
        const Duration(seconds: 30), (_) => unawaited(snapshot()));
  }

  void dispose() {
    disposed = true;
    closeSocket();
    reconnectTimer?.cancel();
    fallbackTimer?.cancel();
  }

  controller =
      StreamController<FleetLocations>(onListen: start, onCancel: dispose);
  return controller.stream;
}
