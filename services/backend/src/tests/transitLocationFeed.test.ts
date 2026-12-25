import { db, rtdb } from '../config/firebase';
import { cachedArrivalSnapshot, startTransitLocationFeed } from '../utils/transitLocations';

jest.mock('../config/firebase', () => ({
  db: { collection: jest.fn() },
  rtdb: { ref: jest.fn() },
}));
jest.mock('../services/driverTracking', () => ({
  startMobileProjectionFeed: () => jest.fn(),
  mergeMobileLocations: async (locations: unknown) => locations,
}));
jest.mock('../routes/settings', () => ({ getTransitSettings: jest.fn() }));

it('uses cloud-compatible full-document listeners for the shared arrival feed', async () => {
  const stop = jest.fn();
  const query = {
    select: jest.fn(() => { throw new Error('Firestore cannot listen to projected queries'); }),
    onSnapshot: jest.fn((receive) => { receive({ docs: [] }); return stop; }),
  };
  const settings = { onSnapshot: jest.fn((receive) => {
    receive({ get: (field: string) => field === 'campus.stopId' ? 'campus' : undefined });
    return stop;
  }) };
  (db.collection as jest.Mock).mockImplementation((name: string) =>
    name === 'settings' ? { doc: () => settings } : { where: () => query });
  const hardware = { on: jest.fn((_event, receive) => receive({ val: () => ({}) })), off: jest.fn() };
  const connection = { on: jest.fn((_event, receive) => receive({ val: () => true })), off: jest.fn() };
  (rtdb.ref as jest.Mock).mockImplementation((path: string) => path === '.info/connected' ? connection : hardware);

  const dispose = startTransitLocationFeed();
  try {
    expect(query.select).not.toHaveBeenCalled();
    expect(query.onSnapshot).toHaveBeenCalledTimes(2);
    expect(await cachedArrivalSnapshot()).toMatchObject({ trips: [], buses: [], settings: { campusStopId: 'campus' }, locations: {} });
  } finally {
    dispose();
  }
  expect(await cachedArrivalSnapshot()).toBeUndefined();
});
