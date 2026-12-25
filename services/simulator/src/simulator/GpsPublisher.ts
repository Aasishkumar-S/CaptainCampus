export interface TelemetryPayload {
  busId: string;
  deviceId: string;
  latitude: number;
  longitude: number;
  speed: number;
  heading: number;
  accuracy: number;
  timestamp: number;
  source: 'simulator';
}

export class GpsPublisher {
  private readonly locationUrl: URL;

  constructor(apiUrl: string, private deviceToken: string) {
    const url = new URL(apiUrl);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash ||
        !['/api/v1', '/api/v1/'].includes(url.pathname)) {
      throw new Error('The GPS simulator requires a loopback /api/v1 backend.');
    }
    if (!deviceToken.trim()) throw new Error('A provisioned GPS device token is required.');
    this.locationUrl = new URL('telemetry/location', url.href.replace(/\/?$/, '/'));
  }

  async publishLocation(payload: TelemetryPayload): Promise<boolean> {
    try {
      const response = await fetch(this.locationUrl, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Token': this.deviceToken,
          'X-Device-Id': payload.deviceId,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        console.error(`[GpsPublisher] Telemetry rejected (HTTP ${response.status}).`);
        return false;
      }

      return true;
    } catch {
      console.error('[GpsPublisher] Could not reach the local telemetry endpoint.');
      return false;
    }
  }
}
