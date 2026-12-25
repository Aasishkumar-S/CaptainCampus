import { readStudentXlsx } from './readStudentXlsx';
import { OperationalReport, StudentDirectoryItem } from '@captain-campus/shared_types';
import { operationalPdf } from '../utils/operationalPdf';
import { exportStudentXlsx, studentXlsx } from '../utils/studentXlsx';

const report: OperationalReport = {
  snapshotId: 'synthetic-snapshot', generatedAt: '2026-12-12T00:00:00.000Z',
  period: { preset: 'today', timeZone: 'Asia/Kolkata', startDate: '2026-12-12', endDate: '2026-12-12' },
  fleet: {
    registeredBuses: 5, activeBuses: 4, availableBuses: 4, registeredRoutes: 110, activeRoutes: 2,
    registeredStops: 12, registeredStudents: 80, registeredGpsDevices: 4, enabledGpsDevices: 3,
    activeTrips: 1, scheduledTrips: 1, delayedTrips: 0, telemetry: null,
  },
  trips: { scheduled: 1, in_progress: 1, completed: 2, cancelled: 0, delayed: 0, unknown: 0 },
  byDate: [{ date: '2026-12-12', total: 4, completed: 2 }],
  byRoute: Array.from({ length: 110 }, (_, i) => ({ routeLabel: `Route ${i + 1} · Café`, total: i === 0 ? 4 : 0, completed: i === 0 ? 2 : 0 })),
};

describe('binary exports', () => {
  it('generates a branded PDF with a valid cross-reference and multiple pages', async () => {
    const pdf = await operationalPdf(report);
    const document = pdf.toString('latin1');
    expect(document).toMatch(/^%PDF-/);
    expect(document).toContain('Captain Campus - Campus Transit Operations Report');
    const start = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(document);
    expect(start).not.toBeNull();
    expect(document.slice(Number(start![1]), Number(start![1]) + 4)).toBe('xref');
    expect(document.match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(3);
  });

  it('writes XLSX data as text and date cells without internal identifiers or formulas', async () => {
    const record: StudentDirectoryItem = {
      id: 'private-internal-id', name: '=1+1', email: 'student@example.test', studentId: '00017',
      status: 'active', preferredStopName: 'Café, "East"\nStop', routeCode: '+2', routeName: 'Campus Loop',
      notificationStatus: 'off', registeredAt: '2026-12-12T05:30:00+05:30',
    };
    const file = await studentXlsx([record]);
    expect(file.subarray(0, 4).toString('hex')).toBe('504b0304');
    const sheet = readStudentXlsx(file);
    expect(sheet.rows.length).toBe(2);
    expect(sheet.rows[1][0]).toBe('=1+1');
    expect(sheet.types.A2).toBe('s');
    expect(sheet.rows[1][2]).toBe('00017');
    expect(sheet.rows[1][4]).toBe(record.preferredStopName);
    expect(sheet.types.F2).toBe('s');
    expect(sheet.rows[1][8]).toBe(46368);
    expect(sheet.rows[1]).not.toContain(record.id);
    expect(sheet.rows[0]).toEqual(['Student name', 'Email', 'Roll number', 'Status', 'Preferred boarding stop',
      'Route code', 'Route name', 'Push subscription', 'Registered at (UTC)']);
    expect(sheet.rows[1]).toEqual([record.name, record.email, record.studentId, record.status,
      record.preferredStopName, record.routeCode, record.routeName, 'Off', 46368]);
    const literals = readStudentXlsx(await studentXlsx([
      { ...record, name: '<&>🚍', registeredAt: '@literal' }, { ...record, registeredAt: null },
    ]));
    expect(literals.rows[1][0]).toBe('<&>🚍');
    expect(literals.rows[1][8]).toBe('@literal');
    expect(literals.rows[2][8]).toBeNull();
    expect(readStudentXlsx(await studentXlsx([])).rows).toHaveLength(1);

    await expect(studentXlsx(Array(10_001).fill(record))).rejects.toMatchObject({ statusCode: 413 });
    await expect(studentXlsx([{ ...record, name: 'X'.repeat(32768) }])).rejects.toMatchObject({ statusCode: 413 });
    await expect(studentXlsx(Array(100).fill({ ...record, name: 'Z'.repeat(16000) })))
      .rejects.toMatchObject({ statusCode: 413 });
  });

  it('rejects overlapping XLSX queries and releases the slot after failure', async () => {
    const load = jest.fn(async () => ({ rows: [] }));
    const first = exportStudentXlsx(async () => { throw new Error('directory unavailable'); });
    const second = exportStudentXlsx(load);
    await expect(first).rejects.toThrow('directory unavailable');
    await expect(second).rejects.toMatchObject({ statusCode: 429 });
    expect(load).not.toHaveBeenCalled();
    await expect(exportStudentXlsx(load)).resolves.toMatchObject({ rowCount: 0 });
  });
});
