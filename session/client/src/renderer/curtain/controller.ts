// The scene-change clouds on a player's screen: they close when the DM switches scenes, stay
// shut until the next scene is fully in and drawn, then part on it. The one promise they make:
// a new scene's map is never drawn under them before they are fully shut. `swapSceneMap` asks
// `curtainGate` before it hands the new map to the store, so nothing of it — the engine's
// drawing, the fog cut for it, its tokens' map — exists on this seat until then.
//
// Costs nothing while idle: no animation frame is asked for and nothing is drawn, and the
// canvas is hidden at one pixel. While the clouds move, they draw on their own small canvas
// (`gl.ts`) and never touch the engine's frame or the fog's.
import { create } from 'zustand';
import type { Role } from '@dnd/core/src/shared/protocol';
import { prefersReducedMotion } from '../../session/motion';
import { useSessionStore } from '../../session/store';
import { createCurtainGL, type CurtainGL } from './gl';
import { curtainLook, packLook, type PackedLook } from './look';
import { IDLE, close, coverAt, nextChangeAt, ready, smootherstep, startShut, step, type Curtain, type Phase } from './machine';

/** How long the clouds blend from one scene's look to the next, under full cover. */
export const LOOK_BLEND_MS = 500;

/**
 * How long a map the engine holds may go unframed before the clouds part on it anyway. A player
 * who has revealed nothing of a scene has nothing to frame, and the clouds must not stay shut
 * on them for good.
 */
export const FRAME_GRACE_MS = 2500;

/**
 * Who sees the clouds: a player's seat, and the replay. Never the DM's own seat, and never the
 * hidden page that draws the players' picture (`manualFrames`): that picture is the map.
 */
export function curtainSeat({ manualFrames, role, replaying }: { manualFrames: boolean; role: Role | undefined; replaying: boolean }): boolean {
  if (manualFrames) return false;
  return replaying || role === 'player';
}

/** What the table's loading screen reads: whether the clouds are up for a first join. */
export const useCurtain = create<{ phase: Phase; joining: boolean }>()(() => ({ phase: 'idle', joining: false }));

/** Waits until a scene's map, art and fog are in and drawn; `sceneReady.ts` is the table's. */
export type Settle = (sceneId: string) => Promise<void>;

interface Attached {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  plain: HTMLElement;
  gl: CurtainGL | null;
  settle: Settle;
  /** The clock's zero, for the drift. */
  t0: number;
  unsubscribe: () => void;
}

let on: Attached | null = null;
let c: Curtain = IDLE;
let raf = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Swaps waiting for the clouds to shut. */
let waiters: (() => void)[] = [];
/** The scene and the document of it the engine holds, whether its opening view is framed, and since when. */
let held: { sceneId: string; doc: unknown; framed: boolean; at: number } | null = null;
let graceTimer: ReturnType<typeof setTimeout> | undefined;
/** Bumped by every settle started and every detach, so a settle that lands late is ignored. */
let settleGen = 0;
let settling: string | null = null;

/** The two looks the clouds draw in and when the blend from one to the other began. */
let looks: { from: PackedLook; to: PackedLook; key: string; at: number } | null = null;

/** Tests only: how many animation frames the clouds have asked for since attach. */
export const curtainProbe = { frames: 0 };

const plainNow = (): boolean => !on?.gl || prefersReducedMotion();

const publish = (): void => {
  const { phase, joining } = useCurtain.getState();
  const nextJoining = joining && c.phase === 'shut';
  if (phase !== c.phase || joining !== nextJoining) useCurtain.setState({ phase: c.phase, joining: nextJoining });
};

const lookMix = (now: number): number => (looks ? smootherstep((now - looks.at) / LOOK_BLEND_MS) : 1);

/** Take up the look of the scene on screen; blend to it from the one drawn now. */
function updateLook(now: number, blend: boolean): void {
  const look = curtainLook();
  const key = JSON.stringify(look);
  if (looks && looks.key === key) return;
  const packed = packLook(look);
  looks = blend && looks ? { from: looks.to, to: packed, key, at: now } : { from: packed, to: packed, key, at: -Infinity };
  on?.gl?.setLooks(looks.from, looks.to);
}

function resolveWaiters(): void {
  const done = waiters;
  waiters = [];
  for (const resolve of done) resolve();
}

function draw(now: number): void {
  if (!on) return;
  const { root, canvas, plain, gl } = on;
  if (c.phase === 'idle') {
    root.style.display = 'none';
    gl?.release();
    return;
  }
  root.style.display = '';
  const cover = coverAt(c, now);
  const mix = lookMix(now);
  if (gl && !c.plain) {
    canvas.style.display = '';
    plain.style.display = 'none';
    gl.draw({ cover, time: (now - on.t0) / 1000, mix });
    return;
  }
  canvas.style.display = 'none';
  plain.style.display = '';
  const from = looks?.from.base ?? [0, 0, 0];
  const to = looks?.to.base ?? from;
  const rgb = from.map((v, i) => Math.round((v + (to[i]! - v) * mix) * 255));
  plain.style.backgroundColor = `rgb(${rgb.join(', ')})`;
  plain.style.opacity = String(cover);
}

/** One step of the clock and one drawing; asks for the next only while something still moves. */
function frame(): void {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(timer);
  timer = undefined;
  if (!on) return;
  const now = performance.now();
  c = step(c, now);
  publish();
  if (c.phase === 'shut') {
    resolveWaiters();
    check();
  }
  draw(now);
  if (c.phase === 'idle') return;
  // A flat fade that is shut and done blending has nothing left to move until `ready`.
  const still = c.plain && c.phase === 'shut' && lookMix(now) >= 1;
  if (!still) {
    raf = requestAnimationFrame(frame);
    curtainProbe.frames++;
  }
  // A hidden tab gets no animation frames; the clouds still shut and part on time, so a swap
  // waiting on them is not held up by a tab nobody is looking at.
  const next = nextChangeAt(c);
  if (next !== null) timer = setTimeout(frame, Math.max(0, next - now) + 1);
}

const kick = (): void => {
  if (on && !raf && c.phase !== 'idle') frame();
};

/**
 * Shut on the scene the engine holds, framed on the document in hand: wait for its art and fog,
 * then part. Runs again on every store write, framing and phase change; starts one settle per
 * scene at a time.
 */
function check(): void {
  if (!on || c.phase !== 'shut' || c.target === null) return;
  const target = c.target;
  const { loadedScene, mapData } = useSessionStore.getState();
  if (loadedScene?.sceneId !== target || held?.sceneId !== target || held.doc !== mapData) return;
  if (!held.framed) {
    const left = held.at + FRAME_GRACE_MS - performance.now();
    if (left > 0) {
      clearTimeout(graceTimer);
      graceTimer = setTimeout(check, left + 1);
      return;
    }
  }
  if (settling === target) return;
  settling = target;
  const gen = ++settleGen;
  const done = (): void => {
    if (gen !== settleGen) return;
    settling = null;
    if (!on || c.phase !== 'shut' || c.target !== target || useSessionStore.getState().loadedScene?.sceneId !== target) return;
    const now = performance.now();
    c = ready(c, target, now, (looks?.at ?? -Infinity) + LOOK_BLEND_MS);
    publish();
    kick();
  };
  on.settle(target).then(done, done);
}

/** The session store moved: a scene switch closes the clouds, a new map in hand brings its look. */
function onSession(): void {
  if (!on) return;
  const now = performance.now();
  const { session, loadedScene } = useSessionStore.getState();
  const active = session?.activeSceneId ?? null;
  if (active !== null) {
    if (c.phase === 'idle' && active !== loadedScene?.sceneId) {
      updateLook(now, false);
      c = close(c, active, now, plainNow());
    } else if (c.phase !== 'idle' && active !== c.target) {
      c = close(c, active, now, c.plain);
    }
  }
  if (c.phase !== 'idle') updateLook(now, true);
  if (settling !== null && settling !== c.target) {
    settling = null;
    settleGen++;
  }
  publish();
  check();
  kick();
}

/**
 * Asked by `swapSceneMap` before it hands a new map to the store. Null: go ahead, there is
 * nothing to wait for — no clouds on this seat, or the map is a new cut of the scene already on
 * screen. Otherwise a promise that settles once the clouds are fully shut: true to go ahead, false
 * when the table has moved on from that scene meanwhile and the map must not be drawn at all.
 */
export function curtainGate(sceneId: string): Promise<boolean> | null {
  if (!on) return null;
  if (useSessionStore.getState().loadedScene?.sceneId === sceneId) return null;
  const now = performance.now();
  if (c.phase === 'idle' || c.phase === 'opening') {
    updateLook(now, c.phase === 'opening');
    c = close(c, sceneId, now, c.phase === 'idle' ? plainNow() : c.plain);
    publish();
    kick();
  }
  const current = (): boolean => !on || useSessionStore.getState().session?.activeSceneId === sceneId;
  if (c.phase === 'shut') return Promise.resolve(current());
  return new Promise((resolve) => waiters.push(() => resolve(current())));
}

/**
 * GameRenderer: the engine holds `sceneId`'s map, this document of it, and has (or has not yet)
 * framed its opening view. Null when the engine goes, so a new one is never taken for drawn on
 * its predecessor's word.
 */
export function curtainEngineHolds(sceneId: string | null, doc: unknown = null, framed = true): void {
  const was = held;
  const at = was && was.sceneId === sceneId && was.doc === doc ? was.at : performance.now();
  held = sceneId === null ? null : { sceneId, doc, framed, at };
  check();
}

/**
 * Put the clouds up on this seat, shut, over whatever is (not yet) under them — a first join
 * starts here — and run them until the returned detach. `root` holds `canvas` (the clouds) and
 * `plain` (the flat fade); the controller shows and hides all three.
 */
export function attachCurtain(root: HTMLElement, canvas: HTMLCanvasElement, plain: HTMLElement, settle: Settle): () => void {
  const now = performance.now();
  on = { root, canvas, plain, gl: createCurtainGL(canvas), settle, t0: now, unsubscribe: () => {} };
  looks = null;
  updateLook(now, false);
  c = startShut(useSessionStore.getState().session?.activeSceneId ?? null, now, plainNow());
  useCurtain.setState({ phase: c.phase, joining: true });
  on.unsubscribe = useSessionStore.subscribe(onSession);
  curtainProbe.frames = 0;
  frame();
  return () => {
    const was = on;
    if (!was) return;
    on = null;
    was.unsubscribe();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(graceTimer);
    graceTimer = undefined;
    settleGen++;
    settling = null;
    c = IDLE;
    looks = null;
    resolveWaiters();
    was.root.style.display = 'none';
    was.gl?.destroy();
    useCurtain.setState({ phase: 'idle', joining: false });
  };
}

/** Tests only: the clouds as the clock has them now. */
export const curtainState = (): Curtain => c;
