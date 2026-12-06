import { CheckCircle2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApplicationStore } from '../stores/useApplicationStore';
import type { ConflictRecord, FieldConflict } from '../types/application';
import { formatTimestamp } from '../utils/format';

function ConflictResolutionCard({ conflict }: { conflict: ConflictRecord }) {
  const resolveConflict = useApplicationStore((s) => s.resolveConflict);

  const [choices, setChoices] = useState<FieldConflict[]>(() =>
    conflict.conflicts.map((item) => ({ ...item }))
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    setChoices(conflict.conflicts.map((item) => ({ ...item })));
  }, [conflict]);

  const setFieldChoice = (fieldPath: string, resolution: 'local' | 'cloud') => {
    setChoices((prev) =>
      prev.map((item) =>
        item.fieldPath === fieldPath ? { ...item, resolution } : item
      )
    );
  };

  const chooseAll = (resolution: 'local' | 'cloud') => {
    setChoices((prev) => prev.map((item) => ({ ...item, resolution })));
  };

  const allChosen = choices.every((c) => c.resolution !== null);

  const handleApplyResolution = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await resolveConflict(conflict.id, choices);
      if (!res.ok) {
        setError(res.error ?? 'Could not apply conflict resolution.');
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="surface-paper rounded-xl overflow-hidden">
      <div className="surface-silver border-x-0 border-t-0 px-5 sm:px-6 py-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-[#111113]">
            Conflicting edits detected
          </h2>
          <p className="text-xs text-[#4A4A4F] mt-1">
            Local version{' '}
            <span className="font-mono tabular-nums font-semibold text-[#111113]">
              v{conflict.localVersion}
            </span>{' '}
            ({formatTimestamp(conflict.localEditedAt)}) vs Cloud version{' '}
            <span className="font-mono tabular-nums font-semibold text-[#111113]">
              v{conflict.cloudVersion}
            </span>{' '}
            ({formatTimestamp(conflict.cloudEditedAt)})
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => chooseAll('local')}
            className="btn-white rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
          >
            Select all local
          </button>
          <button
            type="button"
            onClick={() => chooseAll('cloud')}
            className="btn-white rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
          >
            Select all cloud
          </button>
        </div>
      </div>

      {conflict.autoMergedFields.length > 0 && (
        <div className="surface-recessed border-x-0 border-t-0 px-5 sm:px-6 py-3.5 text-xs text-[#4A4A4F]">
          <span className="font-semibold text-[#111113]">
            Non-conflicting fields preserved automatically:
          </span>{' '}
          {conflict.autoMergedFields.join(', ')}
        </div>
      )}

      <div className="divide-y divide-[#E2E1DC]">
        {choices.map((field) => (
          <div key={field.fieldPath} className="p-5 sm:p-6 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#111113]">{field.label}</h3>
              <span className="text-xs text-[#59595E]">{field.sectionTitle}</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setFieldChoice(field.fieldPath, 'local')}
                className={`text-left rounded-lg border p-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0C] ${
                  field.resolution === 'local'
                    ? 'surface-sheet border-[#111113] ring-1 ring-[#111113]'
                    : 'bg-[#F8F7F4] border-[#D4D3CE] hover:border-[#8F8E89]'
                }`}
              >
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-semibold text-[#27272A]">This device</span>
                  {field.resolution === 'local' && (
                    <span className="font-mono font-semibold text-[#111113]">Selected</span>
                  )}
                </div>
                <p className="text-sm text-[#111113] break-words whitespace-pre-wrap">
                  {field.localDisplay}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setFieldChoice(field.fieldPath, 'cloud')}
                className={`text-left rounded-lg border p-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0C] ${
                  field.resolution === 'cloud'
                    ? 'surface-sheet border-[#111113] ring-1 ring-[#111113]'
                    : 'bg-[#F8F7F4] border-[#D4D3CE] hover:border-[#8F8E89]'
                }`}
              >
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-semibold text-[#27272A]">Other device (Cloud)</span>
                  {field.resolution === 'cloud' && (
                    <span className="font-mono font-semibold text-[#111113]">Selected</span>
                  )}
                </div>
                <p className="text-sm text-[#111113] break-words whitespace-pre-wrap">
                  {field.cloudDisplay}
                </p>
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="surface-silver border-x-0 border-b-0 px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
        {error ? (
          <p className="text-xs font-semibold text-[#111113]" role="alert">
            {error}
          </p>
        ) : (
          <p className="text-xs text-[#3F3F46]">
            Select a value for each field above to safely merge your application.
          </p>
        )}

        <button
          type="button"
          disabled={!allChosen || submitting}
          onClick={() => void handleApplyResolution()}
          className="btn-black rounded-lg px-5 py-2 text-sm font-semibold whitespace-nowrap"
        >
          {submitting ? 'Applying merge...' : 'Apply resolution'}
        </button>
      </div>
    </div>
  );
}

export function ConflictsPage() {
  const unresolvedConflicts = useApplicationStore((s) => s.unresolvedConflicts);
  const isHydrating = useApplicationStore((s) => s.isHydrating);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#111113]">
          Conflicts
        </h1>
        <p className="mt-1 text-sm text-[#4A4A4F]">
          When the same application fields are edited independently on two devices, choose which values to keep here.
        </p>
      </div>

      {isHydrating ? (
        <div className="surface-paper rounded-xl p-8 text-center text-sm text-[#59595E]">
          Checking application state...
        </div>
      ) : unresolvedConflicts.length === 0 ? (
        <div className="surface-paper rounded-xl p-8 sm:p-10 text-center space-y-3">
          <div className="surface-folder w-11 h-11 rounded-lg text-white flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
          </div>
          <h2 className="text-base font-semibold text-[#111113]">
            No conflicts found
          </h2>
          <p className="text-sm text-[#4A4A4F] max-w-md mx-auto">
            Your application draft is consistent with no conflicting edits requiring review.
          </p>
          <div className="pt-2">
            <Link
              to="/app"
              className="btn-black inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold"
            >
              Return to Application
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {unresolvedConflicts.map((conflict) => (
            <ConflictResolutionCard key={conflict.id} conflict={conflict} />
          ))}
        </div>
      )}
    </div>
  );
}
