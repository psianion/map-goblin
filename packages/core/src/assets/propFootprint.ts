// A prop's painted outline, from its pack entry onto the map: `footprint.poly` is in cells at
// the entry's natural size, `AssetChild.footprintPoly` in shares of the prop's own size, so it
// stays on the art through any resize and needs no catalogue to be read at the table.

import { getCatalogEntry, GRID_CELL_PX } from './packCatalog';
import type { AnyChild, AssetChild } from '../shared/types';
import type { Layer } from '../store/types';

/** The entry's outline as `AssetChild.footprintPoly` holds it; undefined for an entry with none. */
export function footprintPolyOf(assetId: string): [number, number][] | undefined {
  const e = getCatalogEntry(assetId);
  const poly = e?.footprint?.poly;
  if (!e || !poly) return undefined;
  const w = e.naturalWidth / GRID_CELL_PX;
  const h = e.naturalHeight / GRID_CELL_PX;
  return poly.map(([x, y]) => [+(x / w).toFixed(4), +(y / h).toFixed(4)]);
}

/** Whether a placed pack prop lacks the outline its entry has. */
function lacksOutline(c: AnyChild): c is AssetChild {
  return c.childType === 'asset' && c.objectType === 'asset' && !c.footprintPoly;
}

/**
 * `layers` with every pack prop placed before its entry had an outline given it, from the
 * catalogue. The same array when nothing changed; a layer or prop the catalogue cannot fill is
 * handed back as it was.
 */
export function withFootprintPolys(layers: Layer[]): Layer[] {
  let out: Layer[] | null = null;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (layer.type !== 'dungeon' || !layer.children?.some(lacksOutline)) continue;
    let changed = false;
    const children = layer.children.map((c) => {
      if (!lacksOutline(c)) return c;
      const footprintPoly = footprintPolyOf(c.assetId);
      if (!footprintPoly) return c;
      changed = true;
      return { ...c, footprintPoly };
    });
    if (!changed) continue;
    out ??= [...layers];
    out[i] = { ...layer, children };
  }
  return out ?? layers;
}
