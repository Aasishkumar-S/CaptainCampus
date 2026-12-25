import { z } from 'zod';
import { dateTimeWithOffset } from './dateTime';

const targetIds = z.array(z.string().trim().min(1).max(256).regex(/^[^/]+$/)).max(100)
  .refine((ids) => new Set(ids).size === ids.length, 'Target IDs must be unique');

export const createAnnouncementSchema = z.object({
  title: z.string().trim().min(3).max(100),
  message: z.string().trim().min(5).max(2000),
  severity: z.enum(['info', 'warning', 'critical']),
  affectedRouteIds: targetIds.default([]),
  affectedStopIds: targetIds.optional(),
  affectedBusIds: targetIds.optional(),
  status: z.enum(['draft', 'published']).default('published'),
  expiresAt: dateTimeWithOffset.optional(),
  publishAt: dateTimeWithOffset.optional(),
});

export const updateAnnouncementSchema = createAnnouncementSchema.partial().extend({
  affectedRouteIds: targetIds.optional(),
  status: createAnnouncementSchema.shape.status.removeDefault().optional(),
});

export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;
export type UpdateAnnouncementInput = z.infer<typeof updateAnnouncementSchema>;
