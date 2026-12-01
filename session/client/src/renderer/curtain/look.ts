// What the scene-change clouds look like: the scene's own fog look, read the way the fog reads
// it (`effectiveFogLook`), packed for the curtain's shader.
import { DEFAULT_FOG_LOOK, type FogLook } from '@dnd/core/src/shared/fogLook';
import type { SerializedMapData } from '@dnd/core/src/store/types';
import { fogLookOf, type FogState } from '@dnd/mechanics/fog';
import { LAYER_TYPE_CODE, capLayers } from '../../modules/fog/cloudNoise';
import { sceneFog } from '../../modules/fog/fog';
import { useSessionStore } from '../../session/store';

/**
 * The look of the scene on screen: the DM's override for it, else its map's authored look, else
 * the shipped one. Read off the map in hand (`loadedScene`), not the scene the table just moved
 * to, so the clouds close in the old scene's look and part in the new one's. Before any map is in
 * hand (a first join) it is the scene the table is on, with no map to author one.
 */
export function curtainLook(): FogLook {
  const { session, mapData, loadedScene } = useSessionStore.getState();
  const sceneId = loadedScene?.sceneId ?? session?.activeSceneId ?? null;
  const authored = loadedScene ? (mapData as SerializedMapData | null)?.mapSettings?.fogLook : undefined;
  return fogLookOf(sceneFog(session?.modules?.fog as FogState | undefined, sceneId), authored ?? DEFAULT_FOG_LOOK);
}

/** '#rrggbb' → [r, g, b] in 0..1; anything unparseable answers as mid grey. */
export const hexRgb = (hex: string): [number, number, number] => {
  const n = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  const v = n ? parseInt(n, 16) : 0x808080;
  return [((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255];
};

/** One look as the curtain shader takes it: the living fog's own layer packing, unshaded. */
export interface PackedLook {
  /** Per layer (type, strength, scale, speed). */
  layerA: Float32Array;
  /** Per layer (angle in radians, tint r, g, b). */
  layerB: Float32Array;
  base: [number, number, number];
  wind: number;
}

export function packLook(look: FogLook): PackedLook {
  const layerA = new Float32Array(12);
  const layerB = new Float32Array(12);
  capLayers(look.layers, look.heavy ?? false).forEach((layer, i) => {
    const tint = hexRgb(layer.tint);
    layerA.set([LAYER_TYPE_CODE[layer.type], layer.strength, layer.scale, layer.speed], i * 4);
    layerB.set([(layer.angle * Math.PI) / 180, tint[0], tint[1], tint[2]], i * 4);
  });
  return { layerA, layerB, base: hexRgb(look.base), wind: look.wind };
}
