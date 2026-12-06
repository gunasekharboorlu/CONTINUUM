import { Download, FileText, Folder, Image as ImageIcon, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useApplicationStore } from '../../stores/useApplicationStore';
import type { DocumentCategory, DocumentMetadata, LocalDocumentRecord } from '../../types/application';
import { formatFileSize } from '../../utils/format';

interface DocumentSlotConfig {
  category: DocumentCategory;
  title: string;
  description: string;
  accept: string;
  allowedExtensions: string[];
  allowedMimeTypes: string[];
  formatLabel: string;
  required: boolean;
  multiple: boolean;
  maxSizeMb: number;
}

const DOCUMENT_SLOTS: DocumentSlotConfig[] = [
  {
    category: 'profile_photo',
    title: 'Profile photograph',
    description: 'Recent passport-style photograph in JPG, PNG, or WebP format.',
    accept: 'image/jpeg,image/png,image/webp',
    allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp'],
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    formatLabel: 'JPG, PNG, or WebP',
    required: true,
    multiple: false,
    maxSizeMb: 5,
  },
  {
    category: 'resume',
    title: 'Resume / Curriculum Vitae',
    description: 'Current academic and project resume in PDF or Word format.',
    accept: '.pdf,.doc,.docx,application/pdf',
    allowedExtensions: ['.pdf', '.doc', '.docx'],
    allowedMimeTypes: [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    formatLabel: 'PDF, DOC, or DOCX',
    required: true,
    multiple: false,
    maxSizeMb: 10,
  },
  {
    category: 'academic_certificate',
    title: 'Academic certificates',
    description: 'Transcripts, grade sheets, or degree certificates (one or more files).',
    accept: '.pdf,image/jpeg,image/png,application/pdf',
    allowedExtensions: ['.pdf', '.jpg', '.jpeg', '.png'],
    allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png'],
    formatLabel: 'PDF, JPG, or PNG',
    required: true,
    multiple: true,
    maxSizeMb: 10,
  },
  {
    category: 'supporting_document',
    title: 'Other supporting documents',
    description: 'Optional letters of recommendation, award certificates, or portfolio PDFs.',
    accept: '.pdf,.doc,.docx,image/jpeg,image/png,application/pdf',
    allowedExtensions: ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png'],
    allowedMimeTypes: [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/jpeg',
      'image/png',
    ],
    formatLabel: 'PDF, DOC, DOCX, JPG, or PNG',
    required: false,
    multiple: true,
    maxSizeMb: 10,
  },
];

function validateFileForSlot(slot: DocumentSlotConfig, file: File): string | null {
  if (file.size <= 0) {
    return `${file.name} is empty (0 bytes) and cannot be attached.`;
  }
  const maxBytes = slot.maxSizeMb * 1024 * 1024;
  if (file.size > maxBytes) {
    return `${file.name} exceeds the ${slot.maxSizeMb} MB file size limit.`;
  }

  const lowerName = file.name.toLowerCase();
  const hasAllowedExtension = slot.allowedExtensions.some((ext) => lowerName.endsWith(ext));
  const mime = (file.type || '').toLowerCase();
  const hasAllowedMime = mime !== '' && slot.allowedMimeTypes.includes(mime);

  // Reject files whose extension is disallowed, OR whose declared MIME type disagrees with allowed types
  if (!hasAllowedExtension) {
    return `${file.name} is not a supported file type. Allowed formats: ${slot.formatLabel}.`;
  }
  if (mime !== '' && mime !== 'application/octet-stream' && !hasAllowedMime) {
    return `${file.name} has an unsupported content type (${mime}). Allowed formats: ${slot.formatLabel}.`;
  }

  return null;
}

function uploadStatusLabel(doc: DocumentMetadata): { text: string; className: string } {
  switch (doc.uploadStatus) {
    case 'uploaded':
      return { text: 'Uploaded', className: 'text-[#111113]' };
    case 'uploading':
      return { text: 'Uploading...', className: 'text-[#3F3F46]' };
    case 'upload_failed':
      return { text: 'Saved locally (upload pending)', className: 'text-[#27272A]' };
    case 'stored_locally':
    default:
      return { text: 'Saved locally', className: 'text-[#52525B]' };
  }
}

function ProfilePhotoPreview({
  doc,
  localRecord,
  canDownloadFromCloud,
  onHydrate,
}: {
  doc: DocumentMetadata;
  localRecord?: LocalDocumentRecord;
  canDownloadFromCloud: boolean;
  onHydrate: (doc: DocumentMetadata) => Promise<unknown>;
}) {
  const attemptedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (localRecord?.fileBlob || !canDownloadFromCloud || !doc.storagePath) {
      return;
    }
    const fetchKey = `${doc.id}:${doc.storagePath}`;
    if (attemptedKeyRef.current === fetchKey) return;
    attemptedKeyRef.current = fetchKey;

    void onHydrate(doc);
  }, [localRecord?.fileBlob, canDownloadFromCloud, doc, onHydrate]);

  const objectUrl = useMemo(() => {
    if (!localRecord?.fileBlob) return null;
    return URL.createObjectURL(localRecord.fileBlob);
  }, [localRecord]);

  useEffect(() => {
    return () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [objectUrl]);

  if (!objectUrl) {
    return (
      <div className="w-12 h-14 rounded-md bg-[#F2F1ED] border border-[#D4D3CE] flex items-center justify-center shrink-0">
        <ImageIcon className="w-5 h-5 text-[#59595E]" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="p-1 bg-white border border-[#C8C7C2] rounded-md shadow-xs shrink-0">
      <img
        src={objectUrl}
        alt={`Uploaded profile photograph: ${doc.name}`}
        className="w-11 h-11 rounded-sm object-cover block"
      />
    </div>
  );
}

export function DocumentsSection() {
  const documents = useApplicationStore((s) => s.record?.formData.documents ?? []);
  const localDocuments = useApplicationStore((s) => s.localDocuments);
  const authUser = useApplicationStore((s) => s.authUser);
  const isOnline = useApplicationStore((s) => s.isOnline);
  const isSubmitted = useApplicationStore(
    (s) => s.record?.workingContext.workflowStatus === 'submitted'
  );
  const attachDocument = useApplicationStore((s) => s.attachDocument);
  const removeDocument = useApplicationStore((s) => s.removeDocument);
  const hydrateDocumentBlob = useApplicationStore((s) => s.hydrateDocumentBlob);

  const [slotErrors, setSlotErrors] = useState<Partial<Record<DocumentCategory, string>>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [attachingCategory, setAttachingCategory] = useState<DocumentCategory | null>(null);
  const attachingRef = useRef<Partial<Record<DocumentCategory, boolean>>>({});
  const inputRefs = useRef<Partial<Record<DocumentCategory, HTMLInputElement | null>>>({});

  const handleFileChange = async (
    slot: DocumentSlotConfig,
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    if (attachingRef.current[slot.category]) {
      event.target.value = '';
      return;
    }

    attachingRef.current[slot.category] = true;
    setAttachingCategory(slot.category);
    setSlotErrors((prev) => ({ ...prev, [slot.category]: undefined }));

    try {
      const selectedFiles = slot.multiple ? Array.from(files) : [files[0]];
      for (const file of selectedFiles) {
        const validationError = validateFileForSlot(slot, file);
        if (validationError) {
          setSlotErrors((prev) => ({
            ...prev,
            [slot.category]: validationError,
          }));
          continue;
        }
        const res = await attachDocument(slot.category, file);
        if (!res.ok) {
          setSlotErrors((prev) => ({
            ...prev,
            [slot.category]: res.error ?? `Unable to attach ${file.name}.`,
          }));
        }
      }
    } finally {
      attachingRef.current[slot.category] = false;
      setAttachingCategory(null);
      event.target.value = '';
    }
  };

  const handleDownloadDocument = async (doc: DocumentMetadata) => {
    const localRecord = localDocuments[doc.id];
    let blob: Blob | null = localRecord?.fileBlob ?? null;

    if (!blob && doc.uploadStatus === 'uploaded' && doc.storagePath && authUser) {
      setDownloadingId(doc.id);
      try {
        const res = await hydrateDocumentBlob(doc);
        if (res.error || !res.blob) {
          setSlotErrors((prev) => ({
            ...prev,
            [doc.category]: res.error ?? 'Unable to download document.',
          }));
          return;
        }
        blob = res.blob;
      } finally {
        setDownloadingId(null);
      }
    }

    if (!blob) return;

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = doc.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-6">
      {DOCUMENT_SLOTS.map((slot) => {
        const slotDocs = documents.filter((d) => d.category === slot.category);
        const errorMsg = slotErrors[slot.category];

        return (
          <div key={slot.category} className="rounded-xl overflow-hidden shadow-xs">
            {/* Matte Black Document Folder Header */}
            <div className="surface-folder px-4 sm:px-5 py-4 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center shrink-0 mt-0.5">
                  <Folder className="w-4 h-4 text-[#E4E4E7]" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-white">
                    {slot.title}
                    {slot.required ? (
                      <span className="text-white/90 ml-1" aria-hidden="true">
                        *
                      </span>
                    ) : (
                      <span className="ml-2 text-xs font-normal text-[#A1A1AA]">
                        Optional
                      </span>
                    )}
                  </h3>
                  <p className="text-xs text-[#C8C8CE] mt-0.5 leading-relaxed">
                    {slot.description} Max {slot.maxSizeMb} MB per file.
                  </p>
                </div>
              </div>

              {!isSubmitted && (
                <div className="shrink-0">
                  <input
                    ref={(el) => {
                      inputRefs.current[slot.category] = el;
                    }}
                    type="file"
                    accept={slot.accept}
                    multiple={slot.multiple}
                    onChange={(e) => void handleFileChange(slot, e)}
                    className="sr-only"
                    id={`upload-${slot.category}`}
                  />
                  <button
                    type="button"
                    disabled={attachingCategory === slot.category}
                    onClick={() => inputRefs.current[slot.category]?.click()}
                    className="btn-white inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold whitespace-nowrap"
                  >
                    <Upload className="w-4 h-4 text-[#111113]" aria-hidden="true" />
                    <span>
                      {attachingCategory === slot.category
                        ? 'Attaching...'
                        : slotDocs.length > 0 && !slot.multiple
                          ? 'Replace file'
                          : 'Select file'}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {/* Recessed Folder Interior with Crisp White Paper Document Sheets */}
            <div className="bg-[#ECEBE6] border-x border-b border-[#C9C8C3] px-4 sm:px-5 py-4 rounded-b-xl">
              {errorMsg && (
                <p
                  className="mb-3 rounded-lg border border-[#18181B] bg-white px-3 py-2 text-xs font-medium text-[#111113]"
                  role="alert"
                >
                  {errorMsg}
                </p>
              )}

              {slotDocs.length > 0 ? (
                <ul className="space-y-3">
                  {slotDocs.map((doc) => {
                    const localRec = localDocuments[doc.id];
                    const status = uploadStatusLabel(doc);
                    return (
                      <li
                        key={doc.id}
                        className="surface-sheet flex items-center justify-between gap-3 rounded-lg px-3.5 py-3"
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          {slot.category === 'profile_photo' ? (
                            <ProfilePhotoPreview
                              doc={doc}
                              localRecord={localRec}
                              canDownloadFromCloud={Boolean(
                                doc.uploadStatus === 'uploaded' &&
                                  doc.storagePath &&
                                  authUser &&
                                  isOnline
                              )}
                              onHydrate={hydrateDocumentBlob}
                            />
                          ) : (
                            /* Realistic Crisp White Document Sheet Icon */
                            <div className="w-11 h-12 rounded-md bg-white border border-[#C8C7C2] shadow-xs flex flex-col items-center justify-center shrink-0 relative">
                              <FileText className="w-4 h-4 text-[#111113]" aria-hidden="true" />
                              <span className="mt-1 block w-5 h-[2px] bg-[#D4D3CE] rounded-full" aria-hidden="true" />
                            </div>
                          )}

                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#111113] truncate">
                              {doc.name}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#59595E] mt-0.5">
                              <span className="font-mono tabular-nums">
                                {formatFileSize(doc.size)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className={`font-medium ${status.className}`}>
                                {status.text}
                              </span>
                              {!localRec && doc.uploadStatus !== 'uploaded' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[#27272A] font-medium">
                                    Re-select file on this device to attach
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {(localRec || (doc.uploadStatus === 'uploaded' && doc.storagePath && authUser)) && (
                            <button
                              type="button"
                              disabled={downloadingId === doc.id}
                              onClick={() => void handleDownloadDocument(doc)}
                              aria-label={`Download ${doc.name}`}
                              className="btn-silver p-2 rounded-lg"
                            >
                              <Download className="w-4 h-4 text-[#111113]" aria-hidden="true" />
                            </button>
                          )}
                          {!isSubmitted && (
                            <button
                              type="button"
                              onClick={() => void removeDocument(doc.id)}
                              aria-label={`Remove ${doc.name}`}
                              className="btn-white p-2 rounded-lg text-[#27272A] hover:text-[#0B0B0C]"
                            >
                              <Trash2 className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-xs text-[#59595E]">No file selected yet.</p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
