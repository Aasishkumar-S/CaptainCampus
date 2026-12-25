import { z } from 'zod';

const isoDateTime = z.iso.datetime({ offset: true });

// Retain the accepted minute precision and compact UTC offsets of the existing API.
export const dateTimeWithOffset = z.string().superRefine((value, context) => {
  const normalized = value.replace(/(T\d{2}:\d{2})(?=Z|[+-])/, '$1:00')
    .replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  if (!isoDateTime.safeParse(normalized).success) {
    context.addIssue({ code: 'invalid_format', format: 'datetime', message: 'Invalid datetime' });
  }
});
