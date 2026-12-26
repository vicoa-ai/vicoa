import type { ReactNode } from 'react';

export function SectionHeading({ title, lead }: { title: ReactNode; lead?: ReactNode }) {
  return (
    <div className="site-reveal mx-auto mb-12 max-w-3xl text-center sm:mb-16">
      <h2 className="text-4xl leading-[1.05] text-foreground sm:text-5xl lg:text-6xl">{title}</h2>
      {lead && (
        <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-balance text-muted-foreground sm:text-lg">{lead}</p>
      )}
    </div>
  );
}
