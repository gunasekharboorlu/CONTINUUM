import type {
  ApplicationFormData,
  SectionId,
} from '../types/application';
import { sanitizeExternalUrl } from './format';

export interface SectionValidation {
  sectionId: SectionId;
  completedCount: number;
  totalCount: number;
  percentage: number;
  isComplete: boolean;
  missingFields: string[];
}

export interface ApplicationCompletionReport {
  overallPercentage: number;
  sections: Record<SectionId, SectionValidation>;
  isReadyToSubmit: boolean;
  missingSummary: { sectionId: SectionId; sectionTitle: string; missingFields: string[] }[];
}

const isFilled = (value: string | undefined | null): boolean =>
  typeof value === 'string' && value.trim().length > 0;

export function isValidEmail(value: string | undefined | null): boolean {
  return isFilled(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value!.trim());
}

export function isValidDateOfBirth(value: string | undefined | null): boolean {
  if (!isFilled(value)) return false;
  const trimmed = value!.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return false;
  }
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return parsed.getTime() <= todayUtc;
}

export function isValidMobileNumber(value: string | undefined | null): boolean {
  if (!isFilled(value)) return false;
  const trimmed = value!.trim();
  if (!/^[+\d\s().-]+$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

export function isValidCgpa(value: string | undefined | null): boolean {
  if (!isFilled(value)) return false;
  const trimmed = value!.trim();
  const ratioMatch = /^(\d+(?:\.\d{1,3})?)\s*\/\s*(\d+(?:\.\d{1,3})?)$/.exec(trimmed);
  if (ratioMatch) {
    const score = Number(ratioMatch[1]);
    const scale = Number(ratioMatch[2]);
    return Number.isFinite(score) && Number.isFinite(scale) && scale > 0 && scale <= 100 && score > 0 && score <= scale;
  }
  if (!/^\d+(?:\.\d{1,3})?$/.test(trimmed)) return false;
  const numeric = Number(trimmed);
  return Number.isFinite(numeric) && numeric > 0 && numeric <= 100;
}

export function isValidGraduationYear(value: string | undefined | null): boolean {
  if (!isFilled(value)) return false;
  const trimmed = value!.trim();
  if (!/^\d{4}$/.test(trimmed)) return false;
  const year = Number(trimmed);
  return year >= 1950 && year <= 2040;
}

export function isValidOptionalProjectLink(value: string | undefined | null): boolean {
  if (!isFilled(value)) return true;
  return sanitizeExternalUrl(value) !== null;
}

export function evaluateApplicationCompletion(
  data: ApplicationFormData
): ApplicationCompletionReport {
  // Section 1: Personal Details (9 required fields)
  const p = data?.personal ?? {
    fullName: '',
    dateOfBirth: '',
    gender: '',
    email: '',
    mobileNumber: '',
    address: '',
    city: '',
    state: '',
    postalCode: '',
  };
  const personalChecks: [string, boolean][] = [
    ['Full name', isFilled(p.fullName)],
    ['Date of birth', isValidDateOfBirth(p.dateOfBirth)],
    ['Gender', isFilled(p.gender)],
    ['Email address', isValidEmail(p.email)],
    ['Mobile number', isValidMobileNumber(p.mobileNumber)],
    ['Address', isFilled(p.address)],
    ['City', isFilled(p.city)],
    ['State', isFilled(p.state)],
    ['Postal code', isFilled(p.postalCode)],
  ];
  const personalMissing = personalChecks.filter(([, ok]) => !ok).map(([label]) => label);
  const personalCompleted = personalChecks.length - personalMissing.length;

  // Section 2: Education Details (8 required fields)
  const e = data?.education ?? {
    collegeName: '',
    university: '',
    degree: '',
    branch: '',
    currentAcademicYear: '',
    currentSemester: '',
    cgpa: '',
    graduationYear: '',
  };
  const educationChecks: [string, boolean][] = [
    ['College name', isFilled(e.collegeName)],
    ['University', isFilled(e.university)],
    ['Degree', isFilled(e.degree)],
    ['Branch / Specialization', isFilled(e.branch)],
    ['Current academic year', isFilled(e.currentAcademicYear)],
    ['Current semester', isFilled(e.currentSemester)],
    ['CGPA', isValidCgpa(e.cgpa)],
    ['Graduation year', isValidGraduationYear(e.graduationYear)],
  ];
  const educationMissing = educationChecks.filter(([, ok]) => !ok).map(([label]) => label);
  const educationCompleted = educationChecks.length - educationMissing.length;

  // Section 3: Skills and Projects
  const sp = data?.skillsAndProjects ?? { skills: [], projects: [], achievements: '' };
  const skillsList = Array.isArray(sp.skills) ? sp.skills : [];
  const projectsList = Array.isArray(sp.projects) ? sp.projects : [];
  const hasTechnical = skillsList.some((s) => s.category === 'technical');
  const hasLanguage = skillsList.some((s) => s.category === 'language');
  const hasFramework = skillsList.some((s) => s.category === 'framework');
  const hasIncompleteProject = projectsList.some(
    (proj) => !isFilled(proj.title) || !isFilled(proj.description)
  );
  const hasInvalidProjectLink = projectsList.some(
    (proj) => !isValidOptionalProjectLink(proj.link)
  );
  const hasValidProjects =
    projectsList.length > 0 && !hasIncompleteProject && !hasInvalidProjectLink;
  const hasAchievements = isFilled(sp.achievements);

  const skillsChecks: [string, boolean][] = [
    ['At least one technical skill', hasTechnical],
    ['At least one programming language', hasLanguage],
    ['At least one framework or technology', hasFramework],
    [
      hasInvalidProjectLink
        ? 'Valid project link (must start with http:// or https://)'
        : hasIncompleteProject
          ? 'Complete title and description for all projects'
          : 'At least one project with title and description',
      hasValidProjects,
    ],
    ['Achievements', hasAchievements],
  ];
  const skillsMissing = skillsChecks.filter(([, ok]) => !ok).map(([label]) => label);
  const skillsCompleted = skillsChecks.length - skillsMissing.length;

  // Section 4: Documents (Profile photo, Resume, Academic certificate required; Supporting optional)
  const docs = Array.isArray(data?.documents) ? data.documents : [];
  const hasPhoto = docs.some((d) => d.category === 'profile_photo');
  const hasResume = docs.some((d) => d.category === 'resume');
  const hasCertificate = docs.some((d) => d.category === 'academic_certificate');

  const docChecks: [string, boolean][] = [
    ['Profile photograph', hasPhoto],
    ['Resume', hasResume],
    ['Academic certificate', hasCertificate],
  ];
  const docMissing = docChecks.filter(([, ok]) => !ok).map(([label]) => label);
  const docCompleted = docChecks.length - docMissing.length;

  const totalFields =
    personalChecks.length +
    educationChecks.length +
    skillsChecks.length +
    docChecks.length;
  const totalCompleted =
    personalCompleted + educationCompleted + skillsCompleted + docCompleted;

  const overallPercentage =
    totalFields === 0 ? 0 : Math.round((totalCompleted / totalFields) * 100);

  const isReadyToSubmit =
    personalMissing.length === 0 &&
    educationMissing.length === 0 &&
    skillsMissing.length === 0 &&
    docMissing.length === 0;

  const sections: Record<SectionId, SectionValidation> = {
    1: {
      sectionId: 1,
      completedCount: personalCompleted,
      totalCount: personalChecks.length,
      percentage: Math.round((personalCompleted / personalChecks.length) * 100),
      isComplete: personalMissing.length === 0,
      missingFields: personalMissing,
    },
    2: {
      sectionId: 2,
      completedCount: educationCompleted,
      totalCount: educationChecks.length,
      percentage: Math.round((educationCompleted / educationChecks.length) * 100),
      isComplete: educationMissing.length === 0,
      missingFields: educationMissing,
    },
    3: {
      sectionId: 3,
      completedCount: skillsCompleted,
      totalCount: skillsChecks.length,
      percentage: Math.round((skillsCompleted / skillsChecks.length) * 100),
      isComplete: skillsMissing.length === 0,
      missingFields: skillsMissing,
    },
    4: {
      sectionId: 4,
      completedCount: docCompleted,
      totalCount: docChecks.length,
      percentage: Math.round((docCompleted / docChecks.length) * 100),
      isComplete: docMissing.length === 0,
      missingFields: docMissing,
    },
    5: {
      sectionId: 5,
      completedCount: isReadyToSubmit ? 1 : 0,
      totalCount: 1,
      percentage: isReadyToSubmit ? 100 : 0,
      isComplete: isReadyToSubmit,
      missingFields: isReadyToSubmit ? [] : ['Complete all required fields in Sections 1–4'],
    },
  };

  const missingSummary: {
    sectionId: SectionId;
    sectionTitle: string;
    missingFields: string[];
  }[] = [];

  if (personalMissing.length > 0) {
    missingSummary.push({
      sectionId: 1,
      sectionTitle: 'Personal Details',
      missingFields: personalMissing,
    });
  }
  if (educationMissing.length > 0) {
    missingSummary.push({
      sectionId: 2,
      sectionTitle: 'Education Details',
      missingFields: educationMissing,
    });
  }
  if (skillsMissing.length > 0) {
    missingSummary.push({
      sectionId: 3,
      sectionTitle: 'Skills and Projects',
      missingFields: skillsMissing,
    });
  }
  if (docMissing.length > 0) {
    missingSummary.push({
      sectionId: 4,
      sectionTitle: 'Documents',
      missingFields: docMissing,
    });
  }

  return {
    overallPercentage,
    sections,
    isReadyToSubmit,
    missingSummary,
  };
}

export function hasAnyUserEnteredData(data: ApplicationFormData): boolean {
  const personalHas = Object.values(data.personal).some((v) => isFilled(v));
  const eduHas = Object.values(data.education).some((v) => isFilled(v));
  const skillsHas =
    data.skillsAndProjects.skills.length > 0 ||
    data.skillsAndProjects.projects.length > 0 ||
    isFilled(data.skillsAndProjects.achievements);
  const docsHas = data.documents.length > 0;
  return personalHas || eduHas || skillsHas || docsHas;
}
