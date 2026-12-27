'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

/**
 * A day drawn in the logo's blues, on one WebGL quad. The CSS gradient under it
 * shows the same hour until it runs, or where WebGL is missing.
 */

type Rgb = readonly [number, number, number];

type SkyHour = {
  zenith: Rgb;
  middle: Rgb;
  horizon: Rgb;
  /** Far ridge; nearer ones are darker mixes of it with `near`. */
  far: Rgb;
  near: Rgb;
  cloud: Rgb;
  glow: Rgb;
  /** Sun or moon, in units of the panel's width and height from the bottom left. */
  light: readonly [number, number];
  stars: number;
};

const rgb = (hex: number): Rgb => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

export const SKY_HOURS = {
  dawn: {
    zenith: rgb(0x1d3f8f), middle: rgb(0x4d8fd6), horizon: rgb(0xf6cdb0),
    far: rgb(0x7f9cc9), near: rgb(0x16264f), cloud: rgb(0xffdcc4), glow: rgb(0xffc9a0),
    light: [0.09, 0.62], stars: 0.12,
  },
  morning: {
    zenith: rgb(0x2b6cbd), middle: rgb(0x74b6ea), horizon: rgb(0xfde4cc),
    far: rgb(0x97b9dc), near: rgb(0x1a3866), cloud: rgb(0xfff2e4), glow: rgb(0xffe9c9),
    light: [0.94, 0.66], stars: 0,
  },
  noon: {
    zenith: rgb(0x0f63c4), middle: rgb(0x3ea0ec), horizon: rgb(0xcdeefb),
    far: rgb(0x84bfe6), near: rgb(0x12406f), cloud: rgb(0xffffff), glow: rgb(0xfff6dc),
    light: [0.93, 0.9], stars: 0,
  },
  afternoon: {
    zenith: rgb(0x2467ad), middle: rgb(0x74b0d8), horizon: rgb(0xf7e2ae),
    far: rgb(0x9db6bd), near: rgb(0x1e3c52), cloud: rgb(0xfff1cf), glow: rgb(0xffe2a0),
    light: [0.9, 0.72], stars: 0,
  },
  dusk: {
    zenith: rgb(0x1a1f58), middle: rgb(0x4a4a9c), horizon: rgb(0xf49a78),
    far: rgb(0x6d5f9d), near: rgb(0x14143a), cloud: rgb(0xf0957f), glow: rgb(0xff9d6e),
    light: [0.1, 0.6], stars: 0.35,
  },
  night: {
    zenith: rgb(0x050a22), middle: rgb(0x11235a), horizon: rgb(0x2f5f9e),
    far: rgb(0x213f76), near: rgb(0x060b20), cloud: rgb(0x28427f), glow: rgb(0xbfd9ff),
    light: [0.08, 0.88], stars: 1,
  },
} satisfies Record<string, SkyHour>;

export type SkyHourId = keyof typeof SKY_HOURS;

const css = ([r, g, b]: Rgb) => `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;

function skyGradient(hour: SkyHour, rise: number): string {
  const at = (percent: number) => `${Math.round(percent * (1 - rise))}%`;
  return `linear-gradient(to bottom, ${css(hour.zenith)}, ${css(hour.middle)} ${at(48)}, ${css(hour.horizon)} ${at(80)}, ${css(hour.near)} 100%)`;
}

const VERTEX = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAGMENT = `
precision highp float;
uniform vec2 size;
uniform float time;
uniform vec3 zenith, middle, horizon, far, near, cloud, glow;
uniform vec2 light;
uniform float stars;
uniform float rise;
uniform float east;

float hash(vec2 p) {
  return fract(sin(p.x * 91.37 + p.y * 283.19) * 28411.73);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float sum = 0.0, gain = 0.5;
  for (int i = 0; i < 5; i++) { sum += gain * noise(p); p = p * 2.03 + 17.1; gain *= 0.5; }
  return sum;
}

void main() {
  vec2 uv = gl_FragCoord.xy / size;
  float aspect = size.x / size.y;
  vec2 q = vec2(uv.x * aspect, uv.y);

  float height = max(0.0, (uv.y - rise) / (1.0 - rise));
  float low = smoothstep(0.12, 0.58, height);
  vec3 col = mix(horizon, middle, low);
  col = mix(col, zenith, smoothstep(0.45, 1.0, height));

  float d = distance(q, vec2(light.x * aspect, light.y));
  col += glow * (0.42 * exp(-d * 3.2));
  // The moon is a disc; the sun is only its glow.
  col = mix(col, glow, smoothstep(0.034, 0.030, d) * smoothstep(0.5, 1.0, stars));

  vec2 cell = floor(gl_FragCoord.xy / 3.0);
  float star = step(0.9975, hash(cell));
  float twinkle = 0.55 + 0.45 * sin(time * 1.3 + hash(cell + 7.0) * 40.0);
  col += star * twinkle * stars * smoothstep(0.35, 0.9, uv.y) * 0.8;

  vec2 drift = vec2(time * 0.012, 0.0);
  vec2 place = q + vec2(east, 0.0);
  float body = fbm(vec2(place.x * 1.15, q.y * 3.4) + drift + fbm(place * 2.2 - drift) * 0.6);
  float cover = smoothstep(0.52, 0.86, body) * smoothstep(0.2, 0.5, uv.y);
  col = mix(col, cloud, cover * 0.55);

  for (int i = 0; i < 4; i++) {
    float k = float(i) / 3.0;
    float base = 0.30 - 0.075 * float(i);
    float ridge = base
      + 0.13 * (fbm(vec2(place.x * (1.1 + k * 0.7) + float(i) * 13.7, float(i) * 3.1)) - 0.45)
      + 0.012 * noise(vec2(place.x * 18.0, float(i)));
    float edge = smoothstep(ridge + 0.0016, ridge - 0.0016, uv.y);
    vec3 land = mix(far, near, pow(k, 0.8));
    land = mix(land, horizon, (1.0 - k) * 0.35 * smoothstep(ridge - 0.14, ridge, uv.y));
    land = mix(land, far, 0.28 * smoothstep(ridge - 0.03, ridge - 0.16, uv.y));
    col = mix(col, land, edge);
  }

  col += (hash(gl_FragCoord.xy + fract(time)) - 0.5) * 0.022;
  gl_FragColor = vec4(col, 1.0);
}`;

const COLOR_KEYS = ['zenith', 'middle', 'horizon', 'far', 'near', 'cloud', 'glow'] as const;

/** Every animated number of an hour in one flat list, so a glide is one loop. */
function flatten(hour: SkyHour): number[] {
  return [...COLOR_KEYS.flatMap((key) => [...hour[key]]), ...hour.light, hour.stars];
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

/** Renderers that draw on the CPU: a virtual machine, a remote desktop, acceleration switched off. */
const CPU_RENDERER = /swiftshader|llvmpipe|softpipe|basic render/i;

function drawsOnCpu(gl: WebGLRenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return CPU_RENDERER.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}

type Painter = {
  onCpu: boolean;
  paint: (values: number[], seconds: number, east?: number) => void;
  /** Waits until what was painted is drawn. WebGL only queues it; reading a pixel back waits. */
  finish: () => void;
  dispose: () => void;
};

function createPainter(canvas: HTMLCanvasElement, rise: number): Painter | null {
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  const at = (name: string) => gl.getUniformLocation(program, name);
  const colors = COLOR_KEYS.map(at);
  const size = at('size');
  const time = at('time');
  const light = at('light');
  const stars = at('stars');
  const from = at('east');
  gl.uniform1f(at('rise'), rise);

  return {
    onCpu: drawsOnCpu(gl),
    paint(values, seconds, east = 0) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size, canvas.width, canvas.height);
      gl.uniform1f(time, seconds);
      colors.forEach((location, i) => gl.uniform3f(location, values[i * 3], values[i * 3 + 1], values[i * 3 + 2]));
      const rest = colors.length * 3;
      gl.uniform2f(light, values[rest], values[rest + 1]);
      gl.uniform1f(stars, values[rest + 2]);
      gl.uniform1f(from, east);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    finish() {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    },
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

const FRAME_MS = 1000 / 30;
/** A weak GPU can take longer than this for one frame, and scrolling and clicks wait for it. */
const SLOW_MS = FRAME_MS / 2;
/** Slow frames in a row, from the first one on, that stop the clouds. */
const SLOW_FRAMES = 3;
/** A larger panel is drawn smaller and stretched; clouds and haze hide it. */
const MAX_PIXELS = 1_200_000;
const MAX_PIXELS_ON_CPU = 300_000;
/** Share of the remaining way covered per frame when the hour changes. */
const GLIDE = 0.055;

/** Calls `start` once: the page has loaded, the browser is idle, and `box` is on screen or a screen away. */
function whenNeeded(box: Element, start: () => void): () => void {
  const near = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      near.disconnect();
      start();
    },
    { rootMargin: '100% 0px' },
  );
  let cancelIdle = () => {};
  const watch = () => {
    // Safari has no requestIdleCallback.
    if ('requestIdleCallback' in window) {
      const idle = window.requestIdleCallback(() => near.observe(box), { timeout: 2000 });
      cancelIdle = () => window.cancelIdleCallback(idle);
    } else {
      const timer = setTimeout(() => near.observe(box), 200);
      cancelIdle = () => clearTimeout(timer);
    }
  };
  if (document.readyState === 'complete') watch();
  else window.addEventListener('load', watch, { once: true });
  return () => {
    window.removeEventListener('load', watch);
    cancelIdle();
    near.disconnect();
  };
}

/** Puts a moving sky in `box`. `target` holds the numbers of the hour to glide to. */
function startSky(box: HTMLElement, rise: number, target: { readonly current: number[] }) {
  // Made here rather than rendered: a canvas whose context was given up on
  // unmount can't hand out a new one, and dev mounts every effect twice.
  const canvas = document.createElement('canvas');
  canvas.className = 'site-fade absolute inset-0 h-full w-full';
  const painter = createPainter(canvas, rise);
  if (!painter) return null;
  box.append(canvas);

  const maxPixels = painter.onCpu ? MAX_PIXELS_ON_CPU : MAX_PIXELS;
  let still = painter.onCpu || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const values = [...target.current];
  let frame = 0;
  let last = 0;
  let visible = false;
  let slowFrames = 0;
  let timing = !still;

  const paint = () => {
    const start = performance.now();
    painter.paint(values, last / 1000);
    if (!timing) return;
    painter.finish();
    slowFrames = performance.now() - start > SLOW_MS ? slowFrames + 1 : 0;
    timing = slowFrames > 0 && slowFrames < SLOW_FRAMES;
    if (slowFrames === SLOW_FRAMES) still = true;
  };
  const arrive = () => {
    if (!still || values.every((value, i) => value === target.current[i])) return;
    target.current.forEach((to, i) => {
      values[i] = to;
    });
    paint();
  };
  const resize = () => {
    const scale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, box.clientWidth * box.clientHeight)));
    canvas.width = Math.max(1, Math.round(box.clientWidth * scale));
    canvas.height = Math.max(1, Math.round(box.clientHeight * scale));
    paint();
  };
  const loop = (now: number) => {
    if (still) {
      arrive();
      return;
    }
    frame = requestAnimationFrame(loop);
    if (now - last < FRAME_MS) return;
    last = now;
    target.current.forEach((to, i) => {
      values[i] += (to - values[i]) * GLIDE;
    });
    paint();
  };

  const sizes = new ResizeObserver(resize);
  sizes.observe(box);
  const sight = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    cancelAnimationFrame(frame);
    if (visible) frame = requestAnimationFrame(loop);
  });
  sight.observe(box);

  return {
    arrive,
    stop() {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      sight.disconnect();
      painter.dispose();
      canvas.remove();
    },
  };
}

export function Sky({
  hour,
  rise = 0,
  className,
}: {
  hour: SkyHourId;
  /** How far up the panel the bright horizon sits, for one whose lower part is covered. */
  rise?: number;
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const target = useRef(flatten(SKY_HOURS[hour]));
  const sky = useRef<ReturnType<typeof startSky>>(null);

  useEffect(() => {
    target.current = flatten(SKY_HOURS[hour]);
    sky.current?.arrive();
  }, [hour]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const cancel = whenNeeded(box, () => {
      sky.current = startSky(box, rise, target);
    });
    return () => {
      cancel();
      sky.current?.stop();
      sky.current = null;
    };
  }, [rise]);

  return (
    <div
      ref={boxRef}
      aria-hidden
      className={cn('absolute inset-0 overflow-hidden', className)}
      style={{ background: skyGradient(SKY_HOURS[hour], rise) }}
    />
  );
}

let stillPainter: { canvas: HTMLCanvasElement; painter: Painter } | null | undefined;

/** One painter for every still, as a browser only keeps so many WebGL contexts. */
function sharedPainter() {
  if (stillPainter === undefined) {
    const canvas = document.createElement('canvas');
    const painter = createPainter(canvas, 0);
    stillPainter = painter && { canvas, painter };
  }
  return stillPainter;
}

/** `east` moves along the ridge, so no two stills show the same view. */
export function SkyStill({ hour, east = 0, className }: { hour: SkyHourId; east?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const view = ref.current;
    if (!view) return;
    const sizes = new ResizeObserver(() => {
      const shared = sharedPainter();
      const picture = view.getContext('2d');
      if (!shared || !picture || view.clientWidth === 0) return;
      shared.canvas.width = view.width = view.clientWidth;
      shared.canvas.height = view.height = view.clientHeight;
      shared.painter.paint(flatten(SKY_HOURS[hour]), 0, east);
      picture.drawImage(shared.canvas, 0, 0);
    });
    const cancel = whenNeeded(view, () => sizes.observe(view));
    return () => {
      cancel();
      sizes.disconnect();
    };
  }, [hour, east]);
  return <canvas ref={ref} aria-hidden className={cn('absolute inset-0 h-full w-full', className)} style={{ background: skyGradient(SKY_HOURS[hour], 0) }} />;
}
