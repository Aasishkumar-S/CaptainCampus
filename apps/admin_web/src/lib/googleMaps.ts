const key = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim();

export type MapsStatus = 'ready' | 'missing' | 'authentication' | 'restriction' | 'unavailable' | 'network';
export const mapsConfigured = key.length > 0;
export const mapsAuthFailureEvent = 'captain-campus-maps-auth-failure';
export const mapsStatusText: Record<MapsStatus, string> = {
  ready: 'Maps JavaScript initialized. Map rendering and external service access still require browser verification.',
  missing: 'The Maps browser integration is missing its configuration.',
  authentication: 'Google Maps reported an authentication or authorization failure. Check the configured key and authorized website.',
  restriction: 'Google Maps reported an API or website restriction.',
  unavailable: 'The Maps JavaScript library is unavailable.',
  network: 'Google Maps could not be reached or the loader timed out.',
};

class MapsLoadError extends Error {
  constructor(readonly status: Exclude<MapsStatus, 'ready'>) { super(mapsStatusText[status]); }
}

const restrictions = new Set(['RefererNotAllowedMapError', 'ApiTargetBlockedMapError', 'ApiNotActivatedMapError', 'OverQuotaMapError', 'REQUEST_DENIED', 'PERMISSION_DENIED']);
const authentication = new Set(['InvalidKeyMapError', 'ExpiredKeyMapError', 'MissingKeyMapError', 'DeletedApiProjectMapError', 'BillingNotEnabledMapError', 'UNAUTHENTICATED']);
export function mapsStatus(error: unknown): Exclude<MapsStatus, 'ready'> {
  if (error instanceof MapsLoadError) return error.status;
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  if (restrictions.has(code)) return 'restriction';
  if (authentication.has(code)) return 'authentication';
  if (error instanceof TypeError || code === 'UNAVAILABLE' || code === 'DEADLINE_EXCEEDED') return 'network';
  return 'unavailable';
}

type MapsWindow = Window & { gm_authFailure?: () => void };
let load: Promise<void> | undefined;
let authFailed = false;

export function loadGoogleMaps(): Promise<void> {
  if (!mapsConfigured) return Promise.reject(new MapsLoadError('missing'));
  if (authFailed) return Promise.reject(new MapsLoadError('authentication'));
  if (typeof window.google?.maps?.Map === 'function') return Promise.resolve();
  if (load) return load;
  load = new Promise<void>((resolve, reject) => {
    const browser = window as MapsWindow;
    const priorAuth = browser.gm_authFailure;
    const script = document.createElement('script');
    const finish = (error?: MapsLoadError) => {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      if (error) {
        script.remove();
        browser.gm_authFailure = priorAuth;
        reject(error);
      } else resolve();
    };
    const timer = setTimeout(() => finish(new MapsLoadError('network')), 10000);
    browser.gm_authFailure = () => {
      authFailed = true;
      window.dispatchEvent(new Event(mapsAuthFailureEvent));
      finish(new MapsLoadError('authentication'));
      priorAuth?.();
    };
    const query = new URLSearchParams({ key, libraries: 'places,geometry' });
    script.async = true;
    script.id = 'google-maps-script';
    script.src = `https://maps.googleapis.com/maps/api/js?${query}`;
    script.onerror = () => finish(new MapsLoadError('network'));
    script.onload = async () => {
      try {
        const maps = window.google?.maps as (typeof google.maps & { importLibrary?: (name: string) => Promise<unknown> }) | undefined;
        if (typeof maps?.Map !== 'function' && maps?.importLibrary) {
          await maps.importLibrary('maps');
        }
        finish(typeof window.google?.maps?.Map === 'function' ? undefined : new MapsLoadError('unavailable'));
      } catch (error) {
        finish(new MapsLoadError(mapsStatus(error)));
      }
    };
    document.head.appendChild(script);
  }).catch((error) => {
    load = undefined;
    throw error;
  });
  return load;
}

export async function verifyGoogleMaps(
  initialize: () => Promise<void> = loadGoogleMaps,
  configured = mapsConfigured,
): Promise<MapsStatus> {
  if (!configured) return 'missing';
  try {
    await initialize();
    return 'ready';
  } catch (error) {
    return mapsStatus(error);
  }
}
