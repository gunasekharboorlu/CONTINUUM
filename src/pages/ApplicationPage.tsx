import { ArrowLeft, ArrowRight, Check, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { StatusIndicator } from '../components/StatusIndicator';
import { DocumentsSection } from '../components/sections/DocumentsSection';
import { EducationDetailsSection } from '../components/sections/EducationDetailsSection';
import { PersonalDetailsSection } from '../components/sections/PersonalDetailsSection';
import { ReviewSubmitSection } from '../components/sections/ReviewSubmitSection';
import { SkillsProjectsSection } from '../components/sections/SkillsProjectsSection';
import { useApplicationStore } from '../stores/useApplicationStore';
import { APPLICATION_SECTIONS, type SectionId } from '../types/application';
import { evaluateApplicationCompletion } from '../utils/completion';

export function ApplicationPage() {
  const isHydrating = useApplicationStore((s) => s.isHydrating);
  const hydrationError = useApplicationStore((s) => s.hydrationError);
  const record = useApplicationStore((s) => s.record);
  const syncIndicator = useApplicationStore((s) => s.syncIndicator);
  const setCurrentSection = useApplicationStore((s) => s.setCurrentSection);
  const captureScrollPosition = useApplicationStore((s) => s.captureScrollPosition);
  const flushPendingCapture = useApplicationStore((s) => s.flushPendingCapture);

  const restoredRecordIdRef = useRef<string | null>(null);
  const previousSectionRef = useRef<SectionId | null>(null);
  const isRestoringScrollRef = useRef(false);

  const currentSection: SectionId = record?.workingContext.currentSection ?? 1;
  const completion = useMemo(
    () => (record ? evaluateApplicationCompletion(record.formData) : null),
    [record?.formData]
  );

  // Reset restoration state whenever hydration starts so a switched record restores cleanly
  useEffect(() => {
    if (isHydrating) {
      restoredRecordIdRef.current = null;
      previousSectionRef.current = null;
    }
  }, [isHydrating]);

  // Automatically restore scroll position and last focused input whenever a record loads or switches
  useEffect(() => {
    if (isHydrating || !record) return;

    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }

    const targetScroll =
      record.workingContext.sectionScrollPositions[currentSection] ??
      record.workingContext.scrollPosition ??
      0;

    let outerRaf = 0;
    let innerRaf = 0;
    let releaseTimer: ReturnType<typeof setTimeout> | null = null;

    if (restoredRecordIdRef.current !== record.id) {
      restoredRecordIdRef.current = record.id;
      previousSectionRef.current = currentSection;
      isRestoringScrollRef.current = true;

      outerRaf = requestAnimationFrame(() => {
        innerRaf = requestAnimationFrame(() => {
          window.scrollTo({ top: targetScroll, behavior: 'auto' });
          const lastField = record.workingContext.lastActiveField;
          if (lastField) {
            const el = document.querySelector<HTMLElement>(
              `[data-field-id="${CSS.escape(lastField)}"]`
            );
            if (el) {
              el.focus({ preventScroll: true });
            }
          }
          releaseTimer = setTimeout(() => {
            isRestoringScrollRef.current = false;
          }, 120);
        });
      });

      return () => {
        cancelAnimationFrame(outerRaf);
        cancelAnimationFrame(innerRaf);
        if (releaseTimer) clearTimeout(releaseTimer);
      };
    }

    if (previousSectionRef.current !== currentSection) {
      previousSectionRef.current = currentSection;
      isRestoringScrollRef.current = true;
      outerRaf = requestAnimationFrame(() => {
        window.scrollTo({ top: targetScroll, behavior: 'auto' });
        releaseTimer = setTimeout(() => {
          isRestoringScrollRef.current = false;
        }, 120);
      });

      return () => {
        cancelAnimationFrame(outerRaf);
        if (releaseTimer) clearTimeout(releaseTimer);
      };
    }
  }, [isHydrating, record?.id, currentSection]);

  // Continuously capture scroll position in the background
  useEffect(() => {
    if (isHydrating || !record) return;

    const handleScroll = () => {
      if (isRestoringScrollRef.current) return;
      captureScrollPosition(currentSection, window.scrollY);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [isHydrating, record?.id, currentSection, captureScrollPosition]);

  // Minimal loading state BEFORE showing the editable form (prevents empty-form flash)
  if (isHydrating || !record) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center">
        <Loader2
          className="w-6 h-6 text-[#111113] animate-spin mb-3"
          aria-hidden="true"
        />
        <p className="text-sm font-medium text-[#27272A]">
          Loading application...
        </p>
      </div>
    );
  }

  if (hydrationError) {
    return (
      <div className="surface-paper rounded-xl p-6 text-center space-y-3 border-[#18181B]">
        <p className="text-sm font-semibold text-[#111113]">
          Unable to open your application
        </p>
        <p className="text-sm text-[#4A4A4F]">{hydrationError}</p>
      </div>
    );
  }

  const sectionMeta =
    APPLICATION_SECTIONS.find((s) => s.id === currentSection) ??
    APPLICATION_SECTIONS[0];
  const activeCompletion = completion ?? evaluateApplicationCompletion(record.formData);

  const handleGoToSection = async (next: SectionId) => {
    await flushPendingCapture();
    setCurrentSection(next);
  };

  const handlePrevious = () => {
    if (currentSection > 1) {
      void handleGoToSection((currentSection - 1) as SectionId);
    }
  };

  const handleNext = () => {
    if (currentSection < 5) {
      void handleGoToSection((currentSection + 1) as SectionId);
    }
  };

  return (
    <div className="space-y-6">
      {/* Compact Mobile / Tablet Monochrome Stepper */}
      <div className="lg:hidden surface-paper rounded-xl p-4">
        <div className="flex items-center justify-between text-xs text-[#4A4A4F] mb-2.5">
          <span className="font-medium text-[#111113]">
            Section {currentSection} of 5 · {sectionMeta.title}
          </span>
          <span className="font-mono font-semibold text-[#111113] tabular-nums">
            {activeCompletion.overallPercentage}%
          </span>
        </div>
        <div className="grid grid-cols-5 gap-2">
          {APPLICATION_SECTIONS.map((sec) => {
            const isCurrent = sec.id === currentSection;
            const isDone = activeCompletion.sections[sec.id].isComplete;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => void handleGoToSection(sec.id)}
                aria-label={`Section ${sec.id}: ${sec.title}`}
                className={`h-2.5 rounded-full transition-colors ${
                  isCurrent || isDone
                    ? 'track-fill-black'
                    : 'track-recessed'
                }`}
              />
            );
          })}
        </div>
      </div>

      {/* Layered Physical Paper Dossier Workspace */}
      <div className="surface-paper rounded-xl overflow-hidden">
        {/* Brushed Silver Section Meta Strip */}
        <div className="surface-silver border-x-0 border-t-0 px-5 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#3F3F46]">
          <div className="flex items-center gap-2">
            <span className="font-mono tabular-nums font-semibold text-[#111113]">
              Section {sectionMeta.id} of 5
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums font-medium">
              {activeCompletion.overallPercentage}% complete
            </span>
          </div>
          <StatusIndicator status={syncIndicator} />
        </div>

        {/* Section Title Header */}
        <div className="px-5 sm:px-8 pt-6 pb-5 border-b border-[#E2E1DC]">
          <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#111113]">
            {sectionMeta.title}
          </h1>
          <p className="mt-1 text-sm text-[#4A4A4F]">{sectionMeta.description}</p>
        </div>

        {/* Active Section Form Body */}
        <div className="px-5 sm:px-8 py-6 sm:py-8">
          {currentSection === 1 && <PersonalDetailsSection />}
          {currentSection === 2 && <EducationDetailsSection />}
          {currentSection === 3 && <SkillsProjectsSection />}
          {currentSection === 4 && <DocumentsSection />}
          {currentSection === 5 && <ReviewSubmitSection />}
        </div>

        {/* Brushed Silver Tactile Navigation Footer */}
        <div className="surface-silver border-x-0 border-b-0 px-5 sm:px-8 py-4 flex items-center justify-between gap-4">
          <button
            type="button"
            disabled={currentSection === 1}
            onClick={handlePrevious}
            className="btn-white inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Previous</span>
          </button>

          <div className="hidden sm:flex items-center gap-1.5 text-xs text-[#3F3F46]">
            {activeCompletion.sections[currentSection].isComplete && currentSection < 5 ? (
              <span className="inline-flex items-center gap-1.5 text-[#111113] font-semibold">
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Section complete</span>
              </span>
            ) : (
              <span className="tabular-nums font-medium">
                {currentSection < 5
                  ? `${activeCompletion.sections[currentSection].completedCount} of ${activeCompletion.sections[currentSection].totalCount} required items filled`
                  : record.workingContext.workflowStatus === 'submitted'
                    ? 'Submitted'
                    : 'Final review'}
              </span>
            )}
          </div>

          {currentSection < 5 ? (
            <button
              type="button"
              onClick={handleNext}
              className="btn-black inline-flex items-center gap-2 rounded-lg px-5 py-2 text-sm font-semibold whitespace-nowrap"
            >
              <span>Save and Continue</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleGoToSection(1)}
              className="btn-white inline-flex items-center rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap"
            >
              Back to Section 1
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
