import { describe, expect, it } from 'vitest';

import { imageDataUrl, localAssetPath, rawTextSafe } from './html-assets';

describe('localAssetPath', () => {
  it('resolves beside the page and up from it', () => {
    expect(localAssetPath('docs/report.html', 'report.css')).toBe('docs/report.css');
    expect(localAssetPath('docs/report.html', './shots/home.png')).toBe('docs/shots/home.png');
    expect(localAssetPath('docs/report.html', '../src/app.js')).toBe('src/app.js');
    expect(localAssetPath('index.html', 'app.js?v=3#top')).toBe('app.js');
    expect(localAssetPath('index.html', 'my%20chart.png')).toBe('my chart.png');
  });

  it('leaves the web, data, anchors, the site root and the project parent alone', () => {
    for (const ref of ['https://cdn.example.com/x.css', '//cdn.example.com/x.js', 'data:image/png;base64,AA', '#top', '/static/x.css', '', 'mailto:a@b.c']) {
      expect(localAssetPath('docs/report.html', ref)).toBeNull();
    }
    expect(localAssetPath('docs/report.html', '../../outside.css')).toBeNull();
  });
});

describe('imageDataUrl', () => {
  it('uses the extension for the type and escapes SVG text', () => {
    expect(imageDataUrl('a/b.png', { base64: 'AAAA' })).toBe('data:image/png;base64,AAAA');
    expect(imageDataUrl('logo.svg', { text: '<svg/>' })).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E');
    expect(imageDataUrl('notes.txt', { text: 'hi' })).toBeNull();
    expect(imageDataUrl('photo.png', { text: 'not base64' })).toBeNull();
  });
});

describe('rawTextSafe', () => {
  it('keeps a closing tag inside the text from ending the element', () => {
    expect(rawTextSafe('a = "</script>"; b = "</SCRIPT"', 'script')).toBe('a = "<\\/script>"; b = "<\\/SCRIPT"');
    expect(rawTextSafe('p::after { content: "</style>" }', 'style')).toBe('p::after { content: "<\\/style>" }');
  });
});
