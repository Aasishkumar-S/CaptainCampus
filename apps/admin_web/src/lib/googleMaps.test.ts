import { describe, expect, it, vi } from 'vitest';
import { verifyGoogleMaps } from './googleMaps';

describe('Google Maps loader verification', () => {
  it('distinguishes absent configuration from successful initialization', async () => {
    const initialize = vi.fn(async () => {});
    expect(await verifyGoogleMaps(initialize, false)).toBe('missing');
    expect(initialize).not.toHaveBeenCalled();
    expect(await verifyGoogleMaps(initialize, true)).toBe('ready');
  });

  it('classifies recognized safe failure codes and never returns provider error text', async () => {
    const failure = (error: unknown) => verifyGoogleMaps(() => Promise.reject(error), true);
    expect(await failure({ code: 'InvalidKeyMapError', message: 'synthetic provider text' })).toBe('authentication');
    expect(await failure({ code: 'RefererNotAllowedMapError' })).toBe('restriction');
    expect(await failure(new TypeError('synthetic transport failure'))).toBe('network');
    expect(await failure(new Error('synthetic loader failure'))).toBe('unavailable');
  });
});
