'use client';

import { createContext, useContext } from 'react';

/** What a page's header needs to know of the desktop window around it. Inert
 *  on web. */
export interface DesktopChrome {
  isDesktop: boolean;
  /** The sidebar is put away and the header is the window's top row, so the
   *  window's own corner (`DesktopTitlebarCorner`) lies over the start of it. */
  cornerInHeader: boolean;
}

const DesktopChromeContext = createContext<DesktopChrome>({ isDesktop: false, cornerInHeader: false });

export const DesktopChromeProvider = DesktopChromeContext.Provider;

export const useDesktopChrome = (): DesktopChrome => useContext(DesktopChromeContext);
