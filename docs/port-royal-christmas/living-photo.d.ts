// Types for living-photo.js — https://github.com/Yang1703cyn/living-photo

export interface IgniteOptions {
  /** Seconds before the first light (ignite(): default 0; the intro uses `ignite.delay` from the options). */
  delay?: number;
  /** Seconds from the first block to the last one fully on. Default 4.2. */
  duration?: number;
  /** Overshoot of a bulb as it comes on, 0..1. Default 0.55. */
  flash?: number;
}

export interface CameraOptions {
  /** Opening move: 'crane' (descend and settle), 'dolly' (slow push), 'none'. Default 'crane'. */
  intro?: 'crane' | 'dolly' | 'none';
  /** Idle drift, 0 = still. Default 1. */
  sway?: number;
  /** Parallax from mouse / touch, 0 = off. Default 1. */
  pointer?: number;
  /** Parallax from device tilt. On iOS the first tap asks for permission. Default true. */
  gyro?: boolean;
  /** Overall parallax strength. Lower (0.5–0.7) for big near objects. Default 1. */
  strength?: number;
  /** Click / tap / Enter: rack focus and push in; again (or Escape): pull out. Default true. */
  tapToFocus?: boolean;
}

export interface GradeOptions {
  exposure?: number;   // default 1
  vignette?: number;   // default 0.35
  grain?: number;      // default 0.035
  glow?: number;       // default 0.55
}

export interface LivingPhotoOptions {
  /** Folder with scene.json and the images (what build.py wrote). Default './'. */
  src?: string;
  /** true: intro on load · 'visible': when a third of it (or of the screen, for a scene taller than the screen) is in view · false: lit and still. Default true. */
  autoplay?: boolean | 'visible';
  ignite?: IgniteOptions;
  camera?: CameraOptions;
  /** The subject (push-in target) in photo coordinates 0..1, or 'auto' (from scene.json). */
  focus?: 'auto' | { u: number; v: number };
  /** Depth of field amount, 0 = none. Default 1. */
  bokeh?: number;
  weather?: 'none' | 'snow' | 'rain';
  stars?: boolean;
  grade?: GradeOptions;
  /** 'auto' adapts resolution and render scale; 'high' forces the largest tier; 'low' the smallest. */
  quality?: 'auto' | 'high' | 'low';
  /** false: always use the <img> fallback (to test it, or to save battery). Default true. */
  webgl?: boolean;
  /** Accessible description (aria-label, and the fallback <img> alt). */
  alt?: string;
}

export interface LivingPhotoEventMap {
  ready: Event;
  lit: Event;
  push: CustomEvent<{ u: number; v: number }>;
  pull: Event;
  fallback: CustomEvent<{ reason: string }>;
}

export declare class LivingPhoto extends EventTarget {
  /** Build a scene inside `el`; resolves when the first frame is drawn (or the fallback is up). */
  static create(el: HTMLElement, options?: LivingPhotoOptions): Promise<LivingPhoto>;
  /** Mount every [data-living-photo] element under `root` that has no instance yet. */
  static mountAll(root?: ParentNode): LivingPhoto[];
  constructor(el: HTMLElement, options?: LivingPhotoOptions);

  readonly el: HTMLElement;
  /** The options in effect: your options merged over the defaults and the scene's data attributes. */
  readonly o: Readonly<LivingPhotoOptions>;
  /** Resolves with the instance once it is running (or has fallen back). */
  readonly ready: Promise<LivingPhoto>;
  /** The WebGL2 context; null when the <img> fallback is in use. */
  readonly gl: WebGL2RenderingContext | null | undefined;
  /** Why the fallback is in use, else null. */
  readonly failed: string | null;
  /** True when the user prefers reduced motion. */
  readonly reduced: boolean;
  /** True while pushed in. */
  readonly pushed: boolean;
  /** The subject, as used by pushIn() without arguments. */
  readonly focus: { u: number; v: number; depth: number } | undefined;
  /** The player's clock in seconds (frozen by seek / pause). */
  readonly now: number;
  /** Median time between frames in ms (capped by the display's refresh rate). */
  readonly frameMs: number;

  /** Lights on, block by block. Resolves on `lit`; at once if already lit. A call while an ignition is
   *  running joins it (its options are ignored). On an autoplay 'visible' scene not yet seen, it starts
   *  now and the intro is dropped. A scene off screen does not render: `lit` fires once it is seen. */
  ignite(options?: IgniteOptions): Promise<void>;
  /** All lights fade out over `seconds` (default 1.6). An ignition it interrupts ends without `lit`,
   *  and the promise of the ignite() that started it resolves. */
  extinguish(seconds?: number): Promise<void>;
  /** Push the camera in on (u, v) and rack focus there. A no-op (resolves at once) in the <img> fallback. */
  pushIn(u?: number, v?: number, options?: { duration?: number; amount?: number }): Promise<void>;
  pullOut(options?: { duration?: number }): Promise<void>;
  focusAt(u: number, v: number, seconds?: number): Promise<void>;
  /** Snow or rain fading in over `seconds` (default 1.5); 'none' (the default) fades it out. */
  setWeather(kind?: 'none' | 'snow' | 'rain', seconds?: number): Promise<void>;
  seek(seconds: number): void;
  play(): void;
  pause(): void;
  /** Real CPU + GPU cost of one frame in ms. */
  benchmark(frames?: number): number;
  /** Removes only what it added, frees the GPU and settles every pending promise. Auto-mounted scenes
   *  call this themselves when their element leaves the page. */
  destroy(): void;

  addEventListener<K extends keyof LivingPhotoEventMap>(type: K, listener: (ev: LivingPhotoEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  removeEventListener<K extends keyof LivingPhotoEventMap>(type: K, listener: (ev: LivingPhotoEventMap[K]) => void, options?: boolean | EventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void;
}

declare global {
  interface HTMLElement { livingPhoto?: LivingPhoto }
}

export default LivingPhoto;
