import writeXlsxFile, { CellObject, Feature, FileContent, Row } from 'write-excel-file/node';
import { meta } from 'write-excel-file/features';
import { StudentDirectoryItem } from '@captain-campus/shared_types';
import { AppError } from '../middleware/errorHandler';
import { studentExportColumns, studentExportRow } from './studentCsv';

const widths = [32, 36, 18, 16, 29, 16, 32, 24, 25];
const dateFormat = 'yyyy-mm-dd hh:mm:ss';
const alignment = { alignVertical: 'top', wrap: true } as const;
const maxRows = 10_000;
const maxCharacters = 1_500_000;

// Reserve before loading the directory. The writer materializes its entire sheet.
let generating = false;
export async function exportStudentXlsx(load: () => Promise<{ rows: StudentDirectoryItem[] }>) {
  if (generating) throw new AppError('An XLSX export is in progress. Retry shortly.', 429, 'XLSX_BUSY');
  generating = true;
  try {
    const { rows } = await load();
    return { file: await studentXlsx(rows), rowCount: rows.length };
  } finally {
    generating = false;
  }
}

function tooLarge(): never {
  throw new AppError('XLSX limit exceeded. Narrow the filters or use CSV for large exports.', 413, 'XLSX_TOO_LARGE');
}

// The writer only permits @ on strings. Column I's heading and non-date literals
// are the only aligned cells without a number format. Give those styles the same
// display format as the UTC dates. Only writer-generated styles enter this hook.
function registrationStyles(xml: string): string {
  const format = '<numFmt numFmtId="164" formatCode="' + dateFormat + '"/>';
  if (!xml.includes('<numFmts ')) {
    xml = xml.replace('<fonts ', '<numFmts count="1">' + format + '</numFmts><fonts ');
  }
  const start = xml.indexOf('<cellXfs ');
  const end = xml.indexOf('</cellXfs>');
  if (!xml.includes(format) || start < 0 || end <= start) throw new Error('Unexpected XLSX styles');
  const styles = xml.slice(start, end);
  const updated = styles.replace(/<xf (?![^>]*numFmtId=)(?=[^>]*applyAlignment="1")/g,
    '<xf numFmtId="164" applyNumberFormat="1" ');
  if (updated === styles) throw new Error('Missing registration column style');
  return xml.slice(0, start) + updated + xml.slice(end);
}

const registrationFeature: Feature<FileContent | string> = {
  files: { transform: { 'xl/styles.xml': { transform: registrationStyles } } },
};

function cell(value: string | null, column: number): CellObject {
  if (column === 8) {
    const timestamp = Date.parse(value ?? '');
    if (Number.isFinite(timestamp)) return { ...alignment, type: Date, value: new Date(timestamp), format: dateFormat };
    return { ...alignment, type: String, value: value ?? undefined };
  }
  // Explicit text preserves leading zeroes and keeps formula prefixes literal.
  return { ...alignment, type: String, value: value ?? undefined, format: '@' };
}

export async function studentXlsx(rows: StudentDirectoryItem[]): Promise<Buffer> {
  if (rows.length > maxRows) tooLarge();
  const header: Row = studentExportColumns.map((label, i) => ({
    ...cell(i === 8 ? 'Registered at (UTC)' : label, i),
    fontWeight: 'bold', textColor: '#FFFFFF', backgroundColor: '#172554',
  }));
  const data = [header];
  let characters = 0;
  for (const student of rows) {
    const values = studentExportRow(student);
    for (const value of values) {
      if (value === null) continue;
      characters += value.length;
      if (value.length > 32_767 || characters > maxCharacters) tooLarge();
    }
    data.push(values.map(cell));
  }
  return writeXlsxFile(data, {
    sheet: 'Student Directory',
    columns: widths.map(width => ({ width })),
    stickyRowsCount: 1,
    autoFilter: { from: { row: 1, column: 1 }, to: { row: data.length, column: widths.length } },
  }, { features: [meta({ creator: 'Captain Campus' }), registrationFeature] }).toBuffer();
}
