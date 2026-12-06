import { ArrowLeft, MailCheck } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FieldWrapper, TextInput } from '../components/FormPrimitives';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function RegisterPage() {
  const navigate = useNavigate();
  const clearAuthNotice = useApplicationStore((s) => s.clearAuthNotice);
  const signUp = useApplicationStore((s) => s.signUp);
  const resendConfirmation = useApplicationStore((s) => s.resendConfirmation);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existingAccountEmail, setExistingAccountEmail] = useState<string | null>(null);
  const [confirmationSentTo, setConfirmationSentTo] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendStatus, setResendStatus] = useState<string | null>(null);

  const submittingRef = useRef(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;

    setError(null);
    setExistingAccountEmail(null);
    setResendStatus(null);
    clearAuthNotice();

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim().toLowerCase();

    if (!trimmedName) {
      setError('Please enter your full name.');
      return;
    }
    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);

    try {
      const res = await signUp(trimmedEmail, password, trimmedName);

      if (!res.ok) {
        if (res.existingAccount) {
          setExistingAccountEmail(trimmedEmail);
        }
        setError(res.error ?? 'Unable to create your account.');
        return;
      }

      if (res.needsConfirmation) {
        setConfirmationSentTo(trimmedEmail);
        return;
      }

      navigate('/app', { replace: true });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to create your account right now. Please try again.'
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (!confirmationSentTo || resending) return;
    setResendStatus(null);
    setResending(true);
    try {
      const res = await resendConfirmation(confirmationSentTo);
      if (res.ok) {
        setResendStatus(
          `Confirmation link re-sent to ${confirmationSentTo}. Please check your inbox and spam folder.`
        );
      } else {
        setResendStatus(res.error ?? 'Unable to resend confirmation email right now.');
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
            to="/login"
            className="btn-white rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap"
          >
            Log in
          </Link>
        </div>
      </header>

      {/* Layered Paper Registration Folio */}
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
              <p className="text-xs font-medium text-[#3F3F46]">
                {confirmationSentTo ? 'Email Verification' : 'New Applicant Registration'}
              </p>
            </div>

            <div className="p-6 sm:p-8 space-y-6">
              {confirmationSentTo ? (
                <div className="space-y-5" role="status">
                  <div className="surface-folder w-11 h-11 rounded-lg text-white flex items-center justify-center">
                    <MailCheck className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-2">
                    <h1 className="font-display text-2xl font-bold tracking-tight text-[#111113]">
                      Confirm your email address
                    </h1>
                    <p className="text-sm text-[#4A4A4F] leading-relaxed">
                      We sent a confirmation link to{' '}
                      <span className="font-semibold text-[#111113]">{confirmationSentTo}</span>.
                      Open that email and click the confirmation link to activate your account, then log in to begin your application.
                    </p>
                  </div>

                  {resendStatus && (
                    <div className="surface-recessed rounded-lg px-3.5 py-2.5 text-xs text-[#111113] leading-relaxed">
                      {resendStatus}
                    </div>
                  )}

                  <div className="pt-1 space-y-3">
                    <Link
                      to="/login"
                      state={{
                        email: confirmationSentTo,
                        confirmationMessage:
                          'After confirming your email from your inbox, log in below to open your application.',
                      }}
                      className="btn-black inline-flex w-full items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold"
                    >
                      Return to Log in
                    </Link>
                    <button
                      type="button"
                      disabled={resending}
                      onClick={() => void handleResendConfirmation()}
                      className="btn-white w-full rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      {resending ? 'Sending confirmation link...' : 'Resend confirmation email'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmationSentTo(null);
                        setResendStatus(null);
                        setPassword('');
                        setConfirmPassword('');
                      }}
                      className="w-full text-center text-xs font-medium text-[#52525B] hover:text-[#111113] transition-colors"
                    >
                      Use a different email address
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    <h1 className="font-display text-2xl font-bold tracking-tight text-[#111113]">
                      Create your account
                    </h1>
                    <p className="mt-1.5 text-sm text-[#4A4A4F]">
                      Start your student application and keep your progress saved across devices.
                    </p>
                  </div>

                  {!isSupabaseConfigured ? (
                    <div className="space-y-4">
                      <p className="text-sm text-[#4A4A4F] leading-relaxed">
                        Cloud account registration is not configured in this environment. You can continue working on your local browser draft directly.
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
                      <FieldWrapper id="register-fullname" label="Full name" required>
                        <TextInput
                          id="register-fullname"
                          type="text"
                          autoComplete="name"
                          required
                          disabled={submitting}
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          placeholder="Your full name"
                        />
                      </FieldWrapper>

                      <FieldWrapper id="register-email" label="Email address" required>
                        <TextInput
                          id="register-email"
                          type="email"
                          autoComplete="email"
                          required
                          disabled={submitting}
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@university.edu"
                        />
                      </FieldWrapper>

                      <FieldWrapper id="register-password" label="Password" required>
                        <TextInput
                          id="register-password"
                          type="password"
                          autoComplete="new-password"
                          required
                          minLength={6}
                          disabled={submitting}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Minimum 6 characters"
                        />
                      </FieldWrapper>

                      <FieldWrapper id="register-confirm-password" label="Confirm password" required>
                        <TextInput
                          id="register-confirm-password"
                          type="password"
                          autoComplete="new-password"
                          required
                          minLength={6}
                          disabled={submitting}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Re-enter your password"
                        />
                      </FieldWrapper>

                      {error && (
                        <div
                          role="alert"
                          className="rounded-lg border border-[#18181B] bg-[#F2F1ED] px-3.5 py-2.5 text-xs font-medium text-[#111113] leading-relaxed space-y-2"
                        >
                          <p>{error}</p>
                          {existingAccountEmail && (
                            <Link
                              to="/login"
                              state={{ email: existingAccountEmail }}
                              className="inline-block underline underline-offset-4 font-semibold text-[#111113] hover:opacity-75"
                            >
                              Log in with {existingAccountEmail}
                            </Link>
                          )}
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={submitting}
                        className="btn-black w-full rounded-lg px-4 py-2.5 text-sm font-semibold"
                      >
                        {submitting ? 'Creating account...' : 'Sign up'}
                      </button>
                    </form>
                  )}

                  <div className="pt-4 border-t border-[#E2E1DC] text-center text-sm text-[#4A4A4F]">
                    Already have an account?{' '}
                    <Link
                      to="/login"
                      className="font-semibold text-[#111113] hover:opacity-75 underline underline-offset-4"
                    >
                      Log in
                    </Link>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
