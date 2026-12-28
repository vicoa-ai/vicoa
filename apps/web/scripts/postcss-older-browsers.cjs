/**
 * PostCSS step after Tailwind, which writes for Chrome 111 and Safari 16.4; this
 * gives older browsers the same look, back to Chrome 99, the first with `@layer`.
 *
 * - A `color-mix()` or `oklch()` that goes through a `var()` only fails once
 *   computed, so an earlier declaration is no fallback: the newer colour goes
 *   behind `@supports`.
 * - `transform` stands in for `translate`, `scale` and `rotate` (Chrome 104) only
 *   where they are unknown: a browser that knows both applies both.
 * - Chrome 102 takes `var(--x,)` of a registered property as having no fallback,
 *   but reads `var(--x, )`.
 */

const MIX_SUPPORT = '(color:color-mix(in lab,red,red))';
const OKLCH_SUPPORT = '(color:oklch(0 0 0))';
const NO_TRANSLATE = 'not (translate:none)';

const FADED_TOKEN = /color-mix\(in \w+,\s*hsl\(var\((--[\w-]+)\)\)\s*([\d.]+%),\s*transparent\)/g;
const OKL_COLOR = /okl(ab|ch)\(\s*([\d.]+)(%?)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*(?:\/\s*([\d.]+)(%?)\s*)?\)/g;
const EMPTY_FALLBACK = /(var\(--[\w-]+),\)/g;
const TW_PAIR = /^var\((--tw-(?:translate|scale)-x)\)\s*var\((--tw-(?:translate|scale)-y)\)$/;
const TW_SCALE_PERCENT = /^(-?[\d.]+)%$/;
const TW_SCALE_NEGATED = /^calc\((-?[\d.]+)%\s*\*\s*-1\)$/;
const TRANSFORM = 'var(--old-translate) var(--old-rotate) var(--old-scale)';
const UNMOVED = { translate: 'translate(0)', rotate: 'rotate(0deg)', scale: 'scale(1)' };

/** The numbers are from https://bottosson.github.io/posts/oklab/ */
function toRgb(_, space, l, lPercent, x, y, alpha, alphaPercent) {
  const L = lPercent ? l / 100 : Number(l);
  const hue = (y * Math.PI) / 180;
  const [a, b] = space === 'ch' ? [x * Math.cos(hue), x * Math.sin(hue)] : [Number(x), Number(y)];
  const long = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channels = [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ].map((v) => {
    const encoded = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, encoded)) * 255);
  });
  return alpha === undefined
    ? `rgb(${channels.join(' ')})`
    : `rgb(${channels.join(' ')}/${alphaPercent ? alpha / 100 : Number(alpha)})`;
}

function mixToFirstColor(value) {
  const start = value.indexOf('color-mix(');
  if (start < 0) return value;
  let depth = 0;
  const commas = [];
  for (let i = start + 'color-mix'.length; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ',' && depth === 1) commas.push(i);
    else if (value[i] === ')' && --depth === 0) {
      const first = value.slice(commas[0] + 1, commas[1]).trim().replace(/\s*[\d.]+%$/, '');
      return mixToFirstColor(value.slice(0, start) + first + value.slice(i + 1));
    }
  }
  return value;
}

function scaleNumber(value) {
  const percent = value.match(TW_SCALE_PERCENT);
  if (percent) return String(percent[1] / 100);
  const negated = value.match(TW_SCALE_NEGATED);
  return negated ? String(-negated[1] / 100) : null;
}

function transformPart(prop, value) {
  if (value === 'none') return UNMOVED[prop];
  const pair = value.match(TW_PAIR);
  return pair ? `${prop}(var(${pair[1]}),var(${pair[2]}))` : `${prop}(${value})`;
}

function isInside(node, name, pattern) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'atrule' && p.name.endsWith(name) && pattern.test(p.params)) return true;
  }
  return false;
}

const olderBrowsers = () => ({
  postcssPlugin: 'vicoa-older-browsers',
  Once(root, { AtRule, Declaration }) {
    root.walkDecls((decl) => {
      if (decl.value.includes(',)')) decl.value = decl.value.replace(EMPTY_FALLBACK, '$1, )');
    });

    const rules = [];
    root.walkRules((rule) => {
      if (!isInside(rule, 'keyframes', /./) && !isInside(rule, 'supports', /color-mix|translate:none/)) rules.push(rule);
    });
    let transforms = false;

    for (const rule of rules) {
      const companions = new Map();
      const companion = (condition, prop, value, important) => {
        if (!companions.has(condition)) companions.set(condition, rule.clone({ nodes: [] }));
        companions.get(condition).append(new Declaration({ prop, value, important }));
      };

      for (const decl of rule.nodes.filter((node) => node.type === 'decl')) {
        const { prop, value, important } = decl;
        if (value.includes('color-mix(')) {
          const faded = value.replace(FADED_TOKEN, 'hsl(var($1)/$2)');
          decl.value = mixToFirstColor(faded);
          if (decl.value !== faded) companion(MIX_SUPPORT, prop, value, important);
        } else if (/okl(ab|ch)\(/.test(value)) {
          const plain = value.replace(OKL_COLOR, toRgb);
          if (plain === value) continue;
          decl.value = plain;
          companion(OKLCH_SUPPORT, prop, value, important);
        } else if (/\d[dsl]vh\b/.test(value)) {
          decl.cloneBefore({ value: value.replace(/(\d)[dsl]vh\b/g, '$1vh') });
        } else if (/^--tw-scale-[xyz]$/.test(prop)) {
          const number = scaleNumber(value);
          if (number) companion(NO_TRANSLATE, prop, number, important);
        } else if (prop in UNMOVED) {
          companion(NO_TRANSLATE, `--old-${prop}`, transformPart(prop, value), important);
          companion(NO_TRANSLATE, 'transform', TRANSFORM, important);
          transforms = true;
        }
      }

      for (const [condition, copy] of [...companions].reverse()) {
        rule.after(new AtRule({ name: 'supports', params: condition, nodes: [copy] }));
      }
    }

    if (transforms) {
      for (const [part, value] of Object.entries(UNMOVED)) {
        root.append(
          new AtRule({
            name: 'property',
            params: `--old-${part}`,
            nodes: [
              new Declaration({ prop: 'syntax', value: '"*"' }),
              // Inherited, a child with its own `transform` would repeat its parent's.
              new Declaration({ prop: 'inherits', value: 'false' }),
              new Declaration({ prop: 'initial-value', value }),
            ],
          }),
        );
      }
    }
  },
});
olderBrowsers.postcss = true;

module.exports = olderBrowsers;
