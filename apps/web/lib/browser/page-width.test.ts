import { expect, test } from 'vitest';
import { fitPage, pageColumn } from './page-width';

const whole = { width: '100%', height: '100%' };

test('a page with room for its width is not scaled', () => {
  expect(fitPage(null, 300)).toEqual(whole);
  expect(fitPage('phone', 390)).toEqual(whole);
});

test('a page wider than its tab is laid out at full width and shrunk to fit', () => {
  expect(fitPage('tablet', 384)).toEqual({
    width: 768,
    height: '200%',
    transform: 'scale(0.5)',
    transformOrigin: '0 0',
  });
});

test('a page that is not on screen has no size to fit', () => {
  expect(fitPage('phone', 0)).toEqual(whole);
});

test('the column is never wider than the tab', () => {
  expect(pageColumn(null)).toEqual({ left: 0, width: '100%' });
  expect(pageColumn('phone').width).toBe('min(100%, 390px)');
});
