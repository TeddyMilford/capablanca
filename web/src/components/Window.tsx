import type { ReactNode } from "react";

interface WindowProps {
  title: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function Window({
  title,
  right,
  children,
  className = "",
  bodyClassName = "",
}: WindowProps) {
  return (
    <div className={`win-raised p-[3px] ${className}`}>
      <div className="bg-[var(--color-win-navy)] text-white px-2 py-0.5 font-bold text-[12px] flex items-center justify-between select-none shrink-0">
        <span>{title}</span>
        {right && <span className="font-normal">{right}</span>}
      </div>
      <div className={`p-2 ${bodyClassName}`}>{children}</div>
    </div>
  );
}
