import React from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { AdminLayout } from '../components/layout/AdminLayout';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { Button } from '../components/ui/Button';
import { useToast } from '../components/ui/Toast';

// Pages
import { LoginPage } from '../pages/LoginPage';
import { DashboardPage } from '../pages/DashboardPage';
import { BusesPage } from '../pages/BusesPage';
import { BusDetailPage } from '../pages/BusDetailPage';
import { DriversPage } from '../pages/DriversPage';
import { RoutesPage } from '../pages/RoutesPage';
import { StopsPage } from '../pages/StopsPage';
import { TripsPage } from '../pages/TripsPage';
import { GpsDevicesPage } from '../pages/GpsDevicesPage';
import { LiveMapPage } from '../pages/LiveMapPage';
import { StudentsPage } from '../pages/StudentsPage';
import { AnnouncementsPage } from '../pages/AnnouncementsPage';
import { ReportsPage } from '../pages/ReportsPage';
import { SettingsPage } from '../pages/SettingsPage';
import { NotFoundPage } from '../pages/NotFoundPage';

interface ProtectedRouteProps {
  children: React.ReactNode;
}

function SessionGate({ children }: ProtectedRouteProps) {
  const { status, error, retry, signOut } = useAuth();
  const { showError } = useToast();
  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-900">
        <LoadingSpinner size="lg" label="Authenticating session..." />
      </div>
    );
  }
  if (status === 'offline' || status === 'retry' || status === 'unauthorized') {
    return (
      <main className="grid min-h-screen place-items-center bg-slate-50 p-6 dark:bg-slate-900">
        <div className="space-y-4 text-center dark:text-slate-100">
          <h1 className="text-xl font-semibold">Admin session</h1>
          <p role="alert">{error}</p>
          <div className="flex justify-center gap-3">
            {status !== 'unauthorized' && <Button onClick={() => void retry()}>Retry</Button>}
            <Button variant="outline" onClick={() => void signOut().catch(() => showError('Could not sign out. Try again.'))}>
              Sign out
            </Button>
          </div>
        </div>
      </main>
    );
  }
  return <>{children}</>;
}

const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children }) => {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'signed-out') return <Navigate to="/login" replace state={{ from: location }} />;
  return <SessionGate>{children}</SessionGate>;
};

function LoginRoute() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'authorized') {
    const from = location.state?.from;
    const validPath = typeof from?.pathname === 'string' && /^\/(?!\/)/.test(from.pathname) && from.pathname !== '/login';
    return <Navigate to={validPath ? { pathname: from.pathname, search: from.search, hash: from.hash } : '/dashboard'} replace />;
  }
  return <SessionGate><LoginPage /></SessionGate>;
};

export const AppRouter: React.FC = () => {

  return (
    <Routes>
      {/* Public Login Route */}
      <Route
        path="/login"
        element={<LoginRoute />}
      />

      {/* Protected Routes inside Admin Layout */}
      <Route
        element={
          <ProtectedRoute>
            <AdminLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/buses" element={<BusesPage />} />
        <Route path="/buses/:busId" element={<BusDetailPage />} />
        <Route path="/drivers" element={<DriversPage />} />
        <Route path="/routes" element={<RoutesPage />} />
        <Route path="/stops" element={<StopsPage />} />
        <Route path="/trips" element={<TripsPage />} />
        <Route path="/gps-devices" element={<GpsDevicesPage />} />
        <Route path="/live-map" element={<LiveMapPage />} />
        <Route path="/students" element={<StudentsPage />} />
        <Route path="/announcements" element={<AnnouncementsPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>

      {/* Catch-all 404 Route */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
};
