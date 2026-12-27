'use client';

import { createContext } from 'react';

// Create a context for dashboard navigation
export interface DashboardNavigationContextType {
  openSession: (instanceId: string) => void;
  openSidebar: () => void;
}

export const DashboardNavigationContext = createContext<DashboardNavigationContextType | null>(null);
