import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Outlet, StaticRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { SessionStatus } from '../lib/adminSession';
import { AppRouter } from './AppRouter';
import { TripVolumeChart } from '../components/ui/TripVolumeChart';

const session = vi.hoisted(() => ({ status: 'loading' as SessionStatus }));
vi.mock('../lib/firebase', () => ({ auth: {}, db: {}, rtdb: {} }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({
  status: session.status, error: 'Session verification pending', retry: vi.fn(), signOut: vi.fn(),
}) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock('../components/layout/AdminLayout', () => ({ AdminLayout: () => <Outlet /> }));
vi.mock('../pages/TripsPage', () => ({ TripsPage: () => <h1>Protected trip content</h1> }));

const renderTrips = (status: SessionStatus) => {
  session.status = status;
  return renderToStaticMarkup(<StaticRouter location="/trips"><AppRouter /></StaticRouter>);
};

describe('direct protected admin URLs', () => {
  it('waits for auth hydration before showing the protected route', () => {
    expect(renderTrips('loading')).toContain('Authenticating session');
    expect(renderTrips('loading')).not.toContain('Protected trip content');
  });

  it('keeps protected content hidden during an offline retry', () => {
    const html = renderTrips('offline');
    expect(html).toContain('Retry');
    expect(html).not.toContain('Protected trip content');
  });

  it('offers sign-out and hides data when access is denied', () => {
    const html = renderTrips('unauthorized');
    expect(html).toContain('Sign out');
    expect(html).not.toContain('Protected trip content');
  });

  it('renders the requested internal route for an authorized admin', () => {
    expect(renderTrips('authorized')).toContain('Protected trip content');
  });

  it('defaults the sign-in form to remembering the browser session', () => {
    session.status = 'signed-out';
    const html = renderToStaticMarkup(<StaticRouter location="/login"><AppRouter /></StaticRouter>);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(html).toContain('Remember session');
  });

  it('reports an empty dashboard trip period without rendering a chart', () => {
    const html = renderToStaticMarkup(<TripVolumeChart days={[{ date: '2026-12-12', total: 0, completed: 0 }]} />);
    expect(html).toContain('No trips were scheduled in this period.');
    expect(html).not.toContain('recharts-wrapper');
  });
});
