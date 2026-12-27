import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AnnotationChips } from './annotation-chips';

function render(count: number, comment = ''): string {
  const annotations = Array.from({ length: count }, (_, i) => ({ id: `${i}`, quote: `passage ${i + 1}`, comment }));
  return renderToStaticMarkup(
    <AnnotationChips annotations={annotations} onUpdateComment={() => {}} onRemove={() => {}} onClear={() => {}} />,
  );
}

describe('AnnotationChips', () => {
  it('draws one chip per passage, with its text', () => {
    const html = render(3);
    for (const text of ['passage 1', 'passage 2', 'passage 3']) expect(html).toContain(text);
    expect(html).not.toContain('+');
  });

  it('shows a comment beside its passage', () => {
    expect(render(1, 'why this one?')).toContain('why this one?');
    expect(render(1)).not.toContain('Comment:');
  });

  it('folds what is past three into "+N"', () => {
    const html = render(5);
    expect(html).toContain('passage 3');
    expect(html).not.toContain('passage 4');
    expect(html).toContain('+2');
  });

  it('names a page element or console errors by the first line only', () => {
    const quote = '<button> "Save"\nPage: http://localhost:3000/';
    const html = renderToStaticMarkup(
      <AnnotationChips
        annotations={[{ id: 'a', quote, comment: '', subject: 'element' }]}
        onUpdateComment={() => {}}
        onRemove={() => {}}
        onClear={() => {}}
      />,
    );
    expect(html).toContain('&lt;button&gt; &quot;Save&quot;</span>');
    expect(html).not.toContain('localhost:3000');
  });
});
