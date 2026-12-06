import { FieldWrapper, SelectInput, TextInput } from '../FormPrimitives';
import { useApplicationStore } from '../../stores/useApplicationStore';
import {
  isValidDateOfBirth,
  isValidEmail,
  isValidMobileNumber,
} from '../../utils/completion';

export function PersonalDetailsSection() {
  const personal = useApplicationStore((s) => s.record?.formData.personal);
  const isSubmitted = useApplicationStore(
    (s) => s.record?.workingContext.workflowStatus === 'submitted'
  );
  const updateField = useApplicationStore((s) => s.updatePersonalField);
  const setLastActiveField = useApplicationStore((s) => s.setLastActiveField);
  const flushPendingCapture = useApplicationStore((s) => s.flushPendingCapture);

  if (!personal) return null;

  const emailInvalid =
    personal.email.trim().length > 0 && !isValidEmail(personal.email);
  const dobInvalid =
    personal.dateOfBirth.trim().length > 0 &&
    !isValidDateOfBirth(personal.dateOfBirth);
  const mobileInvalid =
    personal.mobileNumber.trim().length > 0 &&
    !isValidMobileNumber(personal.mobileNumber);
  const todayIso = new Date().toISOString().slice(0, 10);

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
          id="personal-fullName"
          label="Full name"
          required
          className="sm:col-span-2"
        >
          <TextInput
            id="personal-fullName"
            type="text"
            autoComplete="name"
            placeholder="Enter your legal full name"
            value={personal.fullName}
            onChange={(e) => updateField('fullName', e.target.value)}
            {...bindField('personal-fullName')}
          />
        </FieldWrapper>

        <FieldWrapper
          id="personal-dateOfBirth"
          label="Date of birth"
          required
          error={dobInvalid ? 'Enter a valid past date of birth.' : undefined}
        >
          <TextInput
            id="personal-dateOfBirth"
            type="date"
            max={todayIso}
            value={personal.dateOfBirth}
            aria-invalid={dobInvalid || undefined}
            aria-describedby={dobInvalid ? 'personal-dateOfBirth-error' : undefined}
            onChange={(e) => updateField('dateOfBirth', e.target.value)}
            {...bindField('personal-dateOfBirth')}
          />
        </FieldWrapper>

        <FieldWrapper id="personal-gender" label="Gender" required>
          <SelectInput
            id="personal-gender"
            value={personal.gender}
            onChange={(e) => updateField('gender', e.target.value)}
            {...bindField('personal-gender')}
          >
            <option value="">Select gender</option>
            <option value="Female">Female</option>
            <option value="Male">Male</option>
            <option value="Non-binary">Non-binary</option>
            <option value="Prefer not to say">Prefer not to say</option>
          </SelectInput>
        </FieldWrapper>

        <FieldWrapper
          id="personal-email"
          label="Email address"
          required
          error={emailInvalid ? 'Please enter a valid email address.' : undefined}
        >
          <TextInput
            id="personal-email"
            type="email"
            autoComplete="email"
            placeholder="name@university.edu"
            value={personal.email}
            aria-invalid={emailInvalid || undefined}
            aria-describedby={emailInvalid ? 'personal-email-error' : undefined}
            onChange={(e) => updateField('email', e.target.value)}
            {...bindField('personal-email')}
          />
        </FieldWrapper>

        <FieldWrapper
          id="personal-mobileNumber"
          label="Mobile number"
          required
          error={
            mobileInvalid
              ? 'Enter a valid phone number with 7 to 15 digits.'
              : undefined
          }
        >
          <TextInput
            id="personal-mobileNumber"
            type="tel"
            autoComplete="tel"
            placeholder="+1 (555) 000-0000"
            value={personal.mobileNumber}
            aria-invalid={mobileInvalid || undefined}
            aria-describedby={mobileInvalid ? 'personal-mobileNumber-error' : undefined}
            onChange={(e) => updateField('mobileNumber', e.target.value)}
            {...bindField('personal-mobileNumber')}
          />
        </FieldWrapper>
      </div>

      <div className="pt-6 border-t border-[#E2E1DC] space-y-5">
        <h3 className="text-sm font-semibold text-[#111113]">Residential Address</h3>

        <FieldWrapper id="personal-address" label="Address" required>
          <TextInput
            id="personal-address"
            type="text"
            autoComplete="street-address"
            placeholder="Street address, apartment or unit"
            value={personal.address}
            onChange={(e) => updateField('address', e.target.value)}
            {...bindField('personal-address')}
          />
        </FieldWrapper>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
          <FieldWrapper id="personal-city" label="City" required>
            <TextInput
              id="personal-city"
              type="text"
              autoComplete="address-level2"
              placeholder="City"
              value={personal.city}
              onChange={(e) => updateField('city', e.target.value)}
              {...bindField('personal-city')}
            />
          </FieldWrapper>

          <FieldWrapper id="personal-state" label="State" required>
            <TextInput
              id="personal-state"
              type="text"
              autoComplete="address-level1"
              placeholder="State or province"
              value={personal.state}
              onChange={(e) => updateField('state', e.target.value)}
              {...bindField('personal-state')}
            />
          </FieldWrapper>

          <FieldWrapper id="personal-postalCode" label="Postal code" required>
            <TextInput
              id="personal-postalCode"
              type="text"
              autoComplete="postal-code"
              placeholder="ZIP / Postal code"
              value={personal.postalCode}
              onChange={(e) => updateField('postalCode', e.target.value)}
              {...bindField('personal-postalCode')}
            />
          </FieldWrapper>
        </div>
      </div>
    </div>
  );
}
