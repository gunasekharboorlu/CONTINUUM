import { LogOut, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';

export function SettingsPage() {
  const navigate = useNavigate();
  const record = useApplicationStore((s) => s.record);
  const authUser = useApplicationStore((s) => s.authUser);
  const signOut = useApplicationStore((s) => s.signOut);
  const clearLocalData = useApplicationStore((s) => s.clearLocalData);

  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const clearingRef = useRef(false);
  const signingOutRef = useRef(false);

  useEffect(() => {
    if (!clearDialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !clearingRef.current) {
        setClearDialogOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [clearDialogOpen]);

  const applicantName =
    record?.formData.personal.fullName.trim() || authUser?.fullName || 'Not entered yet';
  const applicantEmail =
    record?.formData.personal.email.trim() || authUser?.email || 'Not entered yet';

  const handleSignOut = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    try {
      await signOut();
      navigate('/', { replace: true });
    } finally {
      signingOutRef.current = false;
      setSigningOut(false);
    }
  };

  const handleConfirmClear = async () => {
    if (clearingRef.current) return;
    clearingRef.current = true;
    setClearing(true);
    try {
      await clearLocalData();
      setClearDialogOpen(false);
    } finally {
      clearingRef.current = false;
      setClearing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#111113]">
          Settings
        </h1>
        <p className="mt-1 text-sm text-[#4A4A4F]">
          Manage your profile, account session, and local browser data.
        </p>
      </div>

      {/* Profile Details */}
      <section className="surface-paper rounded-xl overflow-hidden">
        <div className="surface-silver border-x-0 border-t-0 px-5 sm:px-6 py-3.5">
          <h2 className="text-xs font-semibold text-[#27272A]">Profile Details</h2>
        </div>
        <dl className="p-5 sm:p-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="surface-recessed rounded-lg px-4 py-3">
            <dt className="text-xs text-[#59595E]">Applicant name</dt>
            <dd className="mt-1 text-sm font-semibold text-[#111113]">{applicantName}</dd>
          </div>
          <div className="surface-recessed rounded-lg px-4 py-3">
            <dt className="text-xs text-[#59595E]">Email address</dt>
            <dd className="mt-1 text-sm font-semibold text-[#111113]">{applicantEmail}</dd>
          </div>
        </dl>
      </section>

      {/* Account Information */}
      <section className="surface-paper rounded-xl overflow-hidden">
        <div className="surface-silver border-x-0 border-t-0 px-5 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-[#27272A]">Account</h2>
          <span className="font-mono text-xs text-[#3F3F46]">
            {authUser
              ? 'Signed in'
              : isSupabaseConfigured
                ? 'Not signed in'
                : 'Local storage mode'}
          </span>
        </div>

        <div className="p-5 sm:p-6">
          {authUser ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-[#111113]">{authUser.email}</p>
                <p className="text-xs text-[#59595E] mt-0.5">
                  Your application is linked to this account for access across devices.
                </p>
              </div>
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="btn-white inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap self-start sm:self-center"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
              </button>
            </div>
          ) : isSupabaseConfigured ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <p className="text-sm text-[#4A4A4F] leading-relaxed">
                Sign in on the login page to synchronize your application across devices.
              </p>
              <Link
                to="/login"
                className="btn-black inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap self-start sm:self-center"
              >
                Go to Log in
              </Link>
            </div>
          ) : (
            <p className="text-sm text-[#4A4A4F] leading-relaxed">
              Your application is saved automatically on this browser. Cloud account sign-in is not configured in this deployment environment.
            </p>
          )}
        </div>
      </section>

      {/* Clear Local Application Data */}
      <section className="surface-paper rounded-xl overflow-hidden">
        <div className="surface-silver border-x-0 border-t-0 px-5 sm:px-6 py-3.5">
          <h2 className="text-xs font-semibold text-[#27272A]">Local Browser Storage</h2>
        </div>
        <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#111113]">
              Clear local application data
            </h3>
            <p className="text-xs text-[#59595E] mt-1 max-w-lg leading-relaxed">
              Removes your saved draft and locally attached documents from this browser. Use this if you are sharing a computer or want to start over.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setClearDialogOpen(true)}
            className="btn-silver inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap self-start sm:self-center shrink-0"
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" />
            <span>Clear local data</span>
          </button>
        </div>
      </section>

      {/* Confirmation Dialog */}
      {clearDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-data-title"
        >
          <div className="surface-paper w-full max-w-md rounded-xl overflow-hidden">
            <div className="surface-silver border-x-0 border-t-0 px-6 py-3.5">
              <p className="text-xs font-semibold text-[#27272A]">Confirm Action</p>
            </div>
            <div className="p-6 space-y-4">
              <h3
                id="clear-data-title"
                className="font-display text-lg font-bold tracking-tight text-[#111113]"
              >
                Clear all local application data?
              </h3>
              <p className="text-sm text-[#4A4A4F] leading-relaxed">
                This will permanently erase all form entries and attached files stored on this device. This action cannot be undone.
              </p>
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => setClearDialogOpen(false)}
                  className="btn-white rounded-lg px-4 py-2 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleConfirmClear()}
                  className="btn-black rounded-lg px-4 py-2 text-sm font-semibold"
                >
                  {clearing ? 'Clearing...' : 'Clear local data'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
