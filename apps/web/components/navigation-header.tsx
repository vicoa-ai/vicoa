'use client';

import '@/styles/site.css';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { SiteLogo } from '@/components/site-logo';
import { Bell, BookOpen, Menu, Newspaper, Sparkles } from 'lucide-react';

import { GithubIcon } from '@/components/github-icon';
import { UnifiedUserMenu } from '@/components/unified-user-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { GITHUB_REPO_URL } from '@/lib/constants/links';

/** Whether a page's sky (`data-sky`) has scrolled out from under the header. */
function usePastSky() {
  const pathname = usePathname();
  const [past, setPast] = useState(false);
  useEffect(() => {
    const sky = document.querySelector('[data-sky]');
    if (!sky) return;
    const sight = new IntersectionObserver(([entry]) => setPast(!entry.isIntersecting), { rootMargin: '0px 0px -95% 0px' });
    sight.observe(sky);
    return () => sight.disconnect();
  }, [pathname]);
  return past;
}

export function NavigationHeader() {
  const pastSky = usePastSky();
  return (
    <header data-site data-past-sky={pastSky || undefined} className="site-header sticky top-0 z-40 backdrop-blur-xl">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex justify-between items-center">
        <Link href="/" className="flex items-center">
          <SiteLogo />
        </Link>

        <nav className="hidden md:flex items-center space-x-2">
          <DropdownMenu>
            <DropdownMenuTrigger className="text-sm font-medium text-foreground/80 hover:text-foreground hover:bg-foreground/[0.06] px-3.5 py-2 rounded-full transition-colors focus:outline-none focus-visible:outline-none">
              Resources
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-68">
              <DropdownMenuItem asChild>
                <Link href="/features" className="cursor-pointer w-full flex items-center gap-3 p-3 rounded-md transition-colors">
                  <div className="flex items-center justify-center h-10 w-10 bg-foreground/[0.06] rounded-md flex-shrink-0">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">Features</span>
                    <span className="text-xs text-muted-foreground">Everything Vicoa can do</span>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/docs" className="cursor-pointer w-full flex items-center gap-3 p-3 rounded-md transition-colors">
                  <div className="flex items-center justify-center h-10 w-10 bg-foreground/[0.06] rounded-md flex-shrink-0">
                    <BookOpen className="h-5 w-5" />
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">Docs</span>
                    <span className="text-xs text-muted-foreground">Learn about Vicoa and get started</span>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/blog" className="cursor-pointer w-full flex items-center gap-3 p-3 rounded-md transition-colors">
                  <div className="flex items-center justify-center h-10 w-10 bg-foreground/[0.06] rounded-md flex-shrink-0">
                    <Newspaper className="h-5 w-5" />
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">Blog</span>
                    <span className="text-xs text-muted-foreground">Ideas, guides, and user stories</span>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/updates" className="cursor-pointer w-full flex items-center gap-3 p-3 rounded-md transition-colors">
                  <div className="flex items-center justify-center h-10 w-10 bg-foreground/[0.06] rounded-md flex-shrink-0">
                    <Bell className="h-5 w-5" />
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">Updates</span>
                    <span className="text-xs text-muted-foreground">What's new with Vicoa?</span>
                  </div>
                </Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Link
            href="/download"
            className="text-sm font-medium text-foreground/80 hover:text-foreground hover:bg-foreground/[0.06] px-3.5 py-2 rounded-full transition-colors"
          >
            Download
          </Link>

          <Link
            href="/pricing"
            className="text-sm font-medium text-foreground/80 hover:text-foreground hover:bg-foreground/[0.06] px-3.5 py-2 rounded-full transition-colors"
          >
            Pricing
          </Link>
        </nav>

        <div className="flex items-center gap-1 md:gap-4">
          <Suspense fallback={<div className="h-9" />}>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Vicoa on GitHub"
              title="Vicoa is open source. Star us on GitHub"
              className="flex size-9 items-center justify-center rounded-full text-foreground/80 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
            >
              <GithubIcon className="size-5" />
            </a>
            <DropdownMenu>
              <DropdownMenuTrigger className="md:hidden text-foreground/80 hover:text-foreground hover:bg-foreground/[0.06] p-2 rounded-full transition-colors">
                <Menu className="h-5 w-5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem asChild>
                  <Link href="/download" className="cursor-pointer w-full">
                    Download
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/pricing" className="cursor-pointer w-full">
                    Pricing
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/features" className="cursor-pointer w-full">
                    Features
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/docs" className="cursor-pointer w-full">
                    Docs
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/blog" className="cursor-pointer w-full">
                    Blog
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/updates" className="cursor-pointer w-full">
                    Updates
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="hidden md:flex">
              <UnifiedUserMenu variant="button" />
            </div>
          </Suspense>
        </div>
      </div>
    </header>
  );
}
