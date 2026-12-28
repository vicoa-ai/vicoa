import { usePathname } from 'next/navigation';

/** A public share page's reader has no dashboard to open a session in, nor
 *  agents to know its sender as. */
export function useInDashboard(): boolean {
  return usePathname()?.startsWith('/dashboard') ?? false;
}
