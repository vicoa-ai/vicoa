// Product-proof numbers shown under the live demo.
//
// Sourced 2026-08-16 and rounded DOWN to the nearest defensible round number
// (bump periodically):
//   developers    — prod DB `users` count               (17,004)
//   CLI downloads — npm @vicoa/cli 27,721 + PyPI vicoa 16,645 all-time (44,366)
//   coding agents — 11 built-in + 30+ ACP catalog agents (protocol/acp_catalog.py);
//                   full list on /coding-agents
const heroStats = [
  { value: '17,000+', label: 'developers' },
  { value: '44,000+', label: 'CLI downloads' },
  { value: '40+', label: 'coding agents' },
];

export function HeroStats() {
  return (
    <dl className="mx-auto grid max-w-3xl grid-cols-3 divide-x divide-border">
      {heroStats.map((s) => (
        <div key={s.label} className="flex flex-col-reverse px-2 text-center">
          <dt className="mt-1 text-xs text-muted-foreground sm:text-sm">{s.label}</dt>
          <dd className="text-2xl font-medium tracking-[-0.04em] text-foreground sm:text-5xl">{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}
