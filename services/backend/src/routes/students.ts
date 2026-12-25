import { Router } from 'express';
import { z } from 'zod';
import { COLLECTIONS, StudentDirectoryItem, User } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/rbac';
import { asyncHandler } from '../middleware/errorHandler';
import { notificationDeviceOwners } from '../services/notificationDevices';
import { writeAuditLog } from '../utils/auditLogger';
import { paginatedResponse, successResponse } from '../utils/responseHelpers';
import { studentCsv } from '../utils/studentCsv';
import { exportStudentXlsx } from '../utils/studentXlsx';
import { documentId } from './boarding';

const filters = z.object({
  search: z.string().trim().max(150).default(''),
  status: z.enum(['active', 'suspended', 'inactive']).optional(),
  routeId: documentId.optional(),
  stopId: documentId.optional(),
});
const pagination = filters.extend({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const normalize = (value: string) => value.normalize('NFKC').toLowerCase();

async function directory(filter: z.infer<typeof filters>) {
  const [profiles, stops, routes, devices] = await Promise.all([
    db.collection(COLLECTIONS.USERS).where('role', '==', 'student')
      .select('name', 'email', 'studentId', 'status', 'preferredStopId', 'preferredRouteId',
        'notificationPreferences.pushConsent', 'createdAt').get(),
    db.collection(COLLECTIONS.STOPS).select('name').get(),
    db.collection(COLLECTIONS.ROUTES).select('routeName', 'routeCode').get(),
    notificationDeviceOwners(),
  ]);
  const stopNames = new Map(stops.docs.map((doc) => [doc.id, doc.get('name') as string]));
  const routeDetails = new Map(routes.docs.map((doc) => [doc.id, doc.data()]));
  const search = normalize(filter.search);
  const rows = profiles.docs.flatMap((doc): StudentDirectoryItem[] => {
    const user = doc.data() as User;
    if ((filter.status && user.status !== filter.status) ||
        (filter.routeId && user.preferredRouteId !== filter.routeId) ||
        (filter.stopId && user.preferredStopId !== filter.stopId)) return [];
    const route = user.preferredRouteId ? routeDetails.get(user.preferredRouteId) : undefined;
    const stop = user.preferredStopId ? stopNames.get(user.preferredStopId) : undefined;
    if (search && ![user.name, user.email, user.studentId, stop, route?.routeName, route?.routeCode]
      .some((value) => typeof value === 'string' && normalize(value).includes(search))) return [];
    return [{
      id: doc.id, name: user.name ?? null, email: user.email ?? null, studentId: user.studentId ?? null,
      status: user.status ?? null, preferredStopName: stop ?? null, routeName: route?.routeName ?? null,
      routeCode: route?.routeCode ?? null, registeredAt: typeof user.createdAt === 'string' ? user.createdAt : null,
      notificationStatus: user.notificationPreferences?.pushConsent !== true || user.status === 'inactive' || user.status === 'suspended' ? 'off'
        : devices.has(doc.id) ? 'subscribed' : 'no_device',
    }];
  });
  rows.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id));
  return { rows, registeredCount: profiles.size };
}

const router = Router();
router.use(verifyFirebaseToken, requireAdmin, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/', asyncHandler(async (req, res) => {
  const input = pagination.parse(req.query);
  const { rows, registeredCount } = await directory(input);
  const start = (input.page - 1) * input.pageSize;
  res.json(successResponse({
    ...paginatedResponse(rows.slice(start, start + input.pageSize), rows.length, input.page, input.pageSize),
    registeredCount,
  }));
}));

router.get(['/export.csv', '/export.xlsx'], asyncHandler(async (req, res) => {
  const format = req.path.endsWith('.xlsx') ? 'xlsx' : 'csv';
  const filter = filters.parse(req.query);
  const { file, rowCount } = format === 'xlsx'
    ? await exportStudentXlsx(() => directory(filter))
    : await directory(filter).then(({ rows }) => ({ file: studentCsv(rows), rowCount: rows.length }));
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date());
  await writeAuditLog({
    actorId: req.user!.uid, actorRole: req.user!.role, action: 'student_directory.exported',
    affectedCollection: COLLECTIONS.USERS, affectedDocId: 'student-directory',
    after: { format, rowCount, filtered: Boolean(filter.search || filter.status || filter.routeId || filter.stopId) },
  });
  res.set('Access-Control-Expose-Headers', 'Content-Disposition')
    .set('Content-Disposition', `attachment; filename="captain-campus-students-${date}.${format}"`)
    .set('Content-Type', format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8')
    .send(file);
}));

export default router;
