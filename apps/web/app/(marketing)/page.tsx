import { PostHogPageEvent } from '@/components/posthog-page-event';

// Import individual sections
import { HeroSection } from '@/components/landing/sections/hero-section';
import { FeatureTilesSection } from '@/components/landing/sections/feature-tiles-section';
import { FeaturedSection } from '@/components/landing/sections/featured-section';
import { ScreenshotGallerySection } from '@/components/landing/sections/screenshot-gallery-section';
import { HowItWorksSection } from '@/components/landing/sections/how-it-works-section';
import { TestimonialsSection } from '@/components/landing/sections/testimonials-section';
import { CTASection } from '@/components/landing/sections/cta-section';
import { FAQSection } from '@/components/landing/sections/faq-section';

// Server Component: the static sections (how-it-works, faq, featured) render to
// HTML with no client JS. The interactive pieces stay client islands: HeroSection
// (the live demo, and its own session fetch for CTA personalization), the feature
// tiles, the gallery/testimonials, and PostHogPageEvent, which fires the
// page-view capture.
export default function HomePage() {
  return (
    <main>
      <PostHogPageEvent event="landing_page_viewed" />
      <HeroSection />
      {/* <SocialProofSection /> */}
      {/* <ProblemSection /> */}
      <FeatureTilesSection />
      {/* <StatsBandSection /> */}
      <HowItWorksSection />
      <ScreenshotGallerySection />
      <TestimonialsSection />
      <FeaturedSection />
      <FAQSection />
      <CTASection />
    </main>
  );
}
