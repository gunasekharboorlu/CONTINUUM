import { FieldWrapper, SelectInput, TextInput } from '../FormPrimitives';
import { useApplicationStore } from '../../stores/useApplicationStore';
import { isValidCgpa, isValidGraduationYear } from '../../utils/completion';

export function EducationDetailsSection() {
  const education = useApplicationStore((s) => s.record?.formData.education);
  const isSubmitted = useApplicationStore(
    (s) => s.record?.workingContext.workflowStatus === 'submitted'
  );
  const updateField = useApplicationStore((s) => s.updateEducationField);
  const setLastActiveField = useApplicationStore((s) => s.setLastActiveField);
  const flushPendingCapture = useApplicationStore((s) => s.flushPendingCapture);

  if (!education) return null;

  const cgpaInvalid =
    education.cgpa.trim().length > 0 && !isValidCgpa(education.cgpa);
  const gradYearInvalid =
    education.graduationYear.trim().length > 0 &&
    !isValidGraduationYear(education.graduationYear);

  const bindField = (fieldId: string) => ({
    'data-field-id': fieldId,
    onFocus: () => setLastActiveField(fieldId),
    onBlur: () => void flushPendingCapture(),
    disabled: isSubmitted,
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <FieldWrapper
          id="education-collegeName"
          label="College name"
          required
          className="sm:col-span-2"
        >
          <TextInput
            id="education-collegeName"
            type="text"
            placeholder="Name of your college or school"
            value={education.collegeName}
            onChange={(e) => updateField('collegeName', e.target.value)}
            {...bindField('education-collegeName')}
          />
        </FieldWrapper>

        <FieldWrapper
          id="education-university"
          label="University"
          required
          className="sm:col-span-2"
        >
          <TextInput
            id="education-university"
            type="text"
            placeholder="Affiliated or degree-granting university"
            value={education.university}
            onChange={(e) => updateField('university', e.target.value)}
            {...bindField('education-university')}
          />
        </FieldWrapper>

        <FieldWrapper id="education-degree" label="Degree" required>
          <TextInput
            id="education-degree"
            type="text"
            placeholder="e.g., B.Tech, B.S., B.E., M.S."
            value={education.degree}
            onChange={(e) => updateField('degree', e.target.value)}
            {...bindField('education-degree')}
          />
        </FieldWrapper>

        <FieldWrapper
          id="education-branch"
          label="Branch / Specialization"
          required
        >
          <TextInput
            id="education-branch"
            type="text"
            placeholder="e.g., Computer Science and Engineering"
            value={education.branch}
            onChange={(e) => updateField('branch', e.target.value)}
            {...bindField('education-branch')}
          />
        </FieldWrapper>
      </div>

      <div className="pt-6 border-t border-[#E2E1DC] space-y-5">
        <h3 className="text-sm font-semibold text-[#111113]">Academic Standing</h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <FieldWrapper
            id="education-currentAcademicYear"
            label="Current academic year"
            required
          >
            <SelectInput
              id="education-currentAcademicYear"
              value={education.currentAcademicYear}
              onChange={(e) => updateField('currentAcademicYear', e.target.value)}
              {...bindField('education-currentAcademicYear')}
            >
              <option value="">Select year</option>
              <option value="1st Year">1st Year</option>
              <option value="2nd Year">2nd Year</option>
              <option value="3rd Year">3rd Year</option>
              <option value="4th Year">4th Year</option>
              <option value="5th Year">5th Year</option>
              <option value="Graduate / Final">Graduate / Final</option>
            </SelectInput>
          </FieldWrapper>

          <FieldWrapper
            id="education-currentSemester"
            label="Current semester"
            required
          >
            <SelectInput
              id="education-currentSemester"
              value={education.currentSemester}
              onChange={(e) => updateField('currentSemester', e.target.value)}
              {...bindField('education-currentSemester')}
            >
              <option value="">Select semester</option>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((sem) => (
                <option key={sem} value={`Semester ${sem}`}>
                  Semester {sem}
                </option>
              ))}
            </SelectInput>
          </FieldWrapper>

          <FieldWrapper
            id="education-cgpa"
            label="CGPA"
            required
            hint="Enter your cumulative grade point average (e.g., 8.9 / 10 or 3.85 / 4.0)."
            error={
              cgpaInvalid
                ? 'Enter a valid numeric CGPA (e.g., 3.85 or 8.9 / 10).'
                : undefined
            }
          >
            <TextInput
              id="education-cgpa"
              type="text"
              inputMode="decimal"
              placeholder="e.g., 3.85"
              className="tabular-nums"
              value={education.cgpa}
              aria-invalid={cgpaInvalid || undefined}
              aria-describedby={cgpaInvalid ? 'education-cgpa-error' : undefined}
              onChange={(e) => updateField('cgpa', e.target.value)}
              {...bindField('education-cgpa')}
            />
          </FieldWrapper>

          <FieldWrapper
            id="education-graduationYear"
            label="Graduation year"
            required
            error={
              gradYearInvalid
                ? 'Enter a valid 4-digit graduation year (1950–2040).'
                : undefined
            }
          >
            <TextInput
              id="education-graduationYear"
              type="text"
              inputMode="numeric"
              placeholder="e.g., 2027"
              className="tabular-nums"
              value={education.graduationYear}
              aria-invalid={gradYearInvalid || undefined}
              aria-describedby={gradYearInvalid ? 'education-graduationYear-error' : undefined}
              onChange={(e) => updateField('graduationYear', e.target.value)}
              {...bindField('education-graduationYear')}
            />
          </FieldWrapper>
        </div>
      </div>
    </div>
  );
}
