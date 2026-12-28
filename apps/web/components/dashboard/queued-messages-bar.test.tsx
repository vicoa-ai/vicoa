import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { appendAnnotations, createAnnotation } from '@/lib/chat-annotations';
import { QueuedMessagesBar } from './queue-status';

function visibleText(text: string, attachmentCount = 0): string {
  const html = renderToStaticMarkup(<QueuedMessagesBar instanceId="s1" items={[{ id: 'm1', text, attachmentCount }]} />);
  return html.replace(/<[^>]+>/g, '').trim();
}

describe('QueuedMessagesBar', () => {
  it('shows the quote and the comment of a message with nothing typed', () => {
    const text = appendAnnotations('', [createAnnotation('the sidebar order', 'why this one?')]);
    expect(visibleText(text)).toBe('the sidebar orderComment: why this one?');
  });

  it('shows a quote sent without a comment', () => {
    expect(visibleText(appendAnnotations('', [createAnnotation('the sidebar order')]))).toBe('the sidebar order');
  });

  it('shows every quote after what was typed, without the markup the agent reads', () => {
    const text = appendAnnotations('look at these', [createAnnotation('first', 'too long'), createAnnotation('second')]);
    expect(visibleText(text)).toBe('look at these firstComment: too longsecond');
  });

  it('counts the attachments of a message that is nothing else', () => {
    expect(visibleText('', 1)).toBe('1 attachment');
    expect(visibleText('', 3)).toBe('3 attachments');
    expect(visibleText('see this', 1)).toBe('see this');
  });

  it('leaves a message without quotes as typed', () => {
    expect(visibleText('run the tests')).toBe('run the tests');
  });
});
