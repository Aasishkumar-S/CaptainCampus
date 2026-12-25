import { createAnnouncementSchema, updateAnnouncementSchema } from '../validation/announcementSchemas';
import { createBusSchema, updateBusSchema } from '../validation/busSchemas';
import { updateDriverSchema } from '../validation/driverSchemas';
import { stopSequenceEntrySchema, updateRouteSchema } from '../validation/routeSchemas';
import { updateStopSchema } from '../validation/stopSchemas';
import { dateTimeWithOffset } from '../validation/dateTime';

describe('validation update contracts', () => {
  it.each(['2026-12-20T12:00Z', '2026-12-20T12:00:00+0530', '2026-12-20T12:00:00+05:30'])('accepts existing datetime format %s without changing the value', (value) => {
    expect(dateTimeWithOffset.parse(value)).toBe(value);
  });

  it('rejects impossible dates and offsets', () => {
    expect(dateTimeWithOffset.safeParse('2026-02-30T12:00Z').success).toBe(false);
    expect(dateTimeWithOffset.safeParse('2026-12-20T12:00:00+99:99').success).toBe(false);
  });
  it('does not inject creation defaults into partial updates', () => {
    expect(updateBusSchema.parse({ capacity: 40 })).toEqual({ capacity: 40 });
    expect(updateDriverSchema.parse({ name: 'Synthetic Driver' })).toEqual({ name: 'Synthetic Driver' });
    expect(updateStopSchema.parse({ name: 'Synthetic Stop' })).toEqual({ name: 'Synthetic Stop' });
    expect(updateRouteSchema.parse({ routeName: 'Synthetic Route' })).toEqual({ routeName: 'Synthetic Route' });
    expect(updateAnnouncementSchema.parse({ title: 'Updated title' })).toEqual({ title: 'Updated title' });
    expect(updateAnnouncementSchema.parse({ affectedRouteIds: [], status: 'draft' })).toEqual({ affectedRouteIds: [], status: 'draft' });
  });

  it('preserves explicit nulls, false flags and creation defaults', () => {
    expect(updateBusSchema.parse({ driverId: null })).toEqual({ driverId: null });
    expect(createBusSchema.parse({ busNumber: 'B1', registrationNumber: 'BUS-01', capacity: 40 }).status).toBe('active');
    expect(createAnnouncementSchema.parse({ title: 'Synthetic title', message: 'Synthetic message', severity: 'info' })).toMatchObject({ affectedRouteIds: [], status: 'published' });
    const entries = [{ stopId: 'first', sequence: 1, isPickup: false }, { stopId: 'second', sequence: 2 }];
    expect(updateRouteSchema.parse({ stopSequence: entries })).toEqual({ stopSequence: entries });
    expect(stopSequenceEntrySchema.parse(entries[1])).toEqual({ ...entries[1], isPickup: true, isDropoff: true });
  });

  it('continues rejecting invalid states and duplicate announcement targets', () => {
    expect(updateBusSchema.safeParse({ status: 'invalid' }).success).toBe(false);
    expect(updateAnnouncementSchema.safeParse({ affectedRouteIds: ['route', 'route'] }).success).toBe(false);
    expect(updateRouteSchema.safeParse({ stopSequence: [{ stopId: 'a', sequence: 0 }, { stopId: 'b', sequence: 2 }] }).success).toBe(false);
  });
});
