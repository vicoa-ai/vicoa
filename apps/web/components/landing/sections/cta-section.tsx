'use client';

import Link from 'next/link';
import posthog from 'posthog-js';
import { Sky } from '@/components/landing/sky';

const BENEFITS = ['Easy setup', 'Works on any device', 'No credit card required'];

export function CTASection({
  heading,
  subheading = 'Set up your fleet on the desktop, then steer them from any device.',
  badge = 'Join 17,000+ developers',
}: {
  /** Override the H2. Defaults to the homepage two-line headline. */
  heading?: React.ReactNode;
  subheading?: string;
  badge?: string;
} = {}) {
  return (
    <section className="mx-auto max-w-[1400px] px-3 pb-4 pt-10 sm:px-4">
      <div className="relative overflow-hidden rounded-[1.75rem] text-white ring-1 ring-black/5 dark:ring-white/10">
        <Sky hour="night" />
        <div className="relative mx-auto flex max-w-6xl flex-col items-center px-5 pb-40 pt-20 text-center sm:pb-52 sm:pt-28">
          <p className="text-sm text-white/75">{badge}</p>
          <h2 className="mt-5 text-4xl leading-[1.05] sm:text-6xl lg:text-7xl">
            {heading ?? (
              <>
                Run a team of coding agents,
                <br />
                <span className="text-[#ffe1bd]">from anywhere</span>
              </>
            )}
          </h2>
          <p className="mt-6 max-w-2xl text-base leading-relaxed text-pretty text-white/80 sm:text-lg">{subheading}</p>
          <Link
            href="/sign-up"
            onClick={() => posthog.capture('cta_section_clicked', { location: 'bottom' })}
            className="mt-9 inline-flex h-12 cursor-pointer items-center rounded-full bg-white px-7 text-base font-medium text-slate-950 transition-[background-color,scale] duration-200 hover:bg-white/85 active:scale-[0.97]"
          >
            Get Vicoa for free
          </Link>
          <ul className="mt-6 flex flex-wrap justify-center gap-x-6 gap-y-1 text-sm text-white/65">
            {BENEFITS.map((benefit) => (
              <li key={benefit}>{benefit}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
