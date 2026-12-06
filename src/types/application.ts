export const SCHEMA_VERSION = 1;

export type SectionId = 1 | 2 | 3 | 4 | 5;

export interface SectionDefinition {
  id: SectionId;
  key: 'personal' | 'education' | 'skills_projects' | 'documents' | 'review';
  title: string;
  shortTitle: string;
  description: string;
}

export const APPLICATION_SECTIONS: SectionDefinition[] = [
  {
    id: 1,
    key: 'personal',
    title: 'Personal Details',
    shortTitle: 'Personal',
    description: 'Identity, contact details, and residential address.',
  },
  {
    id: 2,
    key: 'education',
    title: 'Education Details',
    shortTitle: 'Education',
    description: 'Current institution, academic standing, and expected graduation.',
  },
  {
    id: 3,
    key: 'skills_projects',
    title: 'Skills and Projects',
    shortTitle: 'Skills & Projects',
    description: 'Technical competencies, academic or personal projects, and achievements.',
  },
  {
    id: 4,
    key: 'documents',
    title: 'Documents',
    shortTitle: 'Documents',
    description: 'Supporting records, photograph, resume, and academic certificates.',
  },
  {
    id: 5,
    key: 'review',
    title: 'Review and Submit',
    shortTitle: 'Review',
    description: 'Verify all entered details before final submission.',
  },
];

export interface PersonalDetails {
  fullName: string;
  dateOfBirth: string;
  gender: string;
  email: string;
  mobileNumber: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
}

export interface EducationDetails {
  collegeName: string;
  university: string;
  degree: string;
  branch: string;
  currentAcademicYear: string;
  currentSemester: string;
  cgpa: string;
  graduationYear: string;
}

export type SkillCategory = 'technical' | 'language' | 'framework';

export interface SkillItem {
  id: string;
  name: string;
  category: SkillCategory;
}

export interface ProjectItem {
  id: string;
  title: string;
  description: string;
  technologies: string;
  link: string;
}

export interface SkillsAndProjects {
  skills: SkillItem[];
  projects: ProjectItem[];
  achievements: string;
}

export type DocumentCategory =
  | 'profile_photo'
  | 'resume'
  | 'academic_certificate'
  | 'supporting_document';

export type DocumentUploadStatus =
  | 'stored_locally'
  | 'uploading'
  | 'uploaded'
  | 'upload_failed';

export interface DocumentMetadata {
  id: string;
  category: DocumentCategory;
  name: string;
  size: number;
  mimeType: string;
  addedAt: string;
  uploadStatus: DocumentUploadStatus;
  storagePath: string | null;
  uploadedAt: string | null;
  lastError: string | null;
}

export interface LocalDocumentRecord extends DocumentMetadata {
  applicationId: string;
  userId?: string | null;
  fileBlob: Blob;
}

export interface ApplicationFormData {
  personal: PersonalDetails;
  education: EducationDetails;
  skillsAndProjects: SkillsAndProjects;
  documents: DocumentMetadata[];
}

export type WorkflowStatus = 'in_progress' | 'submitted';

export interface WorkingContext {
  currentSection: SectionId;
  scrollPosition: number;
  sectionScrollPositions: Record<SectionId, number>;
  lastActiveField: string | null;
  completionPercentage: number;
  workflowStatus: WorkflowStatus;
  submittedAt: string | null;
}

export type CloudErrorKind = 'auth' | 'permission' | 'network' | 'unknown';

export type SimpleSyncIndicator =
  | 'Saving...'
  | 'Saved'
  | 'Saved locally'
  | 'Sync error'
  | 'Offline'
  | 'Syncing';

export type SyncStateDetail =
  | 'local_only'
  | 'saving'
  | 'saved_locally'
  | 'sync_pending'
  | 'syncing'
  | 'synced'
  | 'conflict'
  | 'error';

export interface DeviceInfo {
  deviceId: string;
  userId?: string | null;
  deviceName: string;
  browser: string;
  os: string;
  deviceType: 'desktop' | 'tablet' | 'mobile';
  lastActiveAt: string;
  lastSyncedAt: string | null;
  isCurrentDevice: boolean;
  revoked: boolean;
}

export interface ApplicationStateRecord {
  id: string; // e.g., 'draft:local' or 'draft:<userId>'
  userId: string | null;
  schemaVersion: number;
  localVersion: number;
  cloudVersion: number;
  baseVersion: number;
  lastOperationId: string | null;
  deviceId: string;
  lastEditedAt: string;
  lastSyncedAt: string | null;
  hasUnsyncedChanges: boolean;
  formData: ApplicationFormData;
  workingContext: WorkingContext;
  baseFormData: ApplicationFormData | null; // Last synced baseline for safe 3-way conflict resolution
}

export interface SyncQueueItem {
  operationId: string;
  applicationId: string;
  userId: string;
  baseVersion: number;
  targetLocalVersion: number;
  createdAt: string;
  attempts: number;
  nextRetryAt: string | null;
  lastError: string | null;
  status: 'pending' | 'processing' | 'failed';
}

export interface PendingDocumentCleanup {
  id: string;
  applicationId: string;
  userId: string;
  storagePath: string;
  createdAt: string;
  attempts: number;
  lastError: string | null;
}

export interface InternalSnapshotRecord {
  id: string;
  applicationId: string;
  userId?: string | null;
  schemaVersion: number;
  version: number;
  deviceId: string;
  createdAt: string;
  formData: ApplicationFormData;
  workingContext: WorkingContext;
}

export interface FieldConflict {
  fieldPath: string;
  sectionId: SectionId;
  sectionTitle: string;
  label: string;
  localValue: unknown;
  cloudValue: unknown;
  baseValue: unknown;
  localDisplay: string;
  cloudDisplay: string;
  resolution: 'local' | 'cloud' | null;
}

export interface ConflictRecord {
  id: string;
  applicationId: string;
  userId?: string | null;
  detectedAt: string;
  localVersion: number;
  cloudVersion: number;
  localEditedAt: string;
  cloudEditedAt: string;
  cloudDeviceId: string;
  cloudState: ApplicationFormData;
  cloudWorkingContext: WorkingContext;
  localState: ApplicationFormData;
  autoMergedFields: string[];
  conflicts: FieldConflict[];
  resolved: boolean;
}

export type AuthStatus =
  | 'initializing'
  | 'authenticated'
  | 'unauthenticated'
  | 'email_unconfirmed';

export interface AuthUser {
  id: string;
  email: string;
  fullName?: string;
}

export function createEmptyFormData(): ApplicationFormData {
  return {
    personal: {
      fullName: '',
      dateOfBirth: '',
      gender: '',
      email: '',
      mobileNumber: '',
      address: '',
      city: '',
      state: '',
      postalCode: '',
    },
    education: {
      collegeName: '',
      university: '',
      degree: '',
      branch: '',
      currentAcademicYear: '',
      currentSemester: '',
      cgpa: '',
      graduationYear: '',
    },
    skillsAndProjects: {
      skills: [],
      projects: [],
      achievements: '',
    },
    documents: [],
  };
}

export function createDefaultWorkingContext(): WorkingContext {
  return {
    currentSection: 1,
    scrollPosition: 0,
    sectionScrollPositions: {
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
    },
    lastActiveField: null,
    completionPercentage: 0,
    workflowStatus: 'in_progress',
    submittedAt: null,
  };
}

export function createInitialApplicationRecord(
  id: string,
  userId: string | null,
  deviceId: string
): ApplicationStateRecord {
  return {
    id,
    userId,
    schemaVersion: SCHEMA_VERSION,
    localVersion: 0,
    cloudVersion: 0,
    baseVersion: 0,
    lastOperationId: null,
    deviceId,
    lastEditedAt: new Date().toISOString(),
    lastSyncedAt: null,
    hasUnsyncedChanges: false,
    formData: createEmptyFormData(),
    workingContext: createDefaultWorkingContext(),
    baseFormData: null,
  };
}
