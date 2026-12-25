import { TripStatus } from './trip';

export const reportPeriods = ['today', 'last7', 'month'] as const;
export type ReportPeriod = typeof reportPeriods[number];

export const reportTripStatuses = ['scheduled', 'in_progress', 'completed', 'cancelled', 'delayed', 'unknown'] as const;
export type ReportTripStatus = TripStatus | 'unknown';
export type TripTotals = Record<ReportTripStatus, number>;

export interface FleetSnapshot {
  registeredBuses: number;
  activeBuses: number;
  availableBuses: number;
  registeredRoutes: number;
  activeRoutes: number;
  registeredStops: number;
  registeredStudents: number;
  registeredGpsDevices: number;
  enabledGpsDevices: number;
  activeTrips: number;
  scheduledTrips: number;
  delayedTrips: number;
  telemetry: { eligible: number; fresh: number; stale: number; unavailable: number; simulated: number } | null;
}

export interface OperationalReport {
  snapshotId: string;
  generatedAt: string;
  period: { preset: ReportPeriod; timeZone: 'Asia/Kolkata'; startDate: string; endDate: string };
  fleet: FleetSnapshot;
  trips: TripTotals;
  byDate: Array<{ date: string; total: number; completed: number }>;
  byRoute: Array<{ routeLabel: string; total: number; completed: number }>;
}

type FleetCount = Exclude<keyof FleetSnapshot, 'telemetry'>;
export const reportFleetMetrics: ReadonlyArray<{ key: FleetCount; label: string; unit: string; definition: string }> = [
  { key: 'registeredBuses', label: 'Registered buses', unit: 'buses', definition: 'All bus records, regardless of status.' },
  { key: 'activeBuses', label: 'Active buses', unit: 'buses', definition: 'Buses marked active.' },
  { key: 'availableBuses', label: 'Buses in service', unit: 'buses', definition: 'Buses marked active or delayed.' },
  { key: 'registeredRoutes', label: 'Registered routes', unit: 'routes', definition: 'All route records.' },
  { key: 'activeRoutes', label: 'Active routes', unit: 'routes', definition: 'Routes marked active.' },
  { key: 'registeredStops', label: 'Registered stops', unit: 'stops', definition: 'All stop records.' },
  { key: 'registeredStudents', label: 'Registered students', unit: 'profiles', definition: 'User profiles with the student role.' },
  { key: 'registeredGpsDevices', label: 'Registered GPS devices', unit: 'devices', definition: 'All device registry records.' },
  { key: 'enabledGpsDevices', label: 'Enabled GPS devices', unit: 'devices', definition: 'Device records marked active.' },
  { key: 'activeTrips', label: 'Trips in progress now', unit: 'trips', definition: 'All trips currently marked in progress.' },
  { key: 'scheduledTrips', label: 'Trips waiting to start', unit: 'trips', definition: 'All trips currently marked scheduled.' },
  { key: 'delayedTrips', label: 'Trips marked delayed now', unit: 'trips', definition: 'All trips currently marked delayed.' },
];

export const reportTripLabels: Record<ReportTripStatus, string> = {
  scheduled: 'Scheduled', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled',
  delayed: 'Delayed', unknown: 'Unknown status',
};

export const unmeasuredReportMetrics = [
  { label: 'On-time performance', unit: '%', reason: 'Comparable scheduled and actual stop arrivals are unavailable.' },
  { label: 'Average passenger wait', unit: 'minutes', reason: 'Passenger waiting times are not measured.' },
  { label: 'Passenger journeys', unit: 'journeys', reason: 'Boardings and passenger journeys are not recorded.' },
] as const;
