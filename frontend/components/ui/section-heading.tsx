import type { ReactNode } from "react";

type SectionHeadingProps = {
  id: string;
  title: string;
  className?: string;
  children?: ReactNode;
};

export function SectionHeading({ id, title, className, children }: SectionHeadingProps) {
  return (
    <div className={className ? `section-heading ${className}` : "section-heading"}>
      <h2 id={id}>{title}</h2>
      {children}
    </div>
  );
}
