import { SITE_STATS } from '@/lib/constants/site-stats';

const STATS = [
  { value: SITE_STATS.developers, label: 'developers signed up' },
  { value: SITE_STATS.downloads, label: 'CLI downloads' },
  { value: SITE_STATS.agents, label: 'coding agents supported' },
];

export function HeroStats() {
  return (
    <dl className="mx-auto grid max-w-3xl grid-cols-3 divide-x divide-border">
      {STATS.map(({ value, label }) => (
        <div key={label} className="flex flex-col-reverse justify-end px-2 text-center">
          <dt className="mt-1.5 text-xs text-balance text-muted-foreground sm:text-sm">{label}</dt>
          <dd className="text-2xl font-medium tracking-[-0.04em] text-foreground sm:text-4xl">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
