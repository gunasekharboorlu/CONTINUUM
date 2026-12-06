import { AlertCircle, CheckCircle2, ExternalLink, Pencil } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApplicationStore } from '../../stores/useApplicationStore';
import type { DocumentCategory, SectionId } from '../../types/application';
import { evaluateApplicationCompletion } from '../../utils/completion';
import { formatFileSize, formatTimestamp, sanitizeExternalUrl } from '../../utils/format';

const CATEGORY_LABELS: Record<DocumentCategory, string> = {
  profile_photo: 'Profile photograph',
  resume: 'Resume / CV',
  academic_certificate: 'Academic certificate',
  supporting_document: 'Supporting document',
};

function ReviewField({ label, value }: { label: string; value: string }) {
  const empty = !value || value.trim().length === 0;
  return (
    <div>
      <dt className="text-xs text-[#59595E]">{label}</dt>
      <dd className={`mt-1 text-sm ${empty ? 'text-[#7E7E82] italic' : 'text-[#111113] font-medium'}`}>
        {empty ? 'Not provided' : value}
      </dd>
    </div>
  );
}

export function ReviewSubmitSection() {
  const record = useApplicationStore((s) => s.record);
  const setCurrentSection = useApplicationStore((s) => s.setCurrentSection);
  const submitApplication = useApplicationStore((s) => s.submitApplication);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!confirmOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submittingRef.current) {
        setConfirmOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmOpen]);

  if (!record) return null;

  const { formData, workingContext } = record;
  const isSubmitted = workingContext.workflowStatus === 'submitted';
  const report = evaluateApplicationCompletion(formData);

  const handleConfirmSubmit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await submitApplication();
      if (!result.ok) {
        setSubmitError(result.error ?? 'Unable to submit application.');
        return;
      }
      setConfirmOpen(false);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const renderEditButton = (sectionId: SectionId, label: string) => {
    if (isSubmitted) return null;
    return (
      <button
        type="button"
        onClick={() => setCurrentSection(sectionId)}
        className="btn-silver inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
      >
        <Pencil className="w-3 h-3" aria-hidden="true" />
        <span>Edit {label}</span>
      </button>
    );
  };

  return (
    <div className="space-y-8">
      {/* Submission Confirmation Banner (Matte Black Plaque) */}
      {isSubmitted && (
        <div className="surface-folder rounded-xl p-5 text-white">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-white mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-semibold text-white">
                Application submitted
              </h3>
              <p className="text-sm text-[#D4D4D8] mt-1">
                Your application was recorded on{' '}
                <span className="font-mono text-xs tabular-nums text-white">
                  {formatTimestamp(workingContext.submittedAt)}
                </span>
                . Your submitted details are preserved below for your records.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Missing Requirements Callout (Recessed Monochrome Tray) */}
      {!isSubmitted && !report.isReadyToSubmit && (
        <div className="surface-recessed rounded-xl p-5">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-[#111113] mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-[#111113]">
                Complete remaining items before submitting
              </h3>
              <p className="text-xs text-[#4A4A4F] mt-1">
                Incomplete applications cannot be submitted. Return to any section below to finish missing fields.
              </p>
              <div className="mt-3 space-y-2.5">
                {report.missingSummary.map((item) => (
                  <div
                    key={item.sectionId}
                    className="flex flex-wrap items-baseline justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-[#111113]">
                        Section {item.sectionId} ({item.sectionTitle}):
                      </span>{' '}
                      <span className="text-[#3F3F46]">
                        {item.missingFields.join(', ')}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCurrentSection(item.sectionId)}
                      className="font-semibold text-[#111113] underline underline-offset-2 hover:opacity-75 whitespace-nowrap"
                    >
                      Go to section
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Section 1 Summary */}
      <section className="space-y-4">
        <div className="flex items-center justify-between border-b border-[#DFDED9] pb-2.5">
          <h3 className="text-sm font-semibold text-[#111113]">
            1. Personal Details
          </h3>
          {renderEditButton(1, 'Personal')}
        </div>
        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4">
          <ReviewField label="Full name" value={formData.personal.fullName} />
          <ReviewField label="Date of birth" value={formData.personal.dateOfBirth} />
          <ReviewField label="Gender" value={formData.personal.gender} />
          <ReviewField label="Email address" value={formData.personal.email} />
          <ReviewField label="Mobile number" value={formData.personal.mobileNumber} />
          <ReviewField
            label="Residential address"
            value={[
              formData.personal.address,
              formData.personal.city,
              formData.personal.state,
              formData.personal.postalCode,
            ]
              .filter(Boolean)
              .join(', ')}
          />
        </dl>
      </section>

      {/* Section 2 Summary */}
      <section className="space-y-4">
        <div className="flex items-center justify-between border-b border-[#DFDED9] pb-2.5">
          <h3 className="text-sm font-semibold text-[#111113]">
            2. Education Details
          </h3>
          {renderEditButton(2, 'Education')}
        </div>
        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4">
          <ReviewField label="College name" value={formData.education.collegeName} />
          <ReviewField label="University" value={formData.education.university} />
          <ReviewField label="Degree" value={formData.education.degree} />
          <ReviewField label="Branch / Specialization" value={formData.education.branch} />
          <ReviewField
            label="Academic year & semester"
            value={[
              formData.education.currentAcademicYear,
              formData.education.currentSemester,
            ]
              .filter(Boolean)
              .join(' · ')}
          />
          <ReviewField
            label="CGPA & graduation year"
            value={[
              formData.education.cgpa ? `CGPA ${formData.education.cgpa}` : '',
              formData.education.graduationYear
                ? `Class of ${formData.education.graduationYear}`
                : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        </dl>
      </section>

      {/* Section 3 Summary */}
      <section className="space-y-4">
        <div className="flex items-center justify-between border-b border-[#DFDED9] pb-2.5">
          <h3 className="text-sm font-semibold text-[#111113]">
            3. Skills and Projects
          </h3>
          {renderEditButton(3, 'Skills & Projects')}
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-4">
          <ReviewField
            label="Technical skills"
            value={formData.skillsAndProjects.skills
              .filter((s) => s.category === 'technical')
              .map((s) => s.name)
              .join(', ')}
          />
          <ReviewField
            label="Programming languages"
            value={formData.skillsAndProjects.skills
              .filter((s) => s.category === 'language')
              .map((s) => s.name)
              .join(', ')}
          />
          <ReviewField
            label="Frameworks and technologies"
            value={formData.skillsAndProjects.skills
              .filter((s) => s.category === 'framework')
              .map((s) => s.name)
              .join(', ')}
          />
        </dl>

        <div className="pt-2">
          <p className="text-xs text-[#59595E] mb-2">Projects</p>
          {formData.skillsAndProjects.projects.length > 0 ? (
            <div className="divide-y divide-[#DFDED9] border border-[#D4D3CE] rounded-lg bg-[#FAF9F6]">
              {formData.skillsAndProjects.projects.map((proj) => {
                const safeLink = sanitizeExternalUrl(proj.link);
                return (
                <div key={proj.id} className="p-3.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-sm font-semibold text-[#111113]">
                      {proj.title}
                    </p>
                    {safeLink && (
                      <a
                        href={safeLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#111113] hover:underline whitespace-nowrap shrink-0"
                      >
                        <span>Link</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                  <p className="text-sm text-[#4A4A4F] mt-1 leading-relaxed">
                    {proj.description}
                  </p>
                  {proj.technologies && (
                    <p className="text-xs text-[#59595E] mt-1.5">
                      Technologies: {proj.technologies}
                    </p>
                  )}
                </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-[#7E7E82] italic">No projects added</p>
          )}
        </div>

        <div className="pt-1">
          <p className="text-xs text-[#59595E] mb-1">Achievements</p>
          <p
            className={`text-sm leading-relaxed whitespace-pre-line ${
              formData.skillsAndProjects.achievements.trim()
                ? 'text-[#111113]'
                : 'text-[#7E7E82] italic'
            }`}
          >
            {formData.skillsAndProjects.achievements.trim() || 'Not provided'}
          </p>
        </div>
      </section>

      {/* Section 4 Summary */}
      <section className="space-y-4">
        <div className="flex items-center justify-between border-b border-[#DFDED9] pb-2.5">
          <h3 className="text-sm font-semibold text-[#111113]">4. Documents</h3>
          {renderEditButton(4, 'Documents')}
        </div>

        {formData.documents.length > 0 ? (
          <ul className="divide-y divide-[#DFDED9] border border-[#D4D3CE] rounded-lg bg-[#FAF9F6]">
            {formData.documents.map((doc) => (
              <li
                key={doc.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <span className="font-medium text-[#111113]">{doc.name}</span>
                  <span className="text-[#8F8E89] mx-2" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-xs text-[#59595E]">
                    {CATEGORY_LABELS[doc.category]}
                  </span>
                </div>
                <span className="font-mono text-xs text-[#59595E] tabular-nums shrink-0">
                  {formatFileSize(doc.size)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#7E7E82] italic">No documents attached</p>
        )}
      </section>

      {/* Final Submit Action */}
      {!isSubmitted && (
        <div className="pt-6 border-t border-[#DFDED9] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <p className="text-xs text-[#59595E] leading-relaxed max-w-lg">
            By submitting, you confirm that all personal, academic, and supporting records provided in this application are accurate.
          </p>
          <button
            type="button"
            disabled={!report.isReadyToSubmit}
            onClick={() => setConfirmOpen(true)}
            className="btn-black rounded-lg px-6 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0"
          >
            Submit Application
          </button>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-submit-title"
        >
          <div className="surface-paper w-full max-w-md rounded-xl overflow-hidden">
            <div className="surface-silver border-x-0 border-t-0 px-6 py-3.5">
              <p className="text-xs font-medium text-[#3F3F46]">Final Confirmation</p>
            </div>
            <div className="p-6 space-y-4">
              <h3
                id="confirm-submit-title"
                className="font-display text-lg font-semibold text-[#111113]"
              >
                Confirm application submission
              </h3>
              <p className="text-sm text-[#4A4A4F] leading-relaxed">
                Once submitted, your application fields will be locked for review. Make sure all details and documents are complete.
              </p>

              {submitError && (
                <p className="text-xs font-medium text-[#111113]" role="alert">
                  {submitError}
                </p>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setConfirmOpen(false)}
                  className="btn-white rounded-lg px-4 py-2 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleConfirmSubmit()}
                  className="btn-black rounded-lg px-4 py-2 text-sm font-semibold"
                >
                  {submitting ? 'Submitting...' : 'Confirm and Submit'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
