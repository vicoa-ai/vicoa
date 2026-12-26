import { FeatureTiles } from '@/components/landing/feature-tiles';
import { SectionHeading } from '@/components/landing/section-heading';

export function FeatureTilesSection() {
  return (
    <section id="features" className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeading
          title="One workspace for your agents"
          lead="Start them, watch them, review what they did, and step in from whichever device is in your hand."
        />
        <FeatureTiles />
      </div>
    </section>
  );
}
