import type { DungeonLayer, DungeonStyle, Layer, RoomLook, WallSegment } from '../store/types';
import type { ResolvedWall } from '../shared/wallResolve';
import { useStore } from '../store/store';
import { levelOf } from '../shared/lookScope';
import { edgeStyles, levelFloorTextureId, levelStyle, ringStyles } from '../shared/wallLook';

/*
 * The live store's side of a layer's level look, for the renderers and the stone
 * editors: everything that draws or lays out a layer's walls and floors reads the
 * level through here, so they all apply the one rule in wallLook.ts.
 */

/** The look of the level `layer` belongs to, from the store (undefined when it pins nothing). */
export function layerLevelLook(layer: Pick<Layer, 'levelId'>): RoomLook | undefined {
  return levelOf(useStore.getState().levels ?? [], layer).look;
}

/** The style `layer` draws with: its own, with its level's look folded in. */
export function layerDrawStyle(layer: DungeonLayer): DungeonStyle {
  return levelStyle(layer.style, layerLevelLook(layer));
}

/** The texture `layer`'s untextured floors paint with: the level's, when the layer names none. */
export function layerFloorFallback(layer: DungeonLayer): string | undefined {
  return levelFloorTextureId(layer.style, layerLevelLook(layer));
}

/**
 * The wall set a wall draws with, and the width it is laid at: a floor ring's or edge's look, a
 * painted cave's rock width, else its own pins. No width: the layer's (`wallWidthOf`).
 */
export function wallSetOf(wall: ResolvedWall, layer: DungeonLayer): Pick<WallSegment, 'textureSetId' | 'textureTint' | 'width'> {
  if (wall.kind === 'floor' && wall.ring !== undefined) {
    const look = layerLevelLook(layer);
    const s = (wall.edge !== undefined ? edgeStyles(layer, look)?.[wall.ring]?.[wall.edge] : undefined) ?? ringStyles(layer, look)[wall.ring] ?? layer.style;
    return { textureSetId: s.wallTextureSetId, textureTint: s.wallTextureTint, width: s.wallWidth };
  }
  return { textureSetId: wall.textureSetId, textureTint: wall.textureTint, width: wall.kind === 'cave' ? wall.bandWidth : wall.width };
}
