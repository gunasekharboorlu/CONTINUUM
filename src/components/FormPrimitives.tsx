import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

interface FieldWrapperProps {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  children: ReactNode;
  className?: string;
}

export function FieldWrapper({
  id,
  label,
  required,
  hint,
  error,
  children,
  className = '',
}: FieldWrapperProps) {
  return (
    <div className={className}>
      <label
        htmlFor={id}
        className="block text-sm font-medium text-[#18181B] mb-1.5"
      >
        {label}
        {required && (
          <span className="text-[#111113] font-semibold ml-1" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {children}
      {error ? (
        <p
          id={`${id}-error`}
          className="mt-1.5 text-xs font-medium text-[#111113] border-b border-[#111113]/40 pb-0.5 inline-block"
          role="alert"
        >
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1.5 text-xs text-[#59595E]">{hint}</p>
      ) : null}
    </div>
  );
}

const baseInputClasses =
  'input-recessed w-full rounded-lg px-3.5 py-2.5 text-sm placeholder:text-[#7E7E82]';

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const { className = '', ...rest } = props;
  return <input {...rest} className={`${baseInputClasses} ${className}`} />;
}

export function SelectInput(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const { className = '', children, ...rest } = props;
  return (
    <select {...rest} className={`${baseInputClasses} ${className}`}>
      {children}
    </select>
  );
}

export function TextAreaInput(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { className = '', ...rest } = props;
  return (
    <textarea
      {...rest}
      className={`${baseInputClasses} min-h-[104px] resize-y leading-relaxed ${className}`}
    />
  );
}
