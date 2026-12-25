import { StudentDirectoryItem } from '@captain-campus/shared_types';

export function csvCell(value: string | null): string {
  const text = value ?? '';
  const safe = /^[\s\u200B\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/u.test(text) || /^[\t\r\n]/u.test(text)
    ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export const studentExportColumns = ['Student name', 'Email', 'Roll number', 'Status', 'Preferred boarding stop',
    'Route code', 'Route name', 'Push subscription', 'Registered at'];

export function studentExportRow(student: StudentDirectoryItem): (string | null)[] {
  const labels = { off: 'Off', subscribed: 'Subscribed', no_device: 'No registered device' };
  return [student.name, student.email, student.studentId, student.status, student.preferredStopName,
    student.routeCode, student.routeName, labels[student.notificationStatus], student.registeredAt];
}

export function studentCsv(rows: StudentDirectoryItem[]): string {
  return '\uFEFF' + [
    studentExportColumns,
    ...rows.map(studentExportRow),
  ].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
