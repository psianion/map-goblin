// The executor half of the tier compositor: a `DrawPlan` turned into Pixi draws and nothing
// else. Every fog *decision* is in `tierPlan.ts`; this file knows only how to render a rect, a
// polygon, a cell texture and one target into another.
//
// The vocabulary is deliberately tiny, because P0 measured what is trustworthy on 8.17:
// `normal` and `erase` into a RenderTexture, a round-joined stroke as a Minkowski inflate, and
// a sprite as a mask. `multiply` is not on the list — it is unreliable into a RenderTexture —
// so every intersection here arrives as an erase of a complement the plan built for it.
//
// Two disciplines carried from `livingFog.ts`, each of which cost a round once:
//   - RenderTextures are resized in place, never recreated. The cloud shader's bind group
//     holds the texture *source*, and a fresh RenderTexture is a source the bind does not
//     follow — the mask goes black with no error anywhere.
//   - A Pixi `Filter` composites with its own `blendMode`, not its target's, so a blur used
//     under anything but `normal` has to be told.
//
// The display objects one run draws with are kept for the next: each target holds one object per
// op, cleared and redrawn in place while the plan keeps its shape, and only rebuilt where an op
// of another kind takes its place. A fog mutation then costs draws, not new Graphics and their
// GPU buffers. The things that must survive anyway — the targets, the filters, the cell
// texture's GPU source — do.

import {
  BlurFilter,
  ColorMatrixFilter,
  BufferImageSource,
  Container,
  Graphics,
  RenderTexture,
  Sprite,
  Texture,
} from 'pixi.js';
import type { Bounds } from './FogRenderer';
import { TARGET_ORDER, blurPasses, insetRing, type CellTexture, type DrawOp, type DrawPlan, type TierTarget } from './tierPlan';

/** All this needs of the engine — `RenderEngine` satisfies it structurally. */
export interface TierRenderer {
  renderToTexture(container: Container, texture: RenderTexture, clear?: boolean, shows?: 'live' | 'all'): void;
}

export interface TierCompositor {
  /**
   * The tier texture the cloud shader samples: transparent where the seat holds nothing, white
   * over everything it has revealed (T8: one tier).
   */
  readonly mask: RenderTexture;
  /**
   * …and its blurred copy: one blur of `mask`'s red at `fade × scale`, which is what the
   * one-tier shader's `edgeShown` is written against.
   */
  readonly maskSoft: RenderTexture;
  /** The flat black backstop with the mask's holes erased out of it. */
  readonly scrim: RenderTexture;
  /**
   * Composite one plan. Answers the world rect every target now covers, or null when the plan
   * covers nothing at all — the caller must draw neither the cover nor the scrim on a null,
   * exactly as `drawFog` draws nothing when its bounds are null.
   */
  run(plan: DrawPlan, look: { scale: number; fade: number }): Bounds | null;
  destroy(): void;
}

/**
 * The two textures the cloud shader is bound to for its whole life (`livingFog`'s `maskRT`
 * and `maskSoftRT`).
 *
 * Handed in rather than created here, and that is the whole of the P1b seam: the shader's
 * bind group holds a texture *source*, so the composited mask has to land in the source the
 * shader already has rather than in a new one it would never look at. The compositor then
 * only ever resizes them in place, exactly as `setMaskBounds` does, and destroys neither —
 * their owner is `livingFog`, which the rooms path still paints through unchanged.
 */
export interface TierTextures {
  mask: RenderTexture;
  maskSoft: RenderTexture;
  /** P8 — the mask's coverage blurred for the inward feather (the plan's `edge` target). */
  maskEdge?: RenderTexture;
  /** Part 1 — the discovered walls, blurred for their cut (the plan's `wall` target). */
  maskWall?: RenderTexture;
  /** …and the sides of them no one has seen into (the plan's `shut` target). */
  maskShut?: RenderTexture;
}

/**
 * P8 — a mask texel as coverage: every channel twice the red, so hidden (0) reads 0 and both the
 * DM haze's memory grey and white read 1. The vision mask leaves hidden transparent and the rooms
 * path paints it opaque black, and red is the one channel both agree on.
 */
export function coverageFilter(): ColorMatrixFilter {
  const filter = new ColorMatrixFilter();
  const row = [2, 0, 0, 0, 0];
  filter.matrix = [...row, ...row, ...row, ...row] as ColorMatrixFilter['matrix'];
  return filter;
}

/** One op's drawing object, kept between runs. A feathered sprite is wrapped in a group with its `beyond` fill (T6). */
type Slot =
  | { kind: 'graphics' | 'cells' | 'sprite'; root: Container }
  | { kind: 'feather'; root: Container; sprite: Sprite; shown: Graphics };

export function createTierCompositor(engine: TierRenderer, shared?: TierTextures): TierCompositor {
  const targets = new Map<TierTarget, { rt: RenderTexture; scene: Container; owned: boolean }>(
    TARGET_ORDER.map((name) => {
      const borrowed =
        name === 'mask' && shared
          ? shared.mask
          : name === 'edge' && shared?.maskEdge
            ? shared.maskEdge
            : name === 'wall' && shared?.maskWall
              ? shared.maskWall
              : name === 'shut' && shared?.maskShut
                ? shared.maskShut
                : null;
      return [
        name,
        {
          // T14 — dynamic, so a sprite drawn from a target follows its resize (`livingFog`'s maskRT).
          rt: borrowed ?? RenderTexture.create({ width: 4, height: 4, dynamic: true }),
          scene: new Container(),
          owned: !borrowed,
        },
      ];
    }),
  );
  const rtOf = (name: TierTarget): RenderTexture => (targets.get(name) as { rt: RenderTexture }).rt;
  const sceneOf = (name: TierTarget): Container =>
    (targets.get(name) as { scene: Container }).scene;

  // The soft copy the one-tier shader reads (pass 2): the mask's red, half on a painted cell edge
  // through the cell texture's linear ramp, blurred by `look.fade` — the caller passes the band's
  // blur (`edgeBlurCells`), so the line stays at half and the band follows the look.
  const maskSoft = shared?.maskSoft ?? RenderTexture.create({ width: 4, height: 4 });
  const soften = new BlurFilter({ strength: 0, quality: 2 });
  const softSprite = new Sprite(rtOf('mask'));
  // T6 — the cover past the map's edge beside cleared edge cells, read as shown by the blur (the
  // plan's `beyond`), so the soft copy neither fades cleared ground toward the edge nor lifts
  // fogged ground there. In texels: this scene is unscaled.
  const softBeyond = new Graphics();
  const softGroup = new Container();
  softGroup.addChild(softSprite, softBeyond);
  softGroup.filters = [soften];
  const softScene = new Container();
  softScene.addChild(softGroup);

  // The memory tier's blur, when a plan asks for one. Kept whatever the plan says, because a
  // filter is a GPU resource and the plan's answer can change between runs.
  const memoryBlur = new BlurFilter({ strength: 0, quality: 2 });
  // …and the feather's (P8), on the same terms.
  const edgeBlur = new BlurFilter({ strength: 0, quality: 3 });
  const edgeCoverage = coverageFilter();
  // …and the discovered walls' and their shut sides' (Part 1): one filter for both, since the plan
  // blurs them alike, at the same strength under the same blend.
  const wallBlur = new BlurFilter({ strength: 0, quality: 1 });

  /** A blurred band's filter, or none: the walls' cut and the shut sides blur alike (Part 1). */
  const blurWall = (g: Graphics, blurCells: number, blend: DrawOp['blend'], scale: number): void => {
    if (blurCells > 0) {
      wallBlur.strength = blurCells * scale;
      wallBlur.quality = blurPasses(wallBlur.strength);
      wallBlur.blendMode = blend;
      if (g.filters?.[0] !== wallBlur) g.filters = [wallBlur];
    } else if (g.filters) {
      g.filters = null;
    }
  };

  /** Each cells op's bytes on the GPU, by the sprite that draws them: the record, and what the shut sides give back. */
  const cellTextures = new Map<Sprite, { source: BufferImageSource; tex: Texture }>();

  /** One source for the life of the sprite per shape. */
  const uploadCells = (sprite: Sprite, cells: CellTexture): Texture => {
    const kept = cellTextures.get(sprite);
    let cellSource = kept?.source ?? null;
    let cellTex = kept?.tex ?? null;
    if (!cellSource || cellSource.width !== cells.cols || cellSource.height !== cells.rows) {
      cellTex?.destroy(true);
      cellSource = new BufferImageSource({
        resource: new Uint8Array(cells.data),
        width: cells.cols,
        height: cells.rows,
        format: 'rgba8unorm',
        // The tier's whole smoothing budget: bilinear over the cell lattice is the ⅔-cell
        // kernel `memoryMask` supersampled for, and its half-level line is the same diagonal.
        scaleMode: 'linear',
        label: 'fog-region-cells',
      });
      cellTex = new Texture({ source: cellSource });
      cellTextures.set(sprite, { source: cellSource, tex: cellTex });
    } else {
      (cellSource.resource as Uint8Array).set(cells.data);
      cellSource.update();
    }
    return cellTex as Texture;
  };

  /** A slot's object gone, with the cell texture it drew from. */
  const drop = (slot: Slot): void => {
    const kept = cellTextures.get(slot.root as Sprite);
    if (kept) {
      cellTextures.delete(slot.root as Sprite);
      kept.tex.destroy(true);
    }
    slot.root.destroy({ children: true });
  };

  /** Each target's drawing objects, one per op of the last run, in op order. */
  const slots = new Map<TierTarget, Slot[]>(TARGET_ORDER.map((name) => [name, []]));

  const make = (kind: Slot['kind']): Slot => {
    switch (kind) {
      case 'graphics':
        return { kind, root: new Graphics() };
      case 'cells':
      case 'sprite':
        return { kind, root: new Sprite() };
      case 'feather': {
        // T6 — the source's coverage with the cover past the map's edge counted as shown, then
        // blurred: the feather eases a tier in from hidden ground, never from the frame.
        const sprite = new Sprite();
        sprite.filters = [edgeCoverage];
        const shown = new Graphics();
        const root = new Container();
        root.addChild(sprite, shown);
        root.filters = [edgeBlur];
        return { kind, root, sprite, shown };
      }
    }
  };

  const draw = (op: DrawOp, slot: Slot, cover: Bounds, scale: number, beyond: readonly Bounds[]): void => {
    switch (op.kind) {
      case 'rect': {
        const g = slot.root as Graphics;
        g.clear()
          .rect(op.rect.minX, op.rect.minY, op.rect.maxX - op.rect.minX, op.rect.maxY - op.rect.minY)
          .fill({ color: op.color, alpha: 1 });
        g.blendMode = op.blend;
        return;
      }
      case 'polys': {
        const g = (slot.root as Graphics).clear();
        for (const poly of op.polys) {
          if (poly.length < 3) continue;
          g.poly(poly.flat(), true);
          if (!op.outline) g.fill({ color: op.color, alpha: 1 });
          // Fill *and* a round-joined stroke of width 2r is the polygon ⊕ disc(r) — the
          // offset `reachOf` was paying Clipper for, at 0.003% area error (P0).
          if (op.grow > 0) {
            g.stroke({
              width: 2 * op.grow,
              color: op.color,
              alpha: 1,
              alignment: 0.5,
              join: 'round',
              cap: 'round',
            });
          }
        }
        g.blendMode = op.blend;
        return;
      }
      case 'lines': {
        const g = (slot.root as Graphics).clear();
        // Drawn half a texel in from their edges: a texel is filled when its centre is inside, so
        // nothing is ever filled past the shape, and the ground beyond keeps its cloud.
        const inset = 0.5 / scale;
        for (const line of op.lines) {
          if (line.points.length < 2) continue;
          // A sight-blocking prop: its whole shape.
          if (line.filled) {
            if (line.points.length >= 3) g.poly(insetRing(line.points, inset).flat(), true).fill({ color: op.color, alpha: 1 });
            continue;
          }
          if (line.half <= inset) continue;
          g.moveTo(line.points[0]![0], line.points[0]![1]);
          for (let i = 1; i < line.points.length; i++) g.lineTo(line.points[i]![0], line.points[i]![1]);
          if (line.closed) g.closePath();
          // Square at a wall's corners, bevelled where a turn is sharper than 60°, so no spike of
          // the cut reaches past the band.
          g.stroke({ width: 2 * (line.half - inset), color: op.color, alpha: 1, alignment: 0.5, join: 'miter', miterLimit: 2, cap: 'butt' });
        }
        g.blendMode = op.blend;
        blurWall(g, op.blurCells, op.blend, scale);
        return;
      }
      case 'ribbons': {
        const g = (slot.root as Graphics).clear();
        // Each run as the quads between its two lines, two triangles a quad: a fold on a tight
        // inside curve is then only quads drawn twice, never a polygon the fill cannot take.
        // Quads alike in opacity are filled together.
        const byAlpha = new Map<number, number[][]>();
        for (const run of op.ribbons) {
          const n = run.face.length;
          const quads = run.closed ? n : n - 1;
          for (let i = 0; i < quads; i++) {
            const j = (i + 1) % n;
            const w = (run.weight[i]! + run.weight[j]!) / 2;
            const alpha = Math.round((op.floor + (1 - op.floor) * w) * 255) / 255;
            if (alpha <= 0) continue;
            const [a, b, c, d] = [run.face[i]!, run.face[j]!, run.far[j]!, run.far[i]!];
            let list = byAlpha.get(alpha);
            if (!list) byAlpha.set(alpha, (list = []));
            list.push([a[0], a[1], b[0], b[1], c[0], c[1]], [a[0], a[1], c[0], c[1], d[0], d[1]]);
          }
        }
        for (const [alpha, triangles] of byAlpha) {
          for (const t of triangles) g.poly(t, true);
          g.fill({ color: op.color, alpha });
        }
        g.blendMode = op.blend;
        blurWall(g, op.blurCells, op.blend, scale);
        return;
      }
      case 'cells': {
        const sprite = slot.root as Sprite;
        sprite.texture = uploadCells(sprite, op.cells);
        sprite.position.set(op.cells.minX, op.cells.minY);
        // One texel per cell, so the sprite is `cols × rows` *world units* wide and the
        // scene's own transform does the upscale through the sampler.
        sprite.width = op.cells.cols;
        sprite.height = op.cells.rows;
        sprite.tint = op.color;
        sprite.blendMode = op.blend;
        if (op.blurCells > 0) {
          memoryBlur.strength = op.blurCells * scale;
          memoryBlur.blendMode = op.blend;
          if (sprite.filters?.[0] !== memoryBlur) sprite.filters = [memoryBlur];
        } else if (sprite.filters) {
          sprite.filters = null;
        }
        return;
      }
      default: {
        const sprite = slot.kind === 'feather' ? slot.sprite : (slot.root as Sprite);
        sprite.texture = rtOf(op.source);
        sprite.position.set(cover.minX, cover.minY);
        sprite.width = cover.maxX - cover.minX;
        sprite.height = cover.maxY - cover.minY;
        sprite.blendMode = op.blend;
        if (slot.kind === 'feather' && op.featherCells) {
          edgeBlur.strength = op.featherCells * scale;
          edgeBlur.quality = blurPasses(edgeBlur.strength);
          edgeBlur.blendMode = op.blend;
          sprite.blendMode = 'normal';
          const shown = slot.shown.clear();
          for (const r of beyond) shown.rect(r.minX, r.minY, r.maxX - r.minX, r.maxY - r.minY).fill({ color: 0xffffff, alpha: 1 });
          shown.visible = beyond.length > 0;
        }
      }
    }
  };

  /** The kind of object an op draws with: an op of another kind needs another object. */
  const kindOf = (op: DrawOp): Slot['kind'] =>
    op.kind === 'rect' || op.kind === 'polys' || op.kind === 'lines' || op.kind === 'ribbons' ? 'graphics' : op.kind === 'cells' ? 'cells' : op.featherCells ? 'feather' : 'sprite';

  return {
    mask: rtOf('mask'),
    maskSoft,
    scrim: rtOf('scrim'),
    run(plan, look) {
      const cover = plan.cover;
      if (!cover || cover.maxX <= cover.minX || cover.maxY <= cover.minY) {
        // Taken off the scenes, not destroyed: the next plan that covers something draws with them.
        for (const name of TARGET_ORDER) sceneOf(name).removeChildren();
        // Nothing composited and nothing stale left behind: an empty mask reads as hidden
        // everywhere, which is this seat's fog.
        for (const name of TARGET_ORDER) engine.renderToTexture(sceneOf(name), rtOf(name), true, 'live');
        softBeyond.clear();
        engine.renderToTexture(softScene, maskSoft, true, 'live');
        return null;
      }

      const [w, h] = [cover.maxX - cover.minX, cover.maxY - cover.minY];
      const [tw, th] = [Math.max(1, Math.ceil(w * look.scale)), Math.max(1, Math.ceil(h * look.scale))];
      for (const name of TARGET_ORDER) {
        const rt = rtOf(name);
        // In place, never recreated — the shader's bind group holds the source.
        if (rt.width !== tw || rt.height !== th) rt.resize(tw, th);
      }
      if (maskSoft.width !== tw || maskSoft.height !== th) maskSoft.resize(tw, th);

      const [sx, sy] = [tw / w, th / h];
      for (const name of TARGET_ORDER) {
        const scene = sceneOf(name);
        scene.scale.set(sx, sy);
        scene.position.set(-cover.minX * sx, -cover.minY * sy);
      }
      const beyond = plan.beyond ?? [];
      const used = new Map<TierTarget, number>(TARGET_ORDER.map((name) => [name, 0]));
      for (const op of plan.ops) {
        const list = slots.get(op.target) as Slot[];
        const at = used.get(op.target) as number;
        used.set(op.target, at + 1);
        if (list[at]?.kind !== kindOf(op)) {
          if (list[at]) drop(list[at]);
          list[at] = make(kindOf(op));
        }
        draw(op, list[at] as Slot, cover, look.scale, beyond);
      }
      for (const name of TARGET_ORDER) {
        const list = slots.get(name) as Slot[];
        for (const gone of list.splice(used.get(name) as number)) drop(gone);
        const scene = sceneOf(name);
        if (scene.children.length !== list.length || list.some((s, i) => scene.children[i] !== s.root)) {
          scene.removeChildren();
          if (list.length > 0) scene.addChild(...list.map((s) => s.root));
        }
      }

      // In target order, so a sprite never samples a target that has not been rendered yet.
      // Every target is rendered whether or not the plan gave it work: a target left holding
      // the previous rebuild is a stale reveal.
      for (const name of TARGET_ORDER) engine.renderToTexture(sceneOf(name), rtOf(name), true, 'live');

      softBeyond.clear();
      for (const r of beyond) {
        softBeyond.rect((r.minX - cover.minX) * sx, (r.minY - cover.minY) * sy, (r.maxX - r.minX) * sx, (r.maxY - r.minY) * sy);
        softBeyond.fill({ color: 0xffffff, alpha: 1 });
      }
      soften.strength = look.fade * look.scale;
      soften.quality = blurPasses(soften.strength);
      engine.renderToTexture(softScene, maskSoft, true, 'live');
      return cover;
    },
    destroy() {
      // Kept objects first: one a coverless run took off its scene is no scene's child.
      for (const list of slots.values()) for (const slot of list.splice(0)) drop(slot);
      for (const name of TARGET_ORDER) {
        const target = targets.get(name) as { rt: RenderTexture; scene: Container; owned: boolean };
        target.scene.destroy({ children: true });
        // A borrowed target belongs to `livingFog`, which destroys it with the shader.
        if (target.owned) target.rt.destroy(true);
      }
      softScene.destroy({ children: true });
      soften.destroy();
      memoryBlur.destroy();
      edgeBlur.destroy();
      edgeCoverage.destroy();
      wallBlur.destroy();
      if (!shared) maskSoft.destroy(true);
    },
  };
}
