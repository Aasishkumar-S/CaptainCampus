import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Firestore } from 'firebase-admin/firestore';
import { staging } from '../config/pilot';

// A single, server-only short lease. Never accept usage estimates from a client.
// Both measured and projected consumption must be below the stop threshold.
const limits = {
  reads: 35000, writes: 14000, firestoreBytes: 751619276,
  connections: 70, databaseBytes: 700000000, downloads: 7000000000, outbound: 3500000000,
};
export type Usage = Record<keyof typeof limits, number>;
export interface PilotSnapshot {
  enabled: boolean;
  observedAt: number;
  expiresAt: number;
  usage: Usage;
  projected: Usage;
  pushes: number;
  permitPush?: boolean;
}

export function validWindow(sample: PilotSnapshot | undefined, now: number) {
  if (!sample || sample.enabled !== true || !Number.isSafeInteger(sample.observedAt) ||
      !Number.isSafeInteger(sample.expiresAt) || sample.observedAt > now ||
      now - sample.observedAt >= 120_000 || sample.expiresAt <= now ||
      sample.expiresAt > sample.observedAt + 120_000) return false;
  return (Object.keys(limits) as (keyof Usage)[]).every(k => {
    const used = sample.usage?.[k], projected = sample.projected?.[k];
    return Number.isFinite(used) && used >= 0 && Number.isFinite(projected) && projected >= used && projected < limits[k];
  });
}

export class PilotGate {
  private sample?: PilotSnapshot;
  private stopped = false;
  private warned = false;
  private requests = 0;
  private bytes = 0;
  private start = 0;
  private overCpu = 0;
  private overRam = 0;

  update(sample: PilotSnapshot | undefined, now: number) {
    if (!validWindow(sample, now)) return this.stop();
    if (!this.warned && sample && (Object.keys(limits) as (keyof Usage)[]).some(
      metric => sample.projected[metric] >= limits[metric] * 5 / 7)) {
      this.warned = true;
      console.warn('Pilot reached 50% of a quota. Review the remaining budget.');
    }
    this.sample = sample;
  }
  stop() { this.stopped = true; }
  active(now = Date.now()) {
    if (this.sample && !validWindow(this.sample, now)) this.stop();
    return !!this.sample && !this.stopped;
  }
  reserve(bytes: number, now = Date.now()) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) this.stop();
    if (!this.active(now)) return false;
    if (!this.start) this.start = now;
    // An absolute bound even if the operator continuously refreshes the sample.
    this.bytes += bytes;
    if (++this.requests > 600 || this.bytes >= 10_000_000 || now - this.start >= 30 * 60_000) this.stop();
    return this.active(now);
  }
  pressure(rss: number, cpuFraction: number, now: number) {
    this.overRam = rss >= 384 * 1024 ** 2 ? this.overRam || now : 0;
    this.overCpu = cpuFraction >= 0.08 ? this.overCpu || now : 0;
    if ((this.overRam && now - this.overRam >= 120_000) ||
        (this.overCpu && now - this.overCpu >= 300_000)) this.stop();
  }
}

const gate = new PilotGate();
export const pilotOpen = () => !staging || gate.active();
export const admitPilot = (bytes = 0) => !staging || gate.reserve(bytes);

export function monitorPilot(db: Firestore, onStop: () => void, onReady: () => void) {
  if (!staging) return () => {};
  const ref = db.doc('stagingControl/pilot');
  let started = false;
  let previous = process.cpuUsage(), last = performance.now(), checking = false, closed = false;
  const delay = monitorEventLoopDelay({ resolution: 100 });
  delay.enable();
  const halt = () => {
    if (closed) return;
    closed = true;
    gate.stop();
    clearInterval(timer);
    delay.disable();
    onStop();
    void ref.set({ enabled: false }, { merge: true }).catch(() => console.error('Pilot stop persistence failed'));
  };
  const poll = async () => {
    if (checking || closed) return;
    checking = true;
    try {
      const sample = (await ref.get()).data() as PilotSnapshot | undefined;
      if (closed) return;
      gate.update(sample, Date.now());
      if (!gate.active()) halt();
      else if (!started) { started = true; onReady(); }
    } catch { halt(); }
    finally { checking = false; }
  };
  const timer = setInterval(() => {
    const now = performance.now(), cpu = process.cpuUsage();
    gate.pressure(process.memoryUsage().rss,
      (cpu.user + cpu.system - previous.user - previous.system) / (1000 * (now - last)), Date.now());
    if (now - last > 30_000 || delay.max > 15e9 || !gate.active()) return halt();
    previous = cpu;
    last = now;
    delay.reset();
    void poll();
  }, 10_000);
  timer.unref();
  void poll();
  return () => { closed = true; clearInterval(timer); delay.disable(); };
}
