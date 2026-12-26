// src/engine/subscribeToAssets.ts
//
// Zustand → PixiJS sync for asset children (AssetChild sprites inside DungeonLayer.children).
// Called once from CanvasHost alongside subscribeToStore(); returns a cleanup fn.

import { Assets, Sprite, Texture } from 'pixi.js';
import { useStore } from '../store/store';
import { getLayerEntry, getOverheadContainer } from './sceneGraph';
import type { AssetChild, DungeonLayer, Layer, LightChild, ShapeChild } from '../store/types';
import { lightPropOf } from '../assets/packCatalog';
import { lightsByHost, shownAssetId, type LightStates } from '../shared/propLights';
import { resolveTexture } from '../assets/textureLoader';
import { syncPropShadows } from './shadowPass';
import { isLayerShown } from '../store/selectors';
import { propField } from '../shared/propFields';
import { belowWaterTint, type WaterBody } from '../shared/waterMask';
import { clearWaterPropTint, clearWatersOf } from '../shared/clearWater';
import type { Obb } from './tools/propPlacement';
import { gridDivision, gridImages, syncImageGrid } from './imageGridRenderer';
import { deskSubdividesGrid, getEditorDesk } from './editorDesk';
import { getAssetPackManager } from './assetPackInstance';

/** Overhead props while the DM looks under them (`ui.seeUnderOverhead`). */
export const SEE_UNDER_ALPHA = 0.35;

/** Room for a layer's own z-order inside the overhead container, which holds every layer's. */
const LAYER_Z = 1e5;

/**
 * What a sprite carries besides its child's own fields. An overhead sprite lives in the
 * scene graph's overhead container, outside its layer's container, so the layer's
 * visibility and opacity (and the editor's look-under) are folded in here.
 */
interface SpriteLook {
  alpha: number;
  shown: boolean;
}
const looks = new WeakMap<Sprite, SpriteLook>();

/**
 * Transient fades by child id: the band x-ray, an erase stroke, a token under a canopy at
 * the table. Never a field on the child (a cancelled gesture has no command to rewind it).
 */
const fades = new Map<string, number>();

/** Sprite alpha: the child's opacity (with its look) times any fade on it. */
function applyAlpha(sprite: Sprite, childId: string): void {
  sprite.alpha = (looks.get(sprite)?.alpha ?? 1) * (fades.get(childId) ?? 1);
}

/** The water a prop may stand in: an older map's water masks, and the clear water pieces of its own layer, with the layer their ground is read from. */
interface Waters {
  bodies: readonly WaterBody[];
  clear: readonly ShapeChild[];
  layer: DungeonLayer | null;
}

/**
 * The water a prop on `layers[index]` stands in, topmost first: its own layer's, then each
 * visible layer under it on the same level; and its own layer's clear water pieces.
 */
function watersUnder(layers: readonly Layer[], index: number): Waters {
  const own = layers[index];
  const out: WaterBody[] = [];
  for (let i = index; i >= 0; i--) {
    const l = layers[i];
    if (l.type !== 'dungeon' || l.levelId !== own.levelId || (i !== index && !l.visible)) continue;
    if (l.water) out.push(l.water);
  }
  return own.type === 'dungeon' ? { bodies: out, clear: clearWatersOf(own.children), layer: own } : { bodies: out, clear: [], layer: null };
}

/**
 * Apply all transform/style properties from an AssetChild onto an existing Sprite.
 * Uses width/height for non-uniform scaling.
 * Note: sprite.width/height setters compute scale relative to the current texture, so
 * this must be called again after a texture swap (async load).
 */
function syncSprite(sprite: Sprite, obj: AssetChild, waters: Waters): void {
  sprite.visible = obj.visible && (looks.get(sprite)?.shown ?? true);
  applyAlpha(sprite, obj.id);
  sprite.position.set(obj.position.x, obj.position.y);
  sprite.rotation = obj.rotation;
  // `scale` multiplies width/height everywhere else (bounds, hit-testing) but
  // was dropped here, so scaling a child grew its gizmo box while the art
  // stayed put. Gizmo resizes write width/height; scale is the legacy multiplier.
  sprite.width = obj.width * obj.scale;
  sprite.height = obj.height * obj.scale;
  // The width/height setters keep the scale's current sign, so a sprite flipped on
  // an earlier sync comes out of them still flipped. The flip is set from the child
  // outright; toggling it here unflipped every mirrored piece on alternate syncs,
  // and every layer update syncs every sprite.
  sprite.scale.x = Math.abs(sprite.scale.x) * (obj.flipX ? -1 : 1);
  sprite.scale.y = Math.abs(sprite.scale.y) * (obj.flipY ? -1 : 1);
  // Below water, the prop takes the colour of the water at its centre, at the depth there (clear
  // water on its layer first, as that water tints the floor under it); dry, its own tint.
  const { x, y } = obj.position;
  const clear = () => (waters.layer && waters.clear.length > 0 ? clearWaterPropTint(obj.tint, waters.layer, waters.clear, x, y) : null);
  const tint = propField(obj, 'belowWater') ? (clear() ?? belowWaterTint(obj.tint, waters.bodies, x, y)) : obj.tint;
  sprite.tint = parseInt(tint.replace('#', ''), 16);
}

/**
 * Ensure a custom-image URL is registered in the PixiJS Assets cache before
 * loading. data: URLs need an Assets.add() first if not already known.
 */
function ensureRegistered(assetId: string): void {
  try {
    const existing = Assets.get<Texture>(assetId);
    if (existing) return;
  } catch {
    // not cached — fall through to register
  }
  if (assetId.startsWith('data:')) {
    try {
      Assets.add({ alias: assetId, src: assetId });
    } catch {
      // Already registered — ignore duplicate-add errors
    }
  }
}

/**
 * The assetId a sprite's texture was resolved from. A swap rewrites `assetId`
 * on the same child, and a sprite that only resolved its texture at creation
 * kept the old art until a reload rebuilt it.
 */
const texturedAs = new WeakMap<Sprite, string>();

/**
 * Have every placed sprite resolve its texture again on the next sync: after a pack is
 * installed or uninstalled, so a prop whose pack went shows the missing-texture
 * placeholder rather than art that is no longer there, and one whose pack came in shows it.
 */
export function refreshAssetTextures(): void {
  for (const spriteMap of spriteMaps.values()) {
    for (const sprite of spriteMap.values()) texturedAs.delete(sprite);
  }
}

/** Lights by the prop they are attached to, rebuilt only when `layers` is a new array. */
let hostsRef: readonly Layer[] | null = null;
let hostsIndex = new Map<string, LightChild[]>();
/** How many times the index was built: the work-count guard reads it. */
export const shownAssetStats = { hostBuilds: 0 };
function hostsOf(layers: readonly Layer[]): Map<string, LightChild[]> {
  if (layers !== hostsRef) {
    hostsRef = layers;
    hostsIndex = lightsByHost(layers);
    shownAssetStats.hostBuilds++;
  }
  return hostsIndex;
}

/**
 * A prop's pictures by state, or null for one whose picture never follows a light, per
 * `assetId`, held until the catalogue changes. A plain prop pays one map read per sync.
 */
const statesByAsset = new Map<string, LightStates | null>();
let statesVersion = -1;
function statesOf(assetId: string): LightStates | null {
  const version = getAssetPackManager().catalogVersion;
  if (version !== statesVersion) {
    statesVersion = version;
    statesByAsset.clear();
  }
  let states = statesByAsset.get(assetId);
  if (states === undefined) {
    states = lightPropOf(assetId)?.states ?? null;
    statesByAsset.set(assetId, states);
  }
  return states;
}

/**
 * The picture a prop shows: a light prop's follows its attached lights (`shownAssetId`); every
 * other prop, its own `assetId`, untouched. Never written back to the prop.
 */
export function shownAssetOf(obj: AssetChild, layers: readonly Layer[]): string {
  const states = statesOf(obj.assetId);
  if (!states) return obj.assetId;
  return shownAssetId(obj, states, hostsOf(layers).get(obj.id) ?? []);
}

/** Resolve and assign the child's texture (`shown`, the picture it shows); async-loads uncached custom images. */
function applyTexture(
  sprite: Sprite,
  obj: AssetChild,
  spriteMap: Map<string, Sprite>,
  waters: Waters,
  shown: string = obj.assetId,
): void {
  texturedAs.set(sprite, shown);
  const isCustomImage = obj.assetId.startsWith('data:') || obj.assetId.startsWith('blob:');
  if (!isCustomImage) {
    // Pack, legacy, or bundled texture — sync resolution via unified resolver
    const resolved = resolveTexture(shown);
    sprite.texture = resolved.width > 0 ? resolved : Texture.WHITE;
    return;
  }
  // Custom user-uploaded images bypass the pack system — use PIXI.Assets async path
  let cached: Texture | undefined;
  try {
    cached = Assets.get<Texture>(obj.assetId);
  } catch {
    cached = undefined;
  }
  sprite.texture = cached ?? Texture.WHITE;
  if (cached) return;
  ensureRegistered(obj.assetId);
  Assets.load<Texture>(obj.assetId)
    .then((tex) => {
      // Only if this sprite is still live and still showing this asset — a
      // second swap while the load was in flight must not be overwritten.
      if (spriteMap.get(obj.id) === sprite && texturedAs.get(sprite) === obj.assetId) {
        sprite.texture = tex;
        syncSprite(sprite, obj, waters);
      }
    })
    .catch((err: unknown) => {
      // Leave WHITE texture as fallback; surface which asset failed
      console.error(`[assets] texture load failed for "${obj.assetId}":`, err);
    });
}

// Map from layerId → (childId → Sprite). Module-level so an overlay can reach a
// live sprite without the store carrying render state for it — see
// setAssetChildrenAlpha.
const spriteMaps = new Map<string, Map<string, Sprite>>();

/** Overhead children by id, with the child they were last synced from. */
const overhead = new Map<string, { sprite: Sprite; obj: AssetChild }>();

function writeFade(childId: string, alpha: number): void {
  if (alpha === 1) fades.delete(childId);
  else fades.set(childId, alpha);
}

/**
 * Fade or restore placed children, by hand, for the duration of a gesture.
 *
 * Alpha is deliberately NOT a field on the child: the band x-ray fades the rock
 * a drag would replace, and a cancelled drag has no command to rewind, so a
 * persisted alpha would leave translucent stones on the map for good. The fade
 * multiplies the child's own `opacity` and survives store updates mid-gesture;
 * pass 1 to put it back.
 */
export function setAssetChildrenAlpha(
  layerId: string,
  childIds: readonly string[],
  alpha: number,
): void {
  const spriteMap = spriteMaps.get(layerId);
  for (const id of childIds) {
    writeFade(id, alpha);
    const sprite = spriteMap?.get(id);
    if (sprite) applyAlpha(sprite, id);
  }
}

/** Fade one overhead prop (the table, for a token under it); 1 puts it back. Alpha only. */
export function setOverheadFade(childId: string, alpha: number): void {
  writeFade(childId, alpha);
  const entry = overhead.get(childId);
  if (entry) applyAlpha(entry.sprite, childId);
}

/** Every overhead prop on the map: its sprite and the oriented box it covers. */
export function overheadEntries(): { childId: string; sprite: Sprite; obb: Obb }[] {
  return [...overhead.values()].map(({ sprite, obj }) => ({
    childId: obj.id,
    sprite,
    obb: {
      cx: obj.position.x,
      cy: obj.position.y,
      hw: (obj.width * obj.scale) / 2,
      hh: (obj.height * obj.scale) / 2,
      rot: obj.rotation,
    },
  }));
}

/** The only placed children to draw, or null for all of them. View state: the map is not touched. */
let onlyDrawn: ReadonlySet<string> | null = null;
/** Runs the live subscription's sync again; null when nothing is subscribed. */
let resync: (() => void) | null = null;

const drawnAssets = (children: DungeonLayer['children']): AssetChild[] =>
  children.filter((c): c is AssetChild => c.childType === 'asset' && (onlyDrawn === null || onlyDrawn.has(c.id)));

/** Draw only these placed children, their shadows and grids with them (the table, for the DM seeing a player's map); null draws all. */
export function setOnlyDrawnAssets(ids: ReadonlySet<string> | null): void {
  if (ids === onlyDrawn) return;
  onlyDrawn = ids;
  resync?.();
}

function dropSprite(childId: string, sprite: Sprite): void {
  sprite.parent?.removeChild(sprite);
  sprite.destroy();
  overhead.delete(childId);
  fades.delete(childId);
}

/**
 * Subscribe to dungeon layer children (AssetChild nodes) and sync PixiJS sprites.
 * Called once from CanvasHost. Returns cleanup function.
 */
export function subscribeToAssets(): () => void {
  const select = (state: ReturnType<typeof useStore.getState>) =>
    state.layers.flatMap((l, index) =>
      l.type === 'dungeon'
        ? [
            {
              id: l.id,
              index,
              shown: isLayerShown(state, l),
              opacity: l.opacity,
              seeUnder: state.ui.seeUnderOverhead,
              assets: drawnAssets(l.children),
              gridColor: l.style?.wallColor,
              // Whole cells; the editor adds the snap step (the table's desk turns it off).
              gridDivision: deskSubdividesGrid(getEditorDesk()) ? gridDivision(state.grid) : 1,
              waters: watersUnder(state.layers, index),
            },
          ]
        : [],
    );
  const sync = (dungeonLayers: ReturnType<typeof select>): void => {
    const currentLayerIds = new Set(dungeonLayers.map((l) => l.id));
    // Light props read their attached lights, which may stand on any layer.
    const layersNow = useStore.getState().layers;

    // ── Remove sprite maps for layers that no longer exist ──────────
    for (const [layerId, spriteMap] of spriteMaps.entries()) {
      if (!currentLayerIds.has(layerId)) {
        for (const [id, sprite] of spriteMap) dropSprite(id, sprite);
        spriteMaps.delete(layerId);
      }
    }

    // ── Sync each dungeon layer's asset children ──────────────────────
    for (const layer of dungeonLayers) {
      const entry = getLayerEntry(layer.id);
      if (!entry?.sublayers) continue; // scene graph not ready yet for this layer
      const objectsLayer = entry.sublayers.objects;
      const overheadLayer = getOverheadContainer() ?? objectsLayer;

      // Ensure a sprite map exists for this layer
      if (!spriteMaps.has(layer.id)) {
        spriteMaps.set(layer.id, new Map());
      }
      const spriteMap = spriteMaps.get(layer.id)!;
      const currentObjectIds = new Set(layer.assets.map((o) => o.id));

      // Remove sprites for deleted children
      for (const [objId, sprite] of spriteMap.entries()) {
        if (!currentObjectIds.has(objId)) {
          dropSprite(objId, sprite);
          spriteMap.delete(objId);
        }
      }

      // Add / update sprites for current asset children. Index within
      // `layer.assets` (filter preserves relative order from layer.children)
      // becomes zIndex — objects.sortableChildren draws by it. Shapes/walls
      // stay union-rendered (Clipper2), so no per-child order applies there.
      // Overhead children go to the overhead container instead, above every
      // layer, ordered by layer and then the same index.
      for (let i = 0; i < layer.assets.length; i++) {
        const obj = layer.assets[i];
        let sprite = spriteMap.get(obj.id);
        if (!sprite) {
          sprite = new Sprite(Texture.WHITE);
          sprite.anchor.set(0.5, 0.5);
          sprite.label = 'placed-' + obj.id;
          spriteMap.set(obj.id, sprite);
        }
        const isOverhead = propField(obj, 'overhead');
        const home = isOverhead ? overheadLayer : objectsLayer;
        if (sprite.parent !== home) home.addChild(sprite);
        const opacity = propField(obj, 'opacity');
        looks.set(
          sprite,
          isOverhead
            ? { alpha: opacity * layer.opacity * (layer.seeUnder ? SEE_UNDER_ALPHA : 1), shown: layer.shown }
            : { alpha: opacity, shown: true },
        );
        if (isOverhead) overhead.set(obj.id, { sprite, obj });
        else overhead.delete(obj.id);
        // Covers both a fresh sprite and a swapped assetId on an existing
        // one. Texture before syncSprite: the width/height setters compute
        // scale relative to whatever texture the sprite holds.
        const shown = shownAssetOf(obj, layersNow);
        if (texturedAs.get(sprite) !== shown) applyTexture(sprite, obj, spriteMap, layer.waters, shown);
        syncSprite(sprite, obj, layer.waters);
        sprite.zIndex = isOverhead ? layer.index * LAYER_Z + i : i;
      }

      // P3a — every prop that stands on this layer lays a silhouette down on it. Here rather
      // than in the shadow pass because this is the one loop that knows a child's texture,
      // and it is the same loop on the Table as in the Editor.
      syncPropShadows(
        layer.id,
        layer.assets.map((obj) => ({ sprite: spriteMap.get(obj.id)!, obj })),
      );
      // The grid over its pictures, which their opaque art would otherwise hide.
      syncImageGrid(entry.sublayers.imageGrid, gridImages(layer.assets), layer.gridColor, layer.gridDivision);
    }
  };
  const unsub = useStore.subscribe(select, sync, { fireImmediately: true });
  resync = () => sync(select(useStore.getState()));

  // Pack art decodes on first use, so a prop synced before its file landed holds the
  // fallback: give those sprites their texture once textures arrive.
  const unsubTextures = getAssetPackManager().subscribeTextures(() => {
    const layers = useStore.getState().layers;
    layers.forEach((layer, index) => {
      const spriteMap = spriteMaps.get(layer.id);
      if (layer.type !== 'dungeon' || !spriteMap) return;
      const assets = drawnAssets(layer.children);
      let changed = false;
      for (const obj of assets) {
        const sprite = spriteMap.get(obj.id);
        if (!sprite || sprite.destroyed || sprite.texture.width > 1) continue;
        if (obj.assetId.startsWith('data:') || obj.assetId.startsWith('blob:')) continue;
        const waters = watersUnder(layers, index);
        applyTexture(sprite, obj, spriteMap, waters, shownAssetOf(obj, layers));
        if (sprite.texture.width <= 1) continue;
        syncSprite(sprite, obj, waters);
        changed = true;
      }
      if (changed) {
        syncPropShadows(
          layer.id,
          assets.flatMap((obj) => {
            const sprite = spriteMap.get(obj.id);
            return sprite ? [{ sprite, obj }] : [];
          }),
        );
      }
    });
  });

  return () => {
    resync = null;
    unsub();
    unsubTextures();
    // Destroy all tracked sprites on cleanup
    for (const spriteMap of spriteMaps.values()) {
      for (const sprite of spriteMap.values()) {
        sprite.destroy();
      }
    }
    spriteMaps.clear();
    overhead.clear();
    fades.clear();
  };
}
