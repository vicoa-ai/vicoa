import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import olderBrowsers from '../scripts/postcss-older-browsers.cjs';

function run(css: string): string {
  return postcss([olderBrowsers()])
    .process(css, { from: undefined })
    .css.replace(/\s+/g, ' ')
    .replace(/ ?([{};]) ?/g, '$1')
    .trim();
}

describe('postcss-older-browsers', () => {
  it('fades a colour token without color-mix', () => {
    expect(run('.a{border-color:color-mix(in srgb,hsl(var(--border))40%,transparent)}')).toBe(
      '.a{border-color:hsl(var(--border)/40%)}',
    );
  });

  it('leaves what newer browsers read as it was', () => {
    const css = '@supports (color:color-mix(in lab,red,red)){.a{color:color-mix(in oklab,var(--x)40%,transparent)}}';
    expect(run(css)).toBe(css);
  });

  it('falls back to the first colour of any other mix', () => {
    expect(run('.a{color:color-mix(in srgb,hsl(var(--a)),hsl(var(--b))22%)}')).toBe(
      '.a{color:hsl(var(--a))}' +
        '@supports (color:color-mix(in lab,red,red)){.a{color:color-mix(in srgb,hsl(var(--a)),hsl(var(--b))22%)}}',
    );
  });

  it('writes a palette colour as rgb first, the same colour', () => {
    expect(run(':root{--red:oklch(63.7% .237 25.331)}')).toBe(
      ':root{--red:rgb(251 44 54)}@supports (color:oklch(0 0 0)){:root{--red:oklch(63.7% .237 25.331)}}',
    );
    expect(run('.a{color:oklab(100% 0 0/.2)}')).toContain('.a{color:rgb(255 255 255/0.2)}');
  });

  it('adds a transform only where translate is unknown', () => {
    const out = run('.a{--tw-translate-x:-50%;translate:var(--tw-translate-x)var(--tw-translate-y)}');
    expect(out).toContain('.a{--tw-translate-x:-50%;translate:var(--tw-translate-x)var(--tw-translate-y)}');
    expect(out).toContain(
      '@supports not (translate:none){.a{--old-translate:translate(var(--tw-translate-x),var(--tw-translate-y));transform:',
    );
    expect(out).toContain('@property --old-translate{syntax:"*";inherits:false;initial-value:translate(0)}');
  });

  it('writes a scale in percent as a number, which transform needs there', () => {
    expect(run('.a{--tw-scale-x:95%}')).toBe(
      '.a{--tw-scale-x:95%}@supports not (translate:none){.a{--tw-scale-x:0.95}}',
    );
    expect(run('.a{--tw-scale-x:calc(100%*-1)}')).toContain('{--tw-scale-x:-1}');
  });

  it('keeps an empty fallback readable to a browser that wants something in it', () => {
    expect(run('.a{filter:var(--blur,)var(--sepia,)}')).toBe('.a{filter:var(--blur, )var(--sepia, )}');
  });

  it('leaves keyframes alone', () => {
    const css = '@keyframes in{from{scale:.9}}';
    expect(run(css)).toBe(css);
  });

  it('gives a dynamic viewport height a plain one before it', () => {
    expect(run('.a{height:calc(100dvh - 56px)}')).toBe('.a{height:calc(100vh - 56px);height:calc(100dvh - 56px)}');
  });
});
