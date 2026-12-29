'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import posthog from 'posthog-js';
import useSWR from 'swr';
import { Check, ChevronDown, Copy, Download, Loader2, Mail } from 'lucide-react';
import { CopyCommand } from '@/components/copy-command';
import {
  ANDROID_APP_URL,
  IOS_APP_URL,
  detectMacArch,
  detectPlatform,
  heroFor,
  type DesktopUrls,
  type HeroAction,
  type PlatformId,
} from '@/components/download/download-catalog';
import { Button } from '@/components/ui/button';
import { Collapse } from '@/components/ui/collapse';
import { StateIcon } from '@/components/ui/icon-swap';
import { ContentSwap, TextSwap } from '@/components/ui/swap';
import { getBackendAPI, refusalReason } from '@/lib/backend-api';
import { CLI_INSTALL_COMMAND, CLI_INSTALL_COMMAND_WINDOWS } from '@/lib/cli-install';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

type PhonePlatform = Extract<PlatformId, 'ios' | 'android'>;

const DOWNLOAD_PAGE = '/download';

const STORES: Record<PhonePlatform, { href: string; badge: string; alt: string; track: string }> = {
  ios: {
    href: IOS_APP_URL,
    badge: '/images/appstore.webp',
    alt: 'Download on the App Store',
    track: 'hero-ios',
  },
  android: {
    href: ANDROID_APP_URL,
    badge: '/images/android-google-play.webp',
    alt: 'Get it on Google Play',
    track: 'hero-android',
  },
};

function isPhone(platform: PlatformId | null): platform is PhonePlatform {
  return platform === 'ios' || platform === 'android';
}

function trackDownload(target: string) {
  posthog.capture('download_clicked', { target, placement: 'connect_computer' });
}

async function fetchDesktopUrls(url: string): Promise<DesktopUrls> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Failed to load the desktop downloads');
  return response.json();
}

/** Render only once the machine list has loaded: the server has no platform to detect. */
export function ConnectComputerPanel() {
  const [platform] = useState(detectPlatform);
  return (
    <div className="custom-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-8 font-mono">
      <div className="motion-fade-in m-auto flex w-full max-w-sm flex-col items-center text-center">
        <Image
          src="/images/vicoa-light.webp"
          alt=""
          aria-hidden
          width={0}
          height={0}
          sizes="100vw"
          className="h-12 w-auto opacity-90"
        />
        <h1 className="mt-6 text-2xl font-light text-foreground">Connect your computer</h1>
        {isPhone(platform) ? <FromPhone /> : <OnComputer platform={platform} />}
      </div>
      {isPhone(platform) && <PhoneStore platform={platform} />}
    </div>
  );
}

function Lead({ children }: { children: string }) {
  return (
    <p className="mt-2.5 text-balance text-sm leading-relaxed text-muted-foreground">{children}</p>
  );
}

function desktopActions(platform: PlatformId | null, urls: DesktopUrls | undefined): HeroAction[] {
  if (!platform) return [{ label: 'Download Vicoa', track: 'hero-unknown' }];
  return heroFor(platform, platform === 'macos' ? detectMacArch() : 'unknown', urls).actions;
}

function OnComputer({ platform }: { platform: PlatformId | null }) {
  const { data: urls } = useSWR('/api/desktop-downloads', fetchDesktopUrls, {
    revalidateOnFocus: false,
  });
  const [showCli, setShowCli] = useState(false);

  return (
    <>
      <Lead>Your agents run on your computer. Install Vicoa there and sign in with this account.</Lead>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
        {desktopActions(platform, urls).map((action, i) => (
          <Button key={action.track} asChild variant={i === 0 ? 'default' : 'outline'}>
            <a href={action.href ?? DOWNLOAD_PAGE} onClick={() => trackDownload(action.track)}>
              {i === 0 && <Download />}
              {action.label}
            </a>
          </Button>
        ))}
      </div>
      <Link
        href={`${DOWNLOAD_PAGE}#all-platforms`}
        className="mt-3 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
      >
        Other platforms
      </Link>

      <button
        type="button"
        aria-expanded={showCli}
        onClick={() => setShowCli((shown) => !shown)}
        className="mt-14 inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        Setting up a server? Use the CLI
        <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', showCli && 'rotate-180')} />
      </button>
      {/* Takes no height, or the centered page above would move up as it opens. */}
      <div className="h-0 w-full">
        <Collapse open={showCli}>
          <div className="space-y-2 pt-3.5 text-left">
            <CopyCommand command={CLI_INSTALL_COMMAND} />
            <CopyCommand command="vicoa daemon" />
            <p className="text-[11px] text-muted-foreground/70">
              On Windows, install it in PowerShell with{' '}
              <code className="whitespace-nowrap">{CLI_INSTALL_COMMAND_WINDOWS}</code>
            </p>
          </div>
        </Collapse>
      </div>
    </>
  );
}

function FromPhone() {
  const { data, error } = useSWR(
    'onboarding-download-link',
    () => getBackendAPI(true).getDownloadLinkRecipient(),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const answered = data !== undefined || error !== undefined;

  return (
    <>
      <Lead>
        Your agents run on your computer. Once Vicoa is installed there, you can use them from this
        phone.
      </Lead>
      <div className="mt-7 min-h-32 w-full">
        {answered && (data?.email ? <EmailLink email={data.email} /> : <CopyLink />)}
      </div>
    </>
  );
}

function EmailLink({ email }: { email: string }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');

  const send = async () => {
    setState('sending');
    try {
      await getBackendAPI(true).emailDownloadLink();
      posthog.capture('download_link_requested', { method: 'email' });
      setState('sent');
    } catch (err) {
      setState('idle');
      toast.error("Couldn't send the link", { description: refusalReason(err) });
    }
  };

  return (
    <ContentSwap value={state === 'sent' ? 'sent' : 'send'}>
      {state === 'sent' ? (
        <div role="status" className="flex flex-col items-center gap-2 text-sm">
          <p className="flex min-h-11 items-center gap-2 text-foreground">
            <Check className="size-4 shrink-0 text-success" aria-hidden />
            <span className="min-w-0 break-all">Link sent to {email}</span>
          </p>
          <p className="text-balance text-[13px] leading-relaxed text-muted-foreground">
            Open it on your computer and sign in with the same account.
          </p>
          <button
            type="button"
            onClick={() => setState('idle')}
            className="cursor-pointer text-[13px] text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
          >
            Send again
          </button>
        </div>
      ) : (
        <>
          <Button onClick={send} disabled={state === 'sending'} className="h-11 w-full text-[15px]">
            <StateIcon state={state}>
              {state === 'sending' ? <Loader2 className="animate-spin" /> : <Mail />}
            </StateIcon>
            Email me the download link
          </Button>
          <p className="mt-2.5 break-all text-[13px] text-muted-foreground">
            We&apos;ll send it to {email}
          </p>
        </>
      )}
    </ContentSwap>
  );
}

function CopyLink() {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(new URL(DOWNLOAD_PAGE, window.location.origin).href);
      posthog.capture('download_link_requested', { method: 'copy' });
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Couldn't copy the link");
    }
  };

  return (
    <>
      <Button onClick={copy} className="h-11 w-full text-[15px]">
        <StateIcon state={copied ? 'copied' : 'copy'}>{copied ? <Check /> : <Copy />}</StateIcon>
        <TextSwap>{copied ? 'Copied' : 'Copy the download link'}</TextSwap>
      </Button>
      <p className="mt-2.5 text-[13px] text-muted-foreground">Open it on your computer.</p>
    </>
  );
}

function PhoneStore({ platform }: { platform: PhonePlatform }) {
  const store = STORES[platform];
  return (
    <div className="mt-8 flex shrink-0 flex-col items-center gap-3">
      <p className="text-[13px] text-muted-foreground">Get the app for this phone</p>
      <a
        href={store.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => trackDownload(store.track)}
        className="transition-opacity hover:opacity-80"
      >
        <Image src={store.badge} alt={store.alt} width={140} height={42} className="h-10 w-auto" />
      </a>
    </div>
  );
}
