import {
  AlertTriangle,
  Check,
  ChevronDown,
  FileText,
  Laptop,
  LogOut,
  Settings,
  User,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { StatusIndicator } from '../components/StatusIndicator';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';
import { APPLICATION_SECTIONS, type SectionId } from '../types/application';
import { evaluateApplicationCompletion } from '../utils/completion';

export function PortalLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);

  const record = useApplicationStore((s) => s.record);
  const syncIndicator = useApplicationStore((s) => s.syncIndicator);
  const syncError = useApplicationStore((s) => s.syncError);
  const syncErrorKind = useApplicationStore((s) => s.syncErrorKind);
  const authUser = useApplicationStore((s) => s.authUser);
  const authNotice = useApplicationStore((s) => s.authNotice);
  const clearAuthNotice = useApplicationStore((s) => s.clearAuthNotice);
  const unresolvedConflicts = useApplicationStore((s) => s.unresolvedConflicts);
  const setCurrentSection = useApplicationStore((s) => s.setCurrentSection);
  const signOut = useApplicationStore((s) => s.signOut);

  const isOnApplication =
    location.pathname === '/app' || location.pathname === '/application';
  const showConflictsNav = unresolvedConflicts.length > 0;
  const showDevicesNav = Boolean(authUser && isSupabaseConfigured);
  const mobileTabCount =
    2 + (showConflictsNav ? 1 : 0) + (showDevicesNav ? 1 : 0);
  const mobileGridClass =
    mobileTabCount === 4
      ? 'grid-cols-4'
      : mobileTabCount === 3
        ? 'grid-cols-3'
        : 'grid-cols-2';

  const completionReport = useMemo(
    () => (record ? evaluateApplicationCompletion(record.formData) : null),
    [record?.formData]
  );
  const activeSection: SectionId = record?.workingContext.currentSection ?? 1;

  const displayName =
    record?.formData.personal.fullName.trim() ||
    authUser?.fullName ||
    authUser?.email ||
    'Applicant';

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setProfileOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleSelectSection = (sectionId: SectionId) => {
    setCurrentSection(sectionId);
    if (!isOnApplication) {
      navigate('/app');
    }
  };

  const handleSignOut = async () => {
    setProfileOpen(false);
    await signOut();
    navigate('/', { replace: true });
  };

  return (
    <div className="min-h-screen flex flex-col surface-canvas text-[#111113]">
      {/* Top Matte Black Header */}
      <header className="sticky top-0 z-30 h-14 surface-matte-black border-b border-black px-4 lg:px-6 flex items-center justify-between gap-4 text-white">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            to="/app"
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white rounded"
          >
            <span className="surface-silver w-7 h-7 rounded-md text-[#0D0D0F] flex items-center justify-center font-display text-sm font-bold tracking-tight">
              C
            </span>
            <span className="font-display text-base font-bold tracking-tight text-white">
              CONTINUUM
            </span>
          </Link>
          <span className="hidden sm:inline text-[#52525B] select-none" aria-hidden="true">
            /
          </span>
          <span className="hidden sm:inline text-sm font-medium text-[#D4D4D8] truncate">
            Student Application
          </span>
        </div>

        <div className="flex items-center gap-4 sm:gap-5 shrink-0">
          <StatusIndicator status={syncIndicator} inverted />

          <div className="relative" ref={profileRef}>
            <button
              type="button"
              onClick={() => setProfileOpen((prev) => !prev)}
              aria-expanded={profileOpen}
              aria-haspopup="menu"
              className="flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 px-2.5 py-1.5 text-sm font-medium text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <span className="surface-silver w-6 h-6 rounded-full text-[#111113] flex items-center justify-center text-xs font-bold shrink-0">
                {displayName.charAt(0).toUpperCase()}
              </span>
              <span className="hidden md:inline max-w-[160px] truncate">{displayName}</span>
              <ChevronDown className="w-4 h-4 text-[#A1A1AA] shrink-0" aria-hidden="true" />
            </button>

            {profileOpen && (
              <div
                role="menu"
                className="surface-paper absolute right-0 mt-2 w-60 rounded-xl py-1.5 z-40 text-[#111113]"
              >
                <div className="px-3.5 py-2.5 border-b border-[#E2E1DC]">
                  <p className="text-sm font-semibold text-[#111113] truncate">{displayName}</p>
                  <p className="text-xs text-[#59595E] truncate mt-0.5">
                    {authUser ? authUser.email : 'Local application draft'}
                  </p>
                </div>

                <Link
                  to="/app"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-[#27272A] hover:bg-[#F2F1ED] hover:text-[#0B0B0C] transition-colors"
                >
                  <FileText className="w-4 h-4 text-[#52525B]" aria-hidden="true" />
                  <span>My Application</span>
                </Link>

                {showDevicesNav && (
                  <Link
                    to="/devices"
                    role="menuitem"
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-[#27272A] hover:bg-[#F2F1ED] hover:text-[#0B0B0C] transition-colors"
                  >
                    <Laptop className="w-4 h-4 text-[#52525B]" aria-hidden="true" />
                    <span>Devices</span>
                  </Link>
                )}

                <Link
                  to="/settings"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-[#27272A] hover:bg-[#F2F1ED] hover:text-[#0B0B0C] transition-colors"
                >
                  <Settings className="w-4 h-4 text-[#52525B]" aria-hidden="true" />
                  <span>Settings</span>
                </Link>

                {authUser && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleSignOut}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-sm font-semibold text-[#111113] hover:bg-[#ECEBE6] transition-colors border-t border-[#E2E1DC] mt-1"
                  >
                    <LogOut className="w-4 h-4 text-[#27272A]" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Body Shell: Matte Black Sidebar + Ivory Paper Workspace */}
      <div className="flex-1 flex min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:flex-col lg:w-68 xl:w-72 shrink-0 surface-matte-black border-r border-black text-white">
          <div className="p-5 flex-1 flex flex-col justify-between">
            <div>
              {/* Embossed Ivory & Silver Progress Plate */}
              <div className="surface-paper rounded-xl p-4 text-[#111113]">
                <p className="text-xs font-medium text-[#59595E] mb-1">
                  Application Progress
                </p>
                <div className="flex items-baseline justify-between mb-2.5">
                  <span className="text-sm font-semibold text-[#111113]">
                    My Application
                  </span>
                  <span className="font-mono text-xs font-semibold text-[#111113] tabular-nums">
                    {completionReport?.overallPercentage ?? 0}%
                  </span>
                </div>
                <div className="track-recessed h-2.5 w-full rounded-full overflow-hidden p-[1px]">
                  <div
                    className="track-fill-black h-full rounded-full transition-all duration-200"
                    style={{ width: `${completionReport?.overallPercentage ?? 0}%` }}
                  />
                </div>
              </div>

              {/* Physical Tab Navigation */}
              <nav aria-label="Application sections" className="space-y-1.5 mt-6">
                {APPLICATION_SECTIONS.map((section) => {
                  const isCurrent = isOnApplication && activeSection === section.id;
                  const sectionState = completionReport?.sections[section.id];
                  const isDone = sectionState?.isComplete ?? false;

                  return (
                    <button
                      key={section.id}
                      type="button"
                      onClick={() => handleSelectSection(section.id)}
                      className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                        isCurrent
                          ? 'nav-tab-active font-semibold'
                          : 'nav-tab-idle font-medium'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-5 h-5 rounded-full text-xs font-mono tabular-nums flex items-center justify-center shrink-0 ${
                            isCurrent
                              ? 'bg-[#111113] text-white'
                              : isDone
                                ? 'surface-silver text-[#111113] font-bold'
                                : 'border border-white/25 text-[#B4B4BA]'
                          }`}
                        >
                          {isDone ? (
                            <Check className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            section.id
                          )}
                        </span>
                        <span className="truncate">{section.title}</span>
                      </span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Secondary Account Tabs */}
            <nav
              aria-label="Account navigation"
              className="pt-4 mt-6 border-t border-white/12 space-y-1.5"
            >
              {showConflictsNav && (
                <Link
                  to="/conflicts"
                  className={`flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium ${
                    location.pathname === '/conflicts'
                      ? 'nav-tab-active font-semibold'
                      : 'nav-tab-idle'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Conflicts</span>
                  </span>
                  <span className="font-mono text-xs tabular-nums">
                    {unresolvedConflicts.length}
                  </span>
                </Link>
              )}

              {showDevicesNav && (
                <Link
                  to="/devices"
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium ${
                    location.pathname === '/devices'
                      ? 'nav-tab-active font-semibold'
                      : 'nav-tab-idle'
                  }`}
                >
                  <Laptop className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Devices</span>
                </Link>
              )}

              <Link
                to="/settings"
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium ${
                  location.pathname === '/settings'
                    ? 'nav-tab-active font-semibold'
                    : 'nav-tab-idle'
                }`}
              >
                <Settings className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Settings</span>
              </Link>
            </nav>
          </div>
        </aside>

        {/* Main Viewport */}
        <main className="flex-1 min-w-0 pb-20 lg:pb-12">
          {/* Revoked device / session sign-in notice */}
          {authNotice && !authUser && (
            <div className="surface-silver border-x-0 border-t-0 px-4 lg:px-8 py-3">
              <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium text-[#111113]">{authNotice}</p>
                <div className="flex items-center gap-4 shrink-0">
                  <Link
                    to="/login"
                    className="text-sm font-semibold text-[#0B0B0C] underline underline-offset-4 hover:opacity-75 whitespace-nowrap"
                  >
                    Log in
                  </Link>
                  <button
                    type="button"
                    onClick={clearAuthNotice}
                    className="text-xs font-medium text-[#3F3F46] hover:text-[#0B0B0C]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Cloud sync failure notice */}
          {authUser && syncError && (
            <div
              role="alert"
              className="surface-matte-black border-b border-black px-4 lg:px-8 py-3 text-white"
            >
              <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-[#F4F4F5]">
                  {syncErrorKind === 'permission'
                    ? `Cloud sync is blocked by a database permission error (${syncError}). Your edits are saved locally on this device and will sync automatically once access is restored.`
                    : `Cloud sync failed (${syncError}). Your edits remain safely saved on this device and will retry automatically.`}
                </p>
              </div>
            </div>
          )}

          {/* Unresolved conflict notice banner */}
          {unresolvedConflicts.length > 0 && location.pathname !== '/conflicts' && (
            <div className="surface-silver border-x-0 border-t-0 px-4 lg:px-8 py-3">
              <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium text-[#111113]">
                  Changes from another device conflict with your local edits. Review and choose which version to keep.
                </p>
                <Link
                  to="/conflicts"
                  className="text-sm font-semibold text-[#0B0B0C] underline underline-offset-4 hover:opacity-75 whitespace-nowrap shrink-0"
                >
                  Review conflicts
                </Link>
              </div>
            </div>
          )}

          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
            <Outlet />
          </div>
        </main>
      </div>

      {/* Mobile Compact Matte Black Tab Bar (56px height) */}
      <nav
        aria-label="Mobile navigation"
        className={`lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 surface-matte-black border-t border-black grid ${mobileGridClass}`}
      >
        <Link
          to="/app"
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            isOnApplication ? 'text-white font-semibold' : 'text-[#9F9FA6]'
          }`}
        >
          <FileText className="w-4 h-4" aria-hidden="true" />
          <span>Application</span>
        </Link>

        {showConflictsNav && (
          <Link
            to="/conflicts"
            className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
              location.pathname === '/conflicts' ? 'text-white font-semibold' : 'text-[#D4D4D8]'
            }`}
          >
            <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            <span>Conflicts ({unresolvedConflicts.length})</span>
          </Link>
        )}

        {showDevicesNav && (
          <Link
            to="/devices"
            className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
              location.pathname === '/devices' ? 'text-white font-semibold' : 'text-[#9F9FA6]'
            }`}
          >
            <Laptop className="w-4 h-4" aria-hidden="true" />
            <span>Devices</span>
          </Link>
        )}

        <Link
          to="/settings"
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            location.pathname === '/settings' ? 'text-white font-semibold' : 'text-[#9F9FA6]'
          }`}
        >
          <User className="w-4 h-4" aria-hidden="true" />
          <span>Settings</span>
        </Link>
      </nav>
    </div>
  );
}
