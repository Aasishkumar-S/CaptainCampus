import { resolve } from 'node:path';
import PDFDocument from 'pdfkit';
import {
  OperationalReport, reportFleetMetrics, reportTripLabels, reportTripStatuses, unmeasuredReportMetrics,
} from '@captain-campus/shared_types';

const navy = '#172554';
const ink = '#0f172a';
const muted = '#475569';
const accent = '#4f46e5';
const completed = '#047857';
const margin = 42;
const fonts = resolve(__dirname, '../../../../apps/student_app/assets/fonts');

export function operationalPdf(report: OperationalReport): Promise<Buffer> {
  return new Promise((done, reject) => {
    const doc = new PDFDocument({
      size: 'A4', margin, bufferPages: true,
      info: {
        Title: 'Captain Campus - Campus Transit Operations Report',
        Author: 'Captain Campus',
        CreationDate: new Date(report.generatedAt),
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => done(Buffer.concat(chunks)));
    try {
      doc.registerFont('Body', resolve(fonts, 'Inter-Regular.ttf'));
      doc.registerFont('Heading', resolve(fonts, 'Inter-Bold.ttf'));
      render(doc, report);
      doc.end();
    } catch (error) {
      doc.destroy();
      reject(error);
    }
  });
}

function render(doc: PDFKit.PDFDocument, report: OperationalReport) {
  const width = doc.page.width - margin * 2;
  const bottom = doc.page.height - margin - 22;
  const period = `${report.period.startDate} to ${report.period.endDate}`;
  const timestamp = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: report.period.timeZone,
  }).format(new Date(report.generatedAt));

  function header() {
    doc.rect(0, 0, doc.page.width, 7).fill(accent);
    doc.font('Heading').fontSize(15).fillColor(navy).text('Captain Campus', margin, margin);
    doc.font('Body').fontSize(10).fillColor(muted).text('K. Ramakrishnan College of Technology');
    doc.text(`${period}  |  ${report.period.timeZone}  |  Snapshot ${timestamp}`);
    doc.moveDown();
  }

  function room(height: number) {
    if (doc.y + height <= bottom) return false;
    doc.addPage();
    header();
    return true;
  }

  function heading(title: string) {
    doc.font('Heading').fontSize(13).fillColor(navy).text(title, margin, doc.y, { width });
    doc.moveDown(0.35);
  }

  function table(title: string, headers: string[], widths: number[], rows: string[][]) {
    const rowHeight = (cells: string[]) => Math.max(22, ...cells.map((value, i) =>
      doc.font('Body').fontSize(9).heightOfString(value, { width: widths[i] - 12 }) + 10));
    const draw = (cells: string[], shaded: boolean) => {
      const y = doc.y;
      const height = rowHeight(cells);
      doc.rect(margin, y, width, height).fill(shaded ? '#eef2ff' : '#ffffff');
      let x = margin;
      cells.forEach((value, i) => {
        doc.font('Body').fontSize(9).fillColor(ink).text(value, x + 6, y + 5, { width: widths[i] - 12 });
        x += widths[i];
      });
      doc.moveTo(margin, y + height).lineTo(margin + width, y + height).stroke('#e2e8f0');
      doc.x = margin;
      doc.y = y + height;
    };
    room(50 + (rows.length ? rowHeight(rows[0]) : 0));
    heading(title);
    draw(headers, true);
    rows.forEach((row, index) => {
      if (room(rowHeight(row))) {
        heading(`${title} (continued)`);
        draw(headers, true);
      }
      draw(row, index % 2 === 1);
    });
    doc.moveDown();
  }

  header();
  doc.font('Heading').fontSize(21).fillColor(ink).text('Campus Transit Operations Report');
  doc.moveDown(0.6);
  const tripCount = Object.values(report.trips).reduce((total, value) => total + value, 0);
  doc.font('Body').fontSize(10).fillColor(muted).text(
    `${tripCount} trip records  |  ${report.trips.completed} completed. Grouped by scheduled start date and current recorded status.`,
  );
  doc.moveDown();
  heading('Trips by day');
  if (tripCount > 0 && report.byDate.length) {
    const y = doc.y + 9;
    const height = 96;
    const slot = width / report.byDate.length;
    const scale = Math.max(1, ...report.byDate.map((day) => day.total));
    doc.moveTo(margin, y + height).lineTo(margin + width, y + height).stroke('#cbd5e1');
    report.byDate.forEach((day, i) => {
      const x = margin + slot * i + slot * 0.13;
      const barWidth = Math.min(28, slot * 0.33);
      [[day.total, accent], [day.completed, completed]].forEach(([count, color], j) => {
        const size = Number(count) / scale * height;
        if (size) doc.rect(x + j * barWidth, y + height - size, barWidth, size).fill(String(color));
      });
      if (i === 0 || i === report.byDate.length - 1 || i % Math.ceil(report.byDate.length / 7) === 0) {
        doc.font('Body').fontSize(8).fillColor(muted).text(day.date.slice(5), x, y + height + 5, { lineBreak: false });
      }
    });
    doc.font('Body').fontSize(9).fillColor(muted).text(`Scale: 0 to ${scale} trips  |  Purple: all trips  |  Green: completed`,
      margin, y + height + 21, { width });
    doc.moveDown();
  } else {
    doc.font('Body').fontSize(10).fillColor(muted).text('No trips were scheduled in this period.');
    doc.moveDown();
  }
  table('Trip status', ['Status', 'Trips'], [width - 78, 78],
    reportTripStatuses.map((status) => [reportTripLabels[status], String(report.trips[status])]));
  table('Trips by date', ['Date (IST)', 'Total', 'Completed'], [width - 155, 65, 90],
    report.byDate.map((day) => [day.date, String(day.total), String(day.completed)]));
  table('Trips by route', ['Route', 'Total', 'Completed'], [width - 155, 65, 90],
    report.byRoute.length ? report.byRoute.map((route) => [route.routeLabel, String(route.total), String(route.completed)])
      : [['No trip records in this period', '', '']]);
  table('Current fleet snapshot', ['Metric', 'Count', 'Definition'], [170, 52, width - 222],
    reportFleetMetrics.map(({ key, label, definition }) => [label, String(report.fleet[key]), definition]));
  table('Current telemetry', ['In-service buses with an active trip', 'Buses'], [width - 78, 78],
    [['Fresh location', 'fresh'], ['Stale location', 'stale'], ['Location unavailable', 'unavailable'],
      ['Simulated (included in freshness totals)', 'simulated']].map(([label, key]) => [
      label, String(report.fleet.telemetry?.[key as 'fresh' | 'stale' | 'unavailable' | 'simulated'] ?? 'Unavailable'),
    ]));
  table('Unmeasured metrics', ['Metric', 'Result', 'Reason'], [147, 90, width - 237],
    unmeasuredReportMetrics.map(({ label, reason }) => [label, 'Not measured', reason]));

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    doc.page.margins.bottom = 0;
    doc.font('Body').fontSize(9).fillColor(muted).text(
      `Page ${i + 1} of ${pages.count}`, margin, doc.page.height - 36, { width, align: 'right', lineBreak: false },
    );
  }
}
