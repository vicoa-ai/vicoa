import Image from 'next/image';
import { cn } from '@/lib/utils';

export function SiteLogo({ className }: { className?: string }) {
  const size = cn('h-8 w-auto', className);
  return (
    <>
      <Image data-logo="on-dark" src="/images/vicoa-logo-text.webp" alt="Vicoa" width={89} height={32} className={cn(size, 'hidden dark:block')} />
      <Image data-logo="on-light" src="/images/vicoa-logo-text-white.webp" alt="Vicoa" width={89} height={32} className={cn(size, 'dark:hidden')} />
    </>
  );
}
