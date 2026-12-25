export interface CampusSupport {
  privacyUrl: string | null;
  email: string | null;
  phone: string | null;
}

export interface TransitSettings {
  maxWalkingDistanceMeters: number;
  maxWaitingMinutes: number;
  staleGpsThresholdSeconds: number;
  arrivalAlertMinutes: number | null;
  simulationEnabled: boolean;
  campus: { stopId: string; name: string; latitude: number; longitude: number } | null;
  support?: CampusSupport;
}

export type PublicTransitSettings = Omit<TransitSettings, 'simulationEnabled' | 'support'>;

export interface TransitSettingsMetadata {
  storedFields: Array<keyof TransitSettings>;
  simulationEnvironment: boolean;
  storedCampusStopId: string | null;
}
