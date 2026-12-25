import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// Independent, test-only readback of small synthetic downloads using Python 3.
export function readStudentXlsx(file: Buffer | ArrayBuffer) {
  if (file.byteLength > 2_000_000) throw new Error('Unexpected download size');
  const result = execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-B', join(__dirname, 'read_student_xlsx.py')], {
      input: Buffer.isBuffer(file) ? file : Buffer.from(file),
      encoding: 'utf8', timeout: 5000, maxBuffer: 2_000_000,
    });
  return JSON.parse(result) as { rows: (string | number | null)[][]; types: Record<string, string> };
}
