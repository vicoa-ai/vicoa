import type { ReactNode } from 'react';
import Link from 'next/link';
import { AppWindow, ArrowRight, Bot, CodeXml, Gauge, Mic, SquareTerminal, type LucideIcon } from 'lucide-react';
import { MachinesVisual } from '@/components/landing/features/machines-visual';
import { PhoneVisual } from '@/components/landing/features/phone-visual';
import { ReviewVisual } from '@/components/landing/features/review-visual';
import { ScheduleVisual } from '@/components/landing/features/schedule-visual';
import { TeamVisual } from '@/components/landing/features/team-visual';
import { WorktreesVisual } from '@/components/landing/features/worktrees-visual';
import { SectionHeading } from '@/components/landing/section-heading';
import { SkyStill, type SkyHourId } from '@/components/landing/sky';
import { GITHUB_REPO_URL } from '@/lib/constants/links';
import { cn } from '@/lib/utils';

type More = { label: string; href: string };
type Feature = { title: string; text: string; more?: More; hour: SkyHourId; visual: ReactNode };

/** From dawn to night, down the page. */
const FEATURES: Feature[] = [
  {
    title: 'Any machine, from any device',
    text: 'Connect your Mac, Windows, Linux, or a remote server, and drive the agents on all of them from your phone, laptop, or the web. Your code stays on your own machines.',
    hour: 'dawn',
    visual: <MachinesVisual />,
  },
  {
    title: 'Each agent on its own worktree',
    text: 'Agents working at the same time never touch each other’s files, and every branch shows where its pull request stands.',
    hour: 'morning',
    visual: <WorktreesVisual />,
  },
  {
    title: 'Review what each agent did',
    text: 'The diff, a file explorer, and a real terminal sit next to the chat. Comment on a line, and it goes straight to the agent.',
    hour: 'noon',
    visual: <ReviewVisual />,
  },
  {
    title: 'Teammates and agents, side by side',
    text: 'Mention an agent on a task the way you would a teammate. Then share its session, and steer it together.',
    hour: 'afternoon',
    visual: <TeamVisual />,
  },
  {
    title: 'Steer any agent from your phone',
    text: 'Get a notification when an agent needs you. Answer it, send the next prompt, and open the app it is building, wherever you are.',
    hour: 'dusk',
    visual: <PhoneVisual />,
  },
  {
    title: 'Put your agents on a schedule',
    text: 'Have one build the next task and another ship a growth idea every night. You wake up to pull requests.',
    hour: 'night',
    visual: <ScheduleVisual />,
  },
];

const ALSO: { title: string; text: string; Icon: LucideIcon; more?: More }[] = [
  { title: 'Bring your own agents', text: 'Use the subscriptions you already pay for, with 40+ coding agents.', Icon: Bot, more: { label: 'See all agents', href: '/coding-agents' } },
  { title: 'Live preview', text: 'Open a web app on your phone while the agent builds it, in mobile or desktop size.', Icon: AppWindow, more: { label: 'How it works', href: '/docs/live-preview' } },
  { title: 'Know what’s left of your plan', text: 'See the usage of every account, and when each limit resets.', Icon: Gauge },
  { title: 'Agents can drive it too', text: 'With the vicoa command, an agent can start sessions, file tasks, and set schedules.', Icon: SquareTerminal, more: { label: 'See the commands', href: '/docs/cli-commands' } },
  { title: 'Talk instead of type', text: 'Dictate a prompt from the mobile app, and edit it before it goes.', Icon: Mic },
  { title: 'Open source', text: 'Read the code, or host the whole stack yourself.', Icon: CodeXml, more: { label: 'View on GitHub', href: GITHUB_REPO_URL } },
];

function MoreLink({ label, href }: More) {
  return (
    <Link
      href={href}
      {...(href.startsWith('http') && { target: '_blank', rel: 'noopener noreferrer' })}
      className="group inline-flex cursor-pointer items-center gap-1.5 text-foreground"
    >
      {label}
      <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

export function FeaturesSection() {
  return (
    <section id="features" className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeading
          title="One workspace for your agents"
          lead="Start them, watch them, review what they did, and step in from whichever device is in your hand."
        />
        <div className="space-y-20 sm:space-y-28">
          {FEATURES.map(({ title, text, more, hour, visual }, i) => (
            <article key={title} className="grid items-center gap-x-6 gap-y-8 lg:grid-cols-12">
              <div className={cn('site-reveal lg:col-span-4', i % 2 === 1 ? 'lg:order-1 lg:col-start-9 lg:pl-4 xl:pl-6' : 'lg:pr-4 xl:pr-6')}>
                <h3 className="text-3xl leading-[1.08] text-balance text-foreground sm:text-4xl xl:text-[2.75rem]">{title}</h3>
                <p className="mt-5 max-w-[44ch] text-base leading-relaxed text-pretty text-muted-foreground sm:text-lg">{text}</p>
                {more && <p className="mt-5"><MoreLink {...more} /></p>}
              </div>
              <div className={cn('site-reveal @container relative h-[25rem] overflow-hidden rounded-[2rem] sm:h-[31rem] lg:col-span-8 lg:row-start-1', i % 2 === 1 ? 'lg:col-start-1' : 'lg:col-start-5')}>
                <SkyStill hour={hour} east={i * 2.3} />
                {visual}
              </div>
            </article>
          ))}
        </div>
        <ul className="mt-20 grid gap-x-10 gap-y-12 border-t border-border pt-12 sm:mt-28 sm:grid-cols-2 lg:grid-cols-3">
          {ALSO.map(({ title, text, Icon, more }) => (
            <li key={title} className="site-reveal">
              <Icon aria-hidden className="size-5 text-muted-foreground" strokeWidth={1.6} />
              <h3 className="mt-4 text-lg text-foreground">{title}</h3>
              <p className="mt-1.5 max-w-[38ch] text-base leading-relaxed text-pretty text-muted-foreground">{text}</p>
              {more && <p className="mt-3 text-[15px]"><MoreLink {...more} /></p>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
