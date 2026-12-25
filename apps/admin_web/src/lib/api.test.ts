import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient, decodeApiError, decodeResponse } from './api';

vi.mock('./firebase', () => ({ auth: { currentUser: null } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('admin API responses', () => {
  it('validates PDF and XLSX response types and filenames', async () => {
    const pdfName = 'captain-campus-operations-today-2026-12-12.pdf';
    const workbookName = 'captain-campus-students-2026-12-12.xlsx';
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('%PDF-1.3', { headers: {
        'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${pdfName}"`,
      } }))
      .mockResolvedValueOnce(new Response('PK', { headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${workbookName}"`,
      } }))
      .mockResolvedValueOnce(new Response('CSV', { headers: { 'Content-Type': 'text/csv' } })));
    expect((await apiClient.downloadPdf('/admin/reports/export.pdf')).filename).toBe(pdfName);
    expect((await apiClient.downloadXlsx('/admin/students/export.xlsx')).filename).toBe(workbookName);
    await expect(apiClient.downloadXlsx('/admin/students/export.xlsx')).rejects.toMatchObject({ code: 'INVALID_EXPORT' });
  });
  it('decodes structured validation details', () => {
    const error = decodeApiError(400, { error: {
      code: 'VALIDATION_ERROR', message: 'Invalid request payload',
      details: [{ field: 'stopSequence.1.stopId', message: 'Select a stop' }],
    } });
    expect(error).toMatchObject({
      code: 'VALIDATION_ERROR', status: 400,
      fields: [{ field: 'stopSequence.1.stopId', message: 'Select a stop' }],
    });
    expect(error.message).toContain('stopSequence.1.stopId: Select a stop');
  });

  it.each([401, 403, 500])('sanitizes HTTP %s without printing server details', (status) => {
    const error = decodeApiError(status, { error: { code: 'TEST_ERROR', message: 'synthetic internal trace' } });
    expect(error.message).not.toContain('synthetic internal trace');
    expect(error).toMatchObject({ status, code: 'TEST_ERROR' });
  });

  it('handles malformed responses and refuses a success-shaped HTTP failure', async () => {
    await expect(decodeResponse(new Response('<html></html>', { status: 200 }))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(decodeResponse(Response.json({ success: true }, { status: 502 }))).rejects.toMatchObject({ status: 502 });
    const malformed = decodeApiError(409, { error: { message: { nested: true } } });
    expect(malformed.message).not.toContain('[object Object]');
  });

  it('rejects a failed mutation without interpreting it as success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      success: false, error: { code: 'DRIVER_BUS_MISMATCH', message: 'Select an assigned driver' },
    }, { status: 400 })));
    await expect(apiClient.post('/admin/trips', { driverId: 'fixture' }))
      .rejects.toMatchObject({ code: 'DRIVER_BUS_MISMATCH', message: 'Select an assigned driver' });
  });

  it('reports network errors without leaking rejected fetch details', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('synthetic network detail')));
    await expect(apiClient.get('/routes')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('downloads the filtered UTF-8 CSV with the server-provided filename', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Student name\r\n"Éla"\r\n', {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="captain-campus-students-2026-12-12.csv"',
      },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await apiClient.downloadCsv('/admin/students/export.csv?search=Ela');
    expect(result.filename).toBe('captain-campus-students-2026-12-12.csv');
    expect(await result.file.text()).toContain('Éla');
    expect(fetchMock.mock.calls[0][0]).toContain('/admin/students/export.csv?search=Ela');
  });

  it('handles forbidden exports and rejects HTML returned by a proxy', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: false, error: { code: 'FORBIDDEN' } }, { status: 403 }))
      .mockResolvedValueOnce(new Response('<html>Sign in</html>', { headers: { 'Content-Type': 'text/html' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiClient.downloadCsv('/admin/students/export.csv')).rejects.toMatchObject({ status: 403 });
    await expect(apiClient.downloadCsv('/admin/students/export.csv')).rejects.toMatchObject({ code: 'INVALID_EXPORT' });
  });

  it('aborts a timed-out API request', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const assertion = expect(apiClient.get('/routes')).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(15000);
    await assertion;
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  });
});
