import type { ButtonHTMLAttributes } from "react";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "primary" | "active";
  size?: "sm" | "md" | "lg";
}

const SIZE_CLASSES: Record<NonNullable<ButtonProps["size"]>, string> = {
  sm: "!px-2 !py-0.5 !text-[12px]",
  md: "!px-3 !py-1 !text-[13px]",
  lg: "!px-4 !py-1.5 !text-[14px]",
};

export function Button({
  className = "",
  type = "button",
  variant = "default",
  size = "md",
  ...props
}: ButtonProps) {
  const variantClass =
    variant === "primary"
      ? "font-bold win-btn-primary"
      : variant === "active"
        ? "win-btn-active font-bold"
        : "";
  return (
    <button
      type={type}
      className={`win-btn whitespace-nowrap ${SIZE_CLASSES[size]} ${variantClass} ${className}`}
      {...props}
    />
  );
}
