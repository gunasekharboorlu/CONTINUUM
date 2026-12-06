import type {
  ApplicationFormData,
  ConflictRecord,
  DocumentMetadata,
  FieldConflict,
  ProjectItem,
  SectionId,
  SkillItem,
  WorkingContext,
} from '../types/application';
import { createId, deepClone, stableSerialize } from '../utils/format';

interface FieldDescriptor {
  path: string;
  sectionId: SectionId;
  sectionTitle: string;
  label: string;
  read: (data: ApplicationFormData) => unknown;
  write: (data: ApplicationFormData, value: unknown) => void;
  format: (value: unknown) => string;
}

const formatText = (val: unknown): string => {
  if (typeof val !== 'string' || val.trim().length === 0) return 'Empty';
  return val;
};

const formatSkills = (val: unknown): string => {
  const list = Array.isArray(val) ? (val as SkillItem[]) : [];
  if (list.length === 0) return 'No skills added';
  return list.map((s) => s.name).join(', ');
};

const formatProjects = (val: unknown): string => {
  const list = Array.isArray(val) ? (val as ProjectItem[]) : [];
  if (list.length === 0) return 'No projects added';
  return list.map((p) => p.title || 'Untitled project').join(' · ');
};

const formatDocuments = (val: unknown): string => {
  const list = Array.isArray(val) ? (val as DocumentMetadata[]) : [];
  if (list.length === 0) return 'No documents attached';
  return list.map((d) => d.name).join(', ');
};

const FIELD_DESCRIPTORS: FieldDescriptor[] = [
  // Section 1: Personal Details
  {
    path: 'personal.fullName',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'Full name',
    read: (d) => d.personal.fullName,
    write: (d, v) => {
      d.personal.fullName = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.dateOfBirth',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'Date of birth',
    read: (d) => d.personal.dateOfBirth,
    write: (d, v) => {
      d.personal.dateOfBirth = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.gender',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'Gender',
    read: (d) => d.personal.gender,
    write: (d, v) => {
      d.personal.gender = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.email',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'Email address',
    read: (d) => d.personal.email,
    write: (d, v) => {
      d.personal.email = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.mobileNumber',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'Mobile number',
    read: (d) => d.personal.mobileNumber,
    write: (d, v) => {
      d.personal.mobileNumber = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.address',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'Address',
    read: (d) => d.personal.address,
    write: (d, v) => {
      d.personal.address = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.city',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'City',
    read: (d) => d.personal.city,
    write: (d, v) => {
      d.personal.city = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.state',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'State',
    read: (d) => d.personal.state,
    write: (d, v) => {
      d.personal.state = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'personal.postalCode',
    sectionId: 1,
    sectionTitle: 'Personal Details',
    label: 'Postal code',
    read: (d) => d.personal.postalCode,
    write: (d, v) => {
      d.personal.postalCode = String(v ?? '');
    },
    format: formatText,
  },
  // Section 2: Education Details
  {
    path: 'education.collegeName',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'College name',
    read: (d) => d.education.collegeName,
    write: (d, v) => {
      d.education.collegeName = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'education.university',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'University',
    read: (d) => d.education.university,
    write: (d, v) => {
      d.education.university = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'education.degree',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'Degree',
    read: (d) => d.education.degree,
    write: (d, v) => {
      d.education.degree = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'education.branch',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'Branch / Specialization',
    read: (d) => d.education.branch,
    write: (d, v) => {
      d.education.branch = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'education.currentAcademicYear',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'Current academic year',
    read: (d) => d.education.currentAcademicYear,
    write: (d, v) => {
      d.education.currentAcademicYear = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'education.currentSemester',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'Current semester',
    read: (d) => d.education.currentSemester,
    write: (d, v) => {
      d.education.currentSemester = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'education.cgpa',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'CGPA',
    read: (d) => d.education.cgpa,
    write: (d, v) => {
      d.education.cgpa = String(v ?? '');
    },
    format: formatText,
  },
  {
    path: 'education.graduationYear',
    sectionId: 2,
    sectionTitle: 'Education Details',
    label: 'Graduation year',
    read: (d) => d.education.graduationYear,
    write: (d, v) => {
      d.education.graduationYear = String(v ?? '');
    },
    format: formatText,
  },
  // Section 3: Skills and Projects
  {
    path: 'skillsAndProjects.skills',
    sectionId: 3,
    sectionTitle: 'Skills and Projects',
    label: 'Skills list',
    read: (d) => d.skillsAndProjects.skills,
    write: (d, v) => {
      d.skillsAndProjects.skills = deepClone(Array.isArray(v) ? (v as SkillItem[]) : []);
    },
    format: formatSkills,
  },
  {
    path: 'skillsAndProjects.projects',
    sectionId: 3,
    sectionTitle: 'Skills and Projects',
    label: 'Projects list',
    read: (d) => d.skillsAndProjects.projects,
    write: (d, v) => {
      d.skillsAndProjects.projects = deepClone(Array.isArray(v) ? (v as ProjectItem[]) : []);
    },
    format: formatProjects,
  },
  {
    path: 'skillsAndProjects.achievements',
    sectionId: 3,
    sectionTitle: 'Skills and Projects',
    label: 'Achievements',
    read: (d) => d.skillsAndProjects.achievements,
    write: (d, v) => {
      d.skillsAndProjects.achievements = String(v ?? '');
    },
    format: formatText,
  },
  // Section 4: Documents
  {
    path: 'documents',
    sectionId: 4,
    sectionTitle: 'Documents',
    label: 'Attached documents',
    read: (d) => d.documents,
    write: (d, v) => {
      d.documents = deepClone(Array.isArray(v) ? (v as DocumentMetadata[]) : []);
    },
    format: formatDocuments,
  },
];

export interface MergeAnalysisResult {
  mergedData: ApplicationFormData;
  autoMergedFields: string[];
  conflicts: FieldConflict[];
}

/**
 * Performs a safe 3-way merge when `base` is available, or a non-destructive 2-way diff
 * when merging a local draft with an independently edited cloud draft.
 */
export function analyzeAndMergeFormStates(
  base: ApplicationFormData | null,
  local: ApplicationFormData,
  cloud: ApplicationFormData
): MergeAnalysisResult {
  const merged = deepClone(local);
  const autoMergedFields: string[] = [];
  const conflicts: FieldConflict[] = [];

  for (const field of FIELD_DESCRIPTORS) {
    const localVal = field.read(local);
    const cloudVal = field.read(cloud);
    const baseVal = base ? field.read(base) : undefined;

    const localKey = stableSerialize(localVal);
    const cloudKey = stableSerialize(cloudVal);

    // Identical values -> no conflict
    if (localKey === cloudKey) {
      continue;
    }

    if (base) {
      const baseKey = stableSerialize(baseVal);
      const localChanged = localKey !== baseKey;
      const cloudChanged = cloudKey !== baseKey;

      if (!localChanged && cloudChanged) {
        // Only cloud changed -> safe auto-merge from cloud
        field.write(merged, deepClone(cloudVal));
        autoMergedFields.push(field.label);
        continue;
      }

      if (localChanged && !cloudChanged) {
        // Only local changed -> keep local safely
        autoMergedFields.push(field.label);
        continue;
      }
    } else {
      // No common base: auto-fill empty fields safely without overwriting populated ones
      const localEmpty =
        localVal === '' || (Array.isArray(localVal) && localVal.length === 0);
      const cloudEmpty =
        cloudVal === '' || (Array.isArray(cloudVal) && cloudVal.length === 0);

      if (localEmpty && !cloudEmpty) {
        field.write(merged, deepClone(cloudVal));
        autoMergedFields.push(field.label);
        continue;
      }
      if (!localEmpty && cloudEmpty) {
        autoMergedFields.push(field.label);
        continue;
      }
    }

    // Both changed differently -> genuine field conflict
    conflicts.push({
      fieldPath: field.path,
      sectionId: field.sectionId,
      sectionTitle: field.sectionTitle,
      label: field.label,
      localValue: deepClone(localVal),
      cloudValue: deepClone(cloudVal),
      baseValue: base ? deepClone(baseVal) : null,
      localDisplay: field.format(localVal),
      cloudDisplay: field.format(cloudVal),
      resolution: null,
    });
  }

  return {
    mergedData: merged,
    autoMergedFields,
    conflicts,
  };
}

export function buildConflictRecord(params: {
  applicationId: string;
  localVersion: number;
  cloudVersion: number;
  localEditedAt: string;
  cloudEditedAt: string;
  cloudDeviceId: string;
  localState: ApplicationFormData;
  cloudState: ApplicationFormData;
  cloudWorkingContext: WorkingContext;
  autoMergedFields: string[];
  conflicts: FieldConflict[];
}): ConflictRecord {
  return {
    id: createId('conflict'),
    applicationId: params.applicationId,
    detectedAt: new Date().toISOString(),
    localVersion: params.localVersion,
    cloudVersion: params.cloudVersion,
    localEditedAt: params.localEditedAt,
    cloudEditedAt: params.cloudEditedAt,
    cloudDeviceId: params.cloudDeviceId,
    localState: deepClone(params.localState),
    cloudState: deepClone(params.cloudState),
    cloudWorkingContext: deepClone(params.cloudWorkingContext),
    autoMergedFields: [...params.autoMergedFields],
    conflicts: params.conflicts,
    resolved: false,
  };
}

export function applyConflictResolutions(
  baseMergedData: ApplicationFormData,
  conflicts: FieldConflict[]
): ApplicationFormData {
  const result = deepClone(baseMergedData);

  for (const conflict of conflicts) {
    const descriptor = FIELD_DESCRIPTORS.find((d) => d.path === conflict.fieldPath);
    if (!descriptor) continue;
    const chosen =
      conflict.resolution === 'cloud' ? conflict.cloudValue : conflict.localValue;
    descriptor.write(result, deepClone(chosen));
  }

  return result;
}
