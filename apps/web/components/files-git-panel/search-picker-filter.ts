import type { ReactNode } from 'react';

export interface PickerItem {
  id: string;
  label: string;
  /** Dimmed, after the label. */
  detail?: string;
  trailing?: ReactNode;
  title?: string;
}

export interface PickerGroup {
  label?: string;
  items: PickerItem[];
}

export function filterGroups(groups: readonly PickerGroup[], query: string): PickerGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        const text = `${item.label} ${item.detail ?? ''}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter((group) => group.items.length > 0);
}
