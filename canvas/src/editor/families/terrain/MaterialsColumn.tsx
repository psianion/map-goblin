// The brush's swatches: one tile per installed material, its fill as the picture. The
// Material entry lists the band sets with border art (gg-forge's cave ink) first, then the
// plain floor textures; the Terrain entry lists the ground textures first, the Water entry
// Clear water then the water textures; the tiles stand in runs by set, under the set's name (materialRuns.ts).
// A click picks what the next stroke of that entry paints; with a brush
// cave or a rock-rimmed piece picked, the Material entry shows and changes its rock too.

import { useEffect, useRef } from 'react';
import { useStore } from '@/store/store';
import type { BrushKind, MapBuilderStore } from '@/store/types';
import { pickMaterial, shownMaterial } from './materialPick';
import { materialRuns } from './materialRuns';
import { Caption, DockColumn, Tile } from '@dnd/ui';
import { PackThumbnailCanvas } from '@/editor/PackThumbnailCanvas';
import type { SettingProps } from '@/editor/registry/types';
import { SwatchPicker } from '@/editor/SwatchPicker';
import { swatchLabel } from '@/editor/swatchLabel';
import { brushMaterialIds, CLEAR_WATER_MATERIAL, defaultShoreId, materialFillId, materialLabel, SHORE_NONE, shoreChoices } from '@dnd/core/src/assets/materialKit';
import { ClearWaterSwatch } from '@/editor/ClearWaterSwatch';
import { getBandSet } from '@dnd/core/src/assets/packCatalog';

/** A water piece's shore: any outdoor floor the packs ship, or None, read live as the swatches are. '' is the default (dirt). */
export function ShoreField({ def, value, onChange }: SettingProps<string>) {
  useStore((s) => s.packs.installedPacks);
  const swatches = shoreChoices().map((c) => ({ ...c, art: c.value === SHORE_NONE ? undefined : c.value }));
  return <SwatchPicker label={swatchLabel(def)} name={def.label} swatches={swatches} value={value || defaultShoreId() || SHORE_NONE} onPick={onChange} />;
}

const TITLES: Record<BrushKind, string> = { material: 'Material', terrain: 'Ground', water: 'Water' };

function Swatches({ kind }: { kind: BrushKind }) {
  const picked = useStore((s) => shownMaterial(s as MapBuilderStore, kind));
  // Pack thumbnails and sets arrive after boot; re-read the catalogue when the pack list moves.
  useStore((s) => s.packs.installedPacks);
  const pick = (material: string) => pickMaterial(kind, material);
  // The picked tile stays in view when the strip scrolls, on first show and on every pick.
  // Only the strip moves: scrollIntoView would also drag the dock sideways under its clip.
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = row.current;
    const tile = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!strip || !tile) return;
    const s = strip.getBoundingClientRect();
    const t = tile.getBoundingClientRect();
    if (t.left < s.left) strip.scrollLeft -= s.left - t.left;
    else if (t.right > s.right) strip.scrollLeft += t.right - s.right;
  }, [picked]);
  const ids = brushMaterialIds(kind);
  const runs = materialRuns(ids);
  // With no set named at all, no row of headings.
  const headed = runs.some((r) => r.group);
  return (
    // Past three tiles this column gives way when the dock runs out of room (three tiles,
    // their gaps, the padding and the border are its floor) and its strip scrolls.
    <DockColumn
      title={TITLES[kind]}
      data-column="materials"
      data-testid="terrain-materials"
      className={ids.length + (kind === 'water' ? 1 : 0) > 3 ? 'min-w-[201px] shrink' : undefined}
    >
      <div
        ref={row}
        role="group"
        aria-label={TITLES[kind]}
        className="flex gap-3 overflow-x-auto [scrollbar-color:var(--line-strong)_transparent] [scrollbar-width:thin]"
        onWheel={(e) => {
          if (!e.shiftKey && e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {kind === 'water' ? (
          // Clear water first: no texture, a tint over whatever is under the stroke.
          <div className="flex shrink-0 flex-col gap-1">
            {headed ? <Caption className="h-4 truncate"> </Caption> : null}
            <Tile
              name="Clear water"
              aria-label="Clear water"
              data-tip="Clear water: tints what is under it"
              active={picked === CLEAR_WATER_MATERIAL}
              data-material={CLEAR_WATER_MATERIAL}
              className="shrink-0"
              onClick={() => pick(CLEAR_WATER_MATERIAL)}
            >
              <ClearWaterSwatch />
            </Tile>
          </div>
        ) : null}
        {runs.map((run) => (
          <div key={run.group} data-swatch-group={run.group} className="flex shrink-0 flex-col gap-1">
            {/* A run with no set keeps the heading's room, so its tiles line up with the rest. */}
            {headed ? <Caption className="h-4 truncate">{run.group}</Caption> : null}
            <div className="flex gap-1.5">
              {run.ids.map((id) => {
                const art = materialFillId(id) ?? getBandSet(id)[0]?.id;
                const name = materialLabel(id);
                return (
                  <Tile key={id} name={name} aria-label={name} data-tip={name} active={picked === id} data-material={id} className="shrink-0" onClick={() => pick(id)}>
                    {art ? <PackThumbnailCanvas textureId={art} fit="cover" /> : null}
                  </Tile>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </DockColumn>
  );
}

export function MaterialsColumn() {
  return <Swatches kind="material" />;
}

export function GroundColumn() {
  return <Swatches kind="terrain" />;
}

export function WaterColumn() {
  return <Swatches kind="water" />;
}
