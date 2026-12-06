import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { FieldWrapper, TextInput } from '../components/FormPrimitives';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readUrlAuthFeedback(searchParams: URLSearchParams, hash: string): {
  confirmed: boolean;
  urlError: string | null;
} {
  const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const confirmed =
    searchParams.get('confirmed') === '1' ||
    searchParams.get('confirmed') === 'true' ||
    hashParams.get('type') === 'signup' ||
    hashParams.get('type') === 'email';

  const rawError =
    searchParams.get('error_description') ||
    hashParams.get('error_description') ||
    searchParams.get('error') ||
    hashParams.get('error');

  return {
    confirmed,
    urlError: rawError ? rawError.replace(/\+/g, ' ') : null,
  };
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const authNotice = useApplicationStore((s) => s.authNotice);
  const clearAuthNotice = useApplicationStore((s) => s.clearAuthNotice);
  const signIn = useApplicationStore((s) => s.signIn);
  const resendConfirmation = useApplicationStore((s) => s.resendConfirmation);

  const locationState = location.state as {
    email?: string;
    confirmationMessage?: string;
  } | null;

  const { confirmed, urlError } = readUrlAuthFeedback(searchParams, location.hash);

  const [email, setEmail] = useState(locationState?.email ?? '');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(urlError);
  const [emailNotConfirmed, setEmailNotConfirmed] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  const submittingRef = useRef(false);

  useEffect(() => {
    if (urlError) {
      setError(urlError);
    }
  }, [urlError]);

  const confirmationNotice =
    locationState?.confirmationMessage ??
    (confirmed && !urlError
      ? 'Your email address has been confirmed. Log in below to open your application.'
      : null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;

    setError(null);
    setResendMessage(null);
    setEmailNotConfirmed(false);
    clearAuthNotice();

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);

    try {
      const res = await signIn(trimmedEmail, password);
      if (!res.ok) {
        setEmailNotConfirmed(Boolean(res.emailNotConfirmed));
        setError(res.error ?? 'Unable to log in. Check your email and password.');
        return;
      }

      navigate('/app', { replace: true });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to log in right now. Please try again.'
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (resending) return;
    setResendMessage(null);
    setResending(true);
    try {
      const res = await resendConfirmation(email.trim().toLowerCase());
      if (res.ok) {
        setResendMessage(
          `A fresh confirmation email has been sent to ${email.trim().toLowerCase()}. Please check your inbox and spam folder.`
        );
      } else {
        setError(res.error ?? 'Unable to resend confirmation email right now.');
      }
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col surface-canvas text-[#111113]">
      {/* Matte Black Top Bar */}
      <header className="h-16 surface-matte-black border-b border-black text-white">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <Link
            to="/"
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white rounded"
          >
            <span className="surface-silver w-7 h-7 rounded-md text-[#0D0D0F] flex items-center justify-center font-display text-sm font-bold tracking-tight">
              C
            </span>
            <span className="font-display text-base font-bold tracking-tight text-white">
              CONTINUUM
            </span>
          </Link>

          <Link
            to="/register"
            className="btn-white rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap"
          >
            Sign up
          </Link>
        </div>
      </header>

      {/* Layered Paper Login Folio */}
      <main className="flex-1 flex items-center justify-center px-4 py-12 sm:py-16">
        <div className="w-full max-w-md space-y-4">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#52525B] hover:text-[#111113] transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to home</span>
          </Link>

          <div className="surface-paper rounded-xl overflow-hidden">
            <div className="surface-silver border-x-0 border-t-0 px-6 sm:px-8 py-4">
              <p className="text-xs font-medium text-[#3F3F46]">Account Access</p>
            </div>

            <div className="p-6 sm:p-8 space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold tracking-tight text-[#111113]">
                  Log in
                </h1>
                <p className="mt-1.5 text-sm text-[#4A4A4F]">
                  Sign in to open your student application and continue where you left off.
                </p>
              </div>

              {confirmationNotice && (
                <div
                  role="status"
                  className="surface-recessed flex items-start gap-2.5 rounded-lg px-3.5 py-3 text-sm text-[#111113]"
                >
                  <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-[#111113]" aria-hidden="true" />
                  <span>{confirmationNotice}</span>
                </div>
              )}

              {authNotice && (
                <div
                  role="status"
                  className="surface-recessed rounded-lg px-3.5 py-3 text-sm text-[#111113] leading-relaxed"
                >
                  {authNotice}
                </div>
              )}

              {!isSupabaseConfigured ? (
                <div className="space-y-4">
                  <p className="text-sm text-[#4A4A4F] leading-relaxed">
                    Cloud account sign-in is not configured in this environment. You can continue working on your local browser draft directly.
                  </p>
                  <Link
                    to="/app"
                    className="btn-black inline-flex w-full items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold"
                  >
                    Open My Application
                  </Link>
                </div>
              ) : (
                <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
                  <FieldWrapper id="login-email" label="Email address" required>
                    <TextInput
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      required
                      disabled={submitting}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@university.edu"
                    />
                  </FieldWrapper>

                  <FieldWrapper id="login-password" label="Password" required>
                    <TextInput
                      id="login-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      minLength={6}
                      disabled={submitting}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                    />
                  </FieldWrapper>

                  {error && (
                    <div
                      role="alert"
                      className="rounded-lg border border-[#18181B] bg-[#F2F1ED] px-3.5 py-2.5 text-xs font-medium text-[#111113] leading-relaxed space-y-2"
                    >
                      <p>{error}</p>
                      {emailNotConfirmed && (
                        <button
                          type="button"
                          disabled={resending}
                          onClick={() => void handleResendConfirmation()}
                          className="underline underline-offset-4 font-semibold text-[#111113] hover:opacity-75 disabled:opacity-50"
                        >
                          {resending ? 'Sending confirmation link...' : 'Resend confirmation email'}
                        </button>
                      )}
                    </div>
                  )}

                  {resendMessage && (
                    <div
                      role="status"
                      className="surface-recessed rounded-lg px-3.5 py-2.5 text-xs text-[#111113] leading-relaxed"
                    >
                      {resendMessage}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="btn-black w-full rounded-lg px-4 py-2.5 text-sm font-semibold"
                  >
                    {submitting ? 'Logging in...' : 'Log in'}
                  </button>
                </form>
              )}

              <div className="pt-4 border-t border-[#E2E1DC] text-center text-sm text-[#4A4A4F]">
                New to CONTINUUM?{' '}
                <Link
                  to="/register"
                  className="font-semibold text-[#111113] hover:opacity-75 underline underline-offset-4"
                >
                  Sign up
                </Link>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
