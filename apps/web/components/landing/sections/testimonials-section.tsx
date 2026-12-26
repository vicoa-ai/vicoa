'use client';

import { useState, useEffect } from 'react';
import { SectionHeading } from '@/components/landing/section-heading';

export interface Testimonial {
  text: string;
  author: string;
  role: string;
}

const defaultTestimonials: Testimonial[] = [
  {
    text: "Vibe coding on mobile felt impossible until Vicoa. Now I fix bugs during lunch breaks and ship features from anywhere. Total game changer.",
    author: "Alex Chen",
    role: "Full Stack Engineer",
  },
  {
    text: "I can finally code during my 2-hour daily commute. Set up tasks on desktop, continue on mobile. My productivity doubled overnight.",
    author: "Priya Shah",
    role: "React Developer",
  },
  {
    text: "Perfect for indie devs like me. I code at coffee shops, on trains, even waiting in line. Every moment becomes productive time.",
    author: "Marcus Tan",
    role: "Indie Hacker",
  },
  {
    text: "The mobile coding experience is surprisingly smooth. Touch interface works great, and I can actually get real work done on my phone.",
    author: "Sarah Kemp",
    role: "Frontend Developer",
  },
  {
    text: "I didn't realize how much dead time I had until Vicoa. Now every coffee break, commute, and wait becomes coding time.",
    author: "David Lee",
    role: "Software Engineer",
  },
  {
    text: "The notifications are perfect. No more waiting and checking progress constantly. I get pinged when my AI needs input and can respond instantly.",
    author: "Tom Reed",
    role: "DevOps Engineer",
  },
];

function TestimonialCard({ testimonial }: { testimonial: Testimonial }) {
  return (
    <figure className="site-reveal flex flex-col border-t border-border pt-6">
      <blockquote className="flex-1 text-base leading-relaxed text-pretty text-foreground sm:text-lg">
        “{testimonial.text}”
      </blockquote>
      <figcaption className="mt-6 text-sm">
        <span className="text-foreground">{testimonial.author}</span>
        <span className="block text-muted-foreground">{testimonial.role}</span>
      </figcaption>
    </figure>
  );
}

export function TestimonialsSection({
  title = 'Loved by developers',
  testimonials = defaultTestimonials,
}: {
  title?: string;
  testimonials?: Testimonial[];
} = {}) {
  const [displayedTestimonials, setDisplayedTestimonials] = useState(testimonials);

  useEffect(() => {
    const shuffled = [...testimonials].sort(() => Math.random() - 0.5);
    setDisplayedTestimonials(shuffled);
  }, [testimonials]);

  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeading title={title} />
        <div className="grid gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
          {displayedTestimonials.map((testimonial) => (
            <TestimonialCard key={testimonial.author} testimonial={testimonial} />
          ))}
        </div>
      </div>
    </section>
  );
}
