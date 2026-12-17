import { describe, expect, it } from 'vitest';

import { isEditableTarget } from './editable-target';

describe('isEditableTarget', () => {
  const el = (tagName: string, extra: Record<string, unknown> = {}) =>
    ({ tagName, closest: () => null, ...extra }) as unknown as EventTarget;

  it('claims nothing on plain markup', () => {
    expect(isEditableTarget(el('DIV'))).toBe(false);
    expect(isEditableTarget(el('BODY'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('defers to fields that take typing', () => {
    expect(isEditableTarget(el('TEXTAREA'))).toBe(true);
    expect(isEditableTarget(el('INPUT'))).toBe(true);
    expect(isEditableTarget(el('SELECT'))).toBe(true);
  });

  it('defers to contenteditable, directly or by ancestor', () => {
    expect(isEditableTarget(el('DIV', { isContentEditable: true }))).toBe(true);
    expect(
      isEditableTarget(el('SPAN', { closest: (s: string) => (s.includes('contenteditable') ? {} : null) })),
    ).toBe(true);
  });

  it('tolerates a target that is not an element', () => {
    // A paste can target the document itself, which has no `tagName`.
    expect(isEditableTarget({} as EventTarget)).toBe(false);
    expect(isEditableTarget({ nodeType: 9 } as unknown as EventTarget)).toBe(false);
  });
});
