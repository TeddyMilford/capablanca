import type { ComponentPropsWithRef } from "react";

export function TextInput({
  className = "",
  ...props
}: ComponentPropsWithRef<"input">) {
  return (
    <input
      className={`win-sunken px-1.5 py-0.5 text-[13px] outline-none ${className}`}
      {...props}
    />
  );
}

export function Select({
  className = "",
  ...props
}: ComponentPropsWithRef<"select">) {
  return (
    <select
      className={`win-sunken px-1 py-0.5 text-[13px] outline-none ${className}`}
      {...props}
    />
  );
}

export function Checkbox({
  label,
  className = "",
  ...props
}: ComponentPropsWithRef<"input"> & { label: string }) {
  return (
    <label className={`inline-flex items-center gap-1.5 cursor-pointer select-none ${className}`}>
      <input type="checkbox" className="accent-[#000080]" {...props} />
      <span>{label}</span>
    </label>
  );
}
