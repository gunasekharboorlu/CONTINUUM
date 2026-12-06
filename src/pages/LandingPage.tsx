import { ArrowRight, Check } from 'lucide-react';
import { Link } from 'react-router-dom';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';

const PREVIEW_SECTIONS = [
  { id: '01', title: 'Personal Details', detail: 'Identity, contact, and residential details', done: true },
  { id: '02', title: 'Education', detail: 'Academic institution, program, and GPA', done: true },
  { id: '03', title: 'Skills & Projects', detail: 'Technical skills, coursework, and projects', active: true },
  { id: '04', title: 'Documents', detail: 'Transcripts, resume, and ID verification', done: false },
  { id: '05', title: 'Review & Submit', detail: 'Final verification and submission', done: false },
];

const CAPABILITIES = [
  {
    number: '01',
    title: 'Automatic cross-device continuity',
    description:
      'Sign in from a campus computer, personal laptop, or phone to reopen the exact section, fields, and documents you left off on.',
  },
  {
    number: '02',
    title: 'Local-first offline protection',
    description:
      'Every keystroke is stored in your browser immediately. If your connection drops mid-application, your draft stays safe and syncs once you reconnect.',
  },
  {
    number: '03',
    title: 'Private student document storage',
    description:
      'Uploaded transcripts, resumes, and profile photos are stored privately under your account and remain accessible wherever you sign in.',
  },
];

export function LandingPage() {
  const authNotice = useApplicationStore((s) => s.authNotice);
  const clearAuthNotice = useApplicationStore((s) => s.clearAuthNotice);

  return (
    <div className="min-h-screen flex flex-col surface-canvas text-[#111113]">
      {/* Matte Black Top Navigation Bar */}
      <header className="sticky top-0 z-30 h-16 surface-matte-black border-b border-black text-white">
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

          <nav aria-label="Account access" className="flex items-center gap-3 shrink-0">
            <Link
              to="/login"
              className="rounded-lg px-3.5 py-2 text-sm font-medium text-[#E4E4E7] hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Log in
            </Link>
            <Link
              to="/register"
              className="btn-white rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap"
            >
              Sign up
            </Link>
          </nav>
        </div>
      </header>

      {/* Monochrome Session Notice Banner */}
      {authNotice && (
        <div className="surface-silver border-x-0 border-t-0 px-4 sm:px-6 lg:px-8 py-3">
          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-[#111113]">{authNotice}</p>
            <div className="flex items-center gap-4 shrink-0">
              <Link
                to="/login"
                className="text-sm font-semibold text-[#0B0B0C] underline underline-offset-4 hover:opacity-75"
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

      {/* Main Content */}
      <main className="flex-1">
        {/* Matte Black Obsidian Hero with Embossed Ivory Paper Dossier */}
        <section className="surface-matte-black border-b border-black text-white">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-20 lg:py-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-10 items-center">
              <div className="lg:col-span-7 space-y-6">
                <p className="text-xs font-medium tracking-wide text-[#B8B8BE]">
                  Student Application Portal
                </p>
                <h1 className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-white leading-[1.1] max-w-2xl [text-wrap:balance]">
                  Complete your application without losing your place.
                </h1>
                <p className="text-base sm:text-lg text-[#D4D4D8] leading-relaxed max-w-xl">
                  Draft your personal details, academic history, projects, and supporting documents in one structured workspace. Start on your laptop, keep working offline, and resume on your phone whenever you are ready.
                </p>

                <div className="flex flex-wrap items-center gap-3.5 pt-2">
                  <Link
                    to="/register"
                    className="btn-white inline-flex items-center justify-center gap-2 rounded-lg px-6 py-3 text-sm font-semibold whitespace-nowrap"
                  >
                    <span>Sign up</span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </Link>
                  <Link
                    to="/login"
                    className="inline-flex items-center justify-center rounded-lg border border-white/25 bg-white/5 px-6 py-3 text-sm font-semibold text-white hover:bg-white/12 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  >
                    Log in
                  </Link>
                  {!isSupabaseConfigured && (
                    <Link
                      to="/app"
                      className="inline-flex items-center justify-center rounded-lg px-4 py-3 text-sm font-medium text-[#D4D4D8] hover:text-white underline underline-offset-4 whitespace-nowrap"
                    >
                      Continue with local draft
                    </Link>
                  )}
                </div>
              </div>

              {/* Layered Ivory Paper Dossier Preview */}
              <div className="lg:col-span-5">
                <div className="surface-paper rounded-xl overflow-hidden text-[#111113]">
                  {/* Brushed Silver Binding Strip */}
                  <div className="surface-silver border-x-0 border-t-0 px-5 py-3.5 flex items-center justify-between">
                    <div>
                      <p className="text-xs font-medium text-[#4A4A4F]">Application Dossier</p>
                      <p className="text-sm font-semibold text-[#111113] mt-0.5">
                        5 Structured Sections
                      </p>
                    </div>
                    <span className="font-mono text-xs font-semibold text-[#111113] tabular-nums">
                      40%
                    </span>
                  </div>

                  <div className="p-5 space-y-4">
                    {/* Recessed monochrome progress bar */}
                    <div className="track-recessed h-2 w-full rounded-full overflow-hidden p-[1px]">
                      <div className="track-fill-black h-full w-2/5 rounded-full" />
                    </div>

                    <ol className="space-y-2">
                      {PREVIEW_SECTIONS.map((section) => (
                        <li
                          key={section.id}
                          className={`flex items-start gap-3 rounded-lg px-3.5 py-2.5 border ${
                            section.active
                              ? 'surface-sheet border-[#111113]'
                              : 'bg-[#F6F5F1] border-[#DDDCD7]'
                          }`}
                        >
                          <span
                            className={`mt-0.5 w-5 h-5 rounded-full text-[11px] font-mono tabular-nums flex items-center justify-center shrink-0 ${
                              section.done
                                ? 'bg-[#111113] text-white'
                                : section.active
                                  ? 'surface-folder text-white'
                                  : 'border border-[#A1A1AA] bg-white text-[#52525B]'
                            }`}
                          >
                            {section.done ? (
                              <Check className="w-3 h-3" aria-hidden="true" />
                            ) : (
                              section.id
                            )}
                          </span>
                          <div className="min-w-0">
                            <p
                              className={`text-sm leading-tight ${
                                section.active
                                  ? 'font-semibold text-[#0B0B0C]'
                                  : 'font-medium text-[#27272A]'
                              }`}
                            >
                              {section.title}
                            </p>
                            <p className="text-xs text-[#59595E] mt-0.5">{section.detail}</p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Soft Ivory Paper Capabilities Section */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-18">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
            <div className="lg:col-span-4 space-y-3">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#111113] [text-wrap:balance]">
                Built for uninterrupted student work
              </h2>
              <p className="text-sm text-[#4A4A4F] leading-relaxed">
                Admissions forms take multiple sessions to prepare carefully. CONTINUUM keeps your work intact across devices and network conditions.
              </p>
            </div>

            <div className="lg:col-span-8 surface-paper rounded-xl divide-y divide-[#DFDED9] overflow-hidden">
              {CAPABILITIES.map((item) => (
                <div
                  key={item.number}
                  className="p-5 sm:p-6 grid grid-cols-1 sm:grid-cols-12 gap-3 sm:gap-6 items-baseline"
                >
                  <span className="sm:col-span-2 font-mono text-xs font-semibold text-[#111113] tabular-nums">
                    {item.number}
                  </span>
                  <div className="sm:col-span-10 space-y-1.5">
                    <h3 className="text-sm font-semibold text-[#111113]">{item.title}</h3>
                    <p className="text-sm text-[#4A4A4F] leading-relaxed">{item.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Matte Black Footer */}
      <footer className="surface-matte-black border-t border-black text-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="font-display text-sm font-bold tracking-tight text-white">
              CONTINUUM
            </span>
            <span className="text-[#52525B]" aria-hidden="true">
              |
            </span>
            <span className="text-xs text-[#A1A1AA]">
              Student Application Portal
            </span>
          </div>
          <div className="flex items-center gap-5 text-xs font-medium text-[#D4D4D8]">
            <Link to="/login" className="hover:text-white transition-colors">
              Log in
            </Link>
            <Link to="/register" className="hover:text-white transition-colors">
              Sign up
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
