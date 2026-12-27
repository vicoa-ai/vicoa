'use client';

import { useContext } from 'react';
import { Menu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DesktopCollapsedLead } from '@/components/desktop/window-chrome';
import { useDesktopChrome } from '@/components/dashboard/desktop-chrome-context';
import { NO_DRAG } from '@/lib/app-region';
import { DashboardNavigationContext } from '@/lib/contexts/dashboard-navigation-context';
import { cn } from '@/lib/utils';

/** Opens the web sidebar on a phone, the one width at which nothing of it is
 *  on screen. Renders nothing on desktop, or on a page without the sidebar. */
export function OpenSidebarButton({ className }: { className?: string }) {
  const navigation = useContext(DashboardNavigationContext);
  const { isDesktop } = useDesktopChrome();
  if (isDesktop || !navigation) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      style={NO_DRAG}
      className={cn('h-8 w-8 sm:hidden', className)}
      onClick={navigation.openSidebar}
      title="Open sidebar"
    >
      <Menu className="h-5 w-5" />
      <span className="sr-only">Open sidebar</span>
    </Button>
  );
}

/**
 * What every page header starts with: the way back to a sidebar that is not
 * beside it. `className` places the phone's button, which stands in for the
 * page's icon there (hide that below `sm`).
 */
export function PageHeaderLead({ className }: { className?: string }) {
  return (
    <>
      <DesktopCollapsedLead />
      <OpenSidebarButton className={className} />
    </>
  );
}
