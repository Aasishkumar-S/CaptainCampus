import { useEffect, useState } from 'react';
import { loadGoogleMaps, mapsAuthFailureEvent, mapsStatus, mapsStatusText } from '@/lib/googleMaps';

export function useGoogleMaps() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const rejected = () => {
      setReady(false);
      setError(mapsStatusText.authentication);
    };
    window.addEventListener(mapsAuthFailureEvent, rejected);
    void loadGoogleMaps().then(() => {
      if (active) setReady(true);
    }).catch((failure: unknown) => {
      if (active) {
        const status = mapsStatus(failure);
        setError(status === 'missing' ? 'MISSING_KEY' : mapsStatusText[status]);
      }
    });
    return () => {
      active = false;
      window.removeEventListener(mapsAuthFailureEvent, rejected);
    };
  }, []);
  return { ready, error };
}
