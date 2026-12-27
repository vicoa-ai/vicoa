import { describe, expect, test } from 'vitest';
import type { PickedElement } from '@/lib/desktop-browser';
import { buildAnnotationBlock, createAnnotation } from '@/lib/chat-annotations';
import { parseUserMessage } from '@/lib/user-message-parts';
import { elementQuote, errorsQuote } from './page-quotes';

const button: PickedElement = {
  tag: 'button',
  label: 'Save changes',
  selector: '#billing > button',
  html: '<button class="primary">Save changes</button>',
  css: 'color: rgb(255, 255, 255)',
  width: 96,
  height: 32,
  area: { left: 0, top: 0, width: 0.1, height: 0.1 },
  up: 0,
  components: ['SaveButton', 'BillingForm'],
  source: 'src/billing.tsx:42',
};

describe('elementQuote', () => {
  test('opens with what the element is, then says where to find it', () => {
    expect(elementQuote('http://localhost:3000/settings?tab=billing', button)).toBe(
      [
        '<button> "Save changes"',
        'Page: http://localhost:3000/settings?tab=billing',
        'Component: SaveButton, in BillingForm',
        'Source: src/billing.tsx:42',
        'Selector: #billing > button',
        'Size: 96 × 32 px',
        'CSS: color: rgb(255, 255, 255)',
        'HTML: <button class="primary">Save changes</button>',
      ].join('\n'),
    );
  });

  test('leaves out what the page does not say', () => {
    const plain = { ...button, tag: 'div', label: '', css: '', components: [], source: null };
    const quote = elementQuote('http://localhost:3000/', plain);
    expect(quote.split('\n')[0]).toBe('<div>');
    expect(quote).not.toMatch(/Component|Source|CSS/);
  });

  test('drops the query of a page that is not on this computer', () => {
    const quote = elementQuote('https://app.example.com/reset?token=abc#x', button);
    expect(quote).toContain('Page: https://app.example.com/reset\n');
    expect(quote).not.toContain('abc');
  });

  test('is read back whole from the sent message', () => {
    const quote = elementQuote('http://localhost:3000/', button);
    const sent = buildAnnotationBlock([createAnnotation(quote, 'make it blue', 'element')]);
    expect(parseUserMessage(sent).passages).toEqual([{ quote, comment: 'make it blue' }]);
  });
});

test('errorsQuote lists each error with its place in the page', () => {
  const errors = [
    { text: 'Uncaught TypeError: x is null', at: 'http://localhost:3000/app.js:12', count: 3 },
    { text: 'Failed', at: '', count: 1 },
  ];
  expect(errorsQuote('http://localhost:3000/a', errors)).toBe(
    [
      '2 console errors on localhost:3000',
      'Page: http://localhost:3000/a',
      'Uncaught TypeError: x is null (3 times)',
      '  at app.js:12',
      'Failed',
    ].join('\n'),
  );
  expect(errorsQuote('http://localhost:3000/a', [errors[1]])).toMatch(/^Console error on localhost:3000\n/);
});
