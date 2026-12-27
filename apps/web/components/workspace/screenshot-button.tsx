'use client';

import { useState } from 'react';
import { Camera } from 'lucide-react';
import { TipButton } from '@/components/files-git-panel/panel-parts';
import { capturePage } from '@/lib/browser/pages';
import type { ComposerTarget } from '@/lib/composer-target';
import type { PageArea } from '@/lib/desktop-browser';
import { toast } from '@/lib/toast';

export function ScreenshotButton({
  id,
  composer,
  label,
  area,
  once = false,
}: {
  id: string;
  composer: ComposerTarget | null;
  label: string;
  area?: PageArea;
  once?: boolean;
}) {
  const [state, setState] = useState<'ready' | 'taking' | 'taken'>('ready');
  const take = async () => {
    if (!composer) return;
    setState('taking');
    const picture = await capturePage(id, area).catch(() => null);
    if (picture) composer.addFiles([picture]);
    else toast.error("Couldn't take a screenshot");
    setState(picture && once ? 'taken' : 'ready');
  };
  return (
    <TipButton label={label} disabled={!composer || state !== 'ready'} extraClass="cursor-pointer" onClick={() => void take()}>
      <Camera className="h-4 w-4" />
    </TipButton>
  );
}
