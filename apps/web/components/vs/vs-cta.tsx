'use client';

import Link from 'next/link';
import posthog from 'posthog-js';
import { Button } from '@/components/ui/button';
import { Sky } from '@/components/landing/sky';
import { SITE_STATS } from '@/lib/constants/site-stats';

interface VsCtaProps {
  /** Slug of the comparison page, for attribution (e.g. "happy"). */
  slug?: string;
  heading?: string;
  subheading?: string;
  cta?: string;
  href?: string;
}

const BENEFITS = [
  'No credit card',
  'Works with your existing agents',
  'Free tier',
];

/**
 * Conversion block for the end of a `/vs` article. Rendered inside `.prose` but
 * wrapped in `not-prose` so its layout is self-contained. Styled to match the
 * landing-page CTA.
 */
export function VsCta({
  slug,
  heading = 'Try the fuller alternative, free',
  subheading = 'Vicoa works with the coding agents already on your machine. No credit card required.',
  cta = 'Get Vicoa for free',
  href = '/download',
}: VsCtaProps) {
  return (
    <div className="not-prose relative overflow-hidden rounded-3xl px-6 pb-28 pt-16 text-center sm:px-14">
      <Sky hour="night" />

      <div className="relative mx-auto max-w-2xl">
        <p className="mb-5 text-sm text-white/75">Join {SITE_STATS.developers} developers</p>

        <h2 className="text-3xl font-medium leading-tight text-white sm:text-4xl">
          {heading}
        </h2>
        <p className="mx-auto mt-4 max-w-xl text-lg leading-relaxed text-slate-200">
          {subheading}
        </p>

        <div className="mt-8 flex justify-center">
          <Link
            href={href}
            onClick={() =>
              posthog.capture('vs_cta_clicked', { location: 'article', slug })
            }
          >
            <Button
              size="lg"
              className="h-12 rounded-full border-0 bg-white px-8 text-base font-medium text-slate-900 transition-[background-color,scale] duration-200 hover:bg-white/85 active:scale-[0.97]"
            >
              {cta}
            </Button>
          </Link>
        </div>

        <div className="mt-8 flex flex-col items-center justify-center gap-x-6 gap-y-1 text-sm text-white/65 sm:flex-row">
          {BENEFITS.map((benefit) => (
            <span key={benefit}>{benefit}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
