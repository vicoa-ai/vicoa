'use client';

import { useEffect } from 'react';
import Image from 'next/image';
import { ArrowRight } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { useTheme } from '@/components/theme-provider';
import { Button } from '@/components/ui/button';
import { trackLookChosen, trackLookViewed } from '@/lib/desktop-telemetry';
import { cn } from '@/lib/utils';

const SCHEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

type Scheme = (typeof SCHEMES)[number]['value'];

/**
 * `hsl(var(--…))` rather than `bg-background`: Tailwind resolves that utility's
 * color on <html>, so a nested `.light` or `.dark` can't change it.
 */
function MiniWindow({ palette, className }: { palette: 'light' | 'dark'; className?: string }) {
  const line = 'h-1 rounded-full bg-[hsl(var(--foreground)/0.22)]';
  return (
    <div
      className={cn(
        palette,
        'absolute inset-x-4 inset-y-3.5 flex overflow-hidden rounded-md border border-[hsl(var(--foreground)/0.14)] bg-[hsl(var(--background))]',
        className
      )}
    >
      <div className="flex w-[30%] flex-col gap-1.5 border-r border-[hsl(var(--foreground)/0.1)] bg-[hsl(var(--foreground)/0.04)] p-1.5">
        <div className="mb-0.5 flex gap-0.5">
          <span className="size-1 rounded-full bg-red-400" />
          <span className="size-1 rounded-full bg-yellow-400" />
          <span className="size-1 rounded-full bg-green-400" />
        </div>
        <span className={cn(line, 'w-full')} />
        <span className={cn(line, 'w-3/4')} />
        <span className={cn(line, 'w-5/6')} />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2">
        <span className="h-2 w-1/2 self-end rounded-sm bg-[hsl(var(--foreground)/0.12)]" />
        <span className={cn(line, 'w-4/5')} />
        <span className={cn(line, 'w-3/5')} />
        <span className="mt-auto flex h-4 items-center justify-end rounded-sm border border-[hsl(var(--foreground)/0.14)] bg-[hsl(var(--foreground)/0.05)] px-1">
          <span className="size-1.5 rounded-full bg-[hsl(var(--foreground)/0.8)]" />
        </span>
      </div>
    </div>
  );
}

function SchemePreview({ scheme }: { scheme: Scheme }) {
  if (scheme !== 'system') return <MiniWindow palette={scheme} />;
  return (
    <>
      <MiniWindow palette="dark" className="[clip-path:polygon(57%_0,100%_0,100%_100%,41%_100%)]" />
      <MiniWindow palette="light" className="[clip-path:polygon(0_0,58%_0,42%_100%,0_100%)]" />
    </>
  );
}

export function CustomizeLookStep({ onContinue }: { onContinue: () => void }) {
  const { theme, setTheme } = useTheme();

  useEffect(() => {
    trackLookViewed();
  }, []);

  const finish = () => {
    setTheme(theme);
    trackLookChosen(theme);
    onContinue();
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-6 pb-11 text-center">
      <Image
        src="/images/vicoa-light.webp"
        alt=""
        width={0}
        height={0}
        sizes="100vw"
        className="h-12 w-auto opacity-90"
      />
      <h1 id="look-title" className="mt-6 text-2xl font-semibold text-foreground">
        Customize the look of Vicoa
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        Choose a color scheme. You can change it later in Settings → Appearance.
      </p>

      <RadioGroup.Root
        value={theme}
        onValueChange={(value) => {
          const scheme = SCHEMES.find((s) => s.value === value);
          if (scheme) setTheme(scheme.value);
        }}
        aria-labelledby="look-title"
        orientation="horizontal"
        className="mt-8 grid w-full grid-cols-3 gap-5"
      >
        {SCHEMES.map(({ value, label }) => (
          <RadioGroup.Item
            key={value}
            value={value}
            className="group cursor-pointer rounded-xl text-sm text-muted-foreground outline-none data-[state=checked]:text-foreground"
          >
            <span className="relative block h-28 rounded-xl bg-foreground/[0.06] outline-2 outline-offset-4 outline-transparent transition-colors group-hover:bg-foreground/10 group-focus-visible:outline-ring/60 group-data-[state=checked]:outline-primary">
              <SchemePreview scheme={value} />
            </span>
            <span className="mt-3 block group-data-[state=checked]:font-medium">{label}</span>
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>

      <Button onClick={finish} className="mt-9 min-w-[160px] gap-2">
        Continue
        <ArrowRight className="h-4 w-4" />
      </Button>
    </div>
  );
}
