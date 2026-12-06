import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import {
  CatchAllRedirect,
  RedirectIfAuthenticated,
  RequireAuth,
} from './components/AuthRouteGuards';
import { useAutoRestoreAndSync } from './hooks/useAutoRestoreAndSync';
import { PortalLayout } from './layouts/PortalLayout';
import { ApplicationPage } from './pages/ApplicationPage';
import { ConflictsPage } from './pages/ConflictsPage';
import { DevicesPage } from './pages/DevicesPage';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { SettingsPage } from './pages/SettingsPage';

function PortalBootstrap({ children }: { children: React.ReactNode }) {
  useAutoRestoreAndSync();
  return <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <PortalBootstrap>
        <Routes>
          <Route
            path="/"
            element={
              <RedirectIfAuthenticated>
                <LandingPage />
              </RedirectIfAuthenticated>
            }
          />
          <Route
            path="/login"
            element={
              <RedirectIfAuthenticated>
                <LoginPage />
              </RedirectIfAuthenticated>
            }
          />
          <Route
            path="/register"
            element={
              <RedirectIfAuthenticated>
                <RegisterPage />
              </RedirectIfAuthenticated>
            }
          />

          <Route
            element={
              <RequireAuth>
                <PortalLayout />
              </RequireAuth>
            }
          >
            <Route path="/app" element={<ApplicationPage />} />
            <Route path="/application" element={<Navigate to="/app" replace />} />
            <Route path="/conflicts" element={<ConflictsPage />} />
            <Route path="/devices" element={<DevicesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>

          <Route path="*" element={<CatchAllRedirect />} />
        </Routes>
      </PortalBootstrap>
    </BrowserRouter>
  );
}

