// The brush's swatches: one tile per installed material, its fill as the picture. The
// Material entry lists the band sets with border art (gg-forge's cave ink) first, then the
// plain floor textures; the Terrain entry lists the ground textures first; the tiles stand in
// runs by set, under the set's name (materialRuns.ts). No list offers the old water textures.
// A click picks what the next stroke of that entry paints; with a brush
// cave or a rock-rimmed piece picked, the Material entry shows and changes its rock too. The
// Water entry shows the clear water presets instead (WaterPresets.tsx): a click sets the next
// water painted, and the picked waters.

import { useEffect, useRef, type ReactNode } from 'react';
import { useStore } from '@/store/store';
import type { BrushKind, MapBuilderStore } from '@/store/types';
import { pickMaterial, pickWaterPreset, shownMaterial, shownWaterPreset } from './materialPick';
import { materialRuns } from './materialRuns';
import { Caption, cn, DockColumn, Tile } from '@dnd/ui';
import { PackThumbnailCanvas } from '@/editor/PackThumbnailCanvas';
import type { SettingProps } from '@/editor/registry/types';
import { SwatchPicker } from '@/editor/SwatchPicker';
import { swatchLabel } from '@/editor/swatchLabel';
import { brushMaterialIds, defaultShoreId, materialFillId, materialLabel, SHORE_NONE, shoreChoices } from '@dnd/core/src/assets/materialKit';
import { WaterPresetTiles } from '@/editor/WaterPresets';
import { getBandSet } from '@dnd/core/src/assets/packCatalog';

/** A water piece's shore: any outdoor floor the packs ship, or None, read live as the swatches are. '' is the default (dirt). */
export function ShoreField({ def, value, onChange }: SettingProps<string>) {
  useStore((s) => s.packs.installedPacks);
  const swatches = shoreChoices().map((c) => ({ ...c, art: c.value === SHORE_NONE ? undefined : c.value }));
  return <SwatchPicker label={swatchLabel(def)} name={def.label} swatches={swatches} value={value || defaultShoreId() || SHORE_NONE} onPick={onChange} />;
}

const TITLES: Record<BrushKind, string> = { material: 'Material', terrain: 'Ground', water: 'Water' };

function Swatches({ kind }: { kind: Exclude<BrushKind, 'water'> }) {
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
      className={ids.length > 3 ? 'min-w-[201px] shrink-[999]' : undefined}
    >
      <div
        ref={row}
        role="group"
        aria-label={TITLES[kind]}
        // The headings take a line more than the dock has, so a headed strip sits tighter to leave its bar room.
        className={cn('flex gap-3 overflow-x-auto', headed && '-mt-1')}
        onWheel={(e) => {
          if (!e.shiftKey && e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {runs.map((run) => (
          <div key={run.group} data-swatch-group={run.group} className="flex shrink-0 flex-col gap-0.5">
            {/* A run with no set keeps the heading's room, so its tiles line up with the rest. */}
            {headed ? <Caption className="h-3 truncate leading-3">{run.group}</Caption> : null}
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

/** A dock column's tiles in one row that scrolls sideways, by its bar or the wheel, when the column gives way. */
export function TileStrip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex gap-1.5 overflow-x-auto"
      onWheel={(e) => {
        if (!e.shiftKey && e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
      }}
    >
      {children}
    </div>
  );
}

/** The Water entry's presets, and the Floor tool's with Clear water in hand. With none picked the next water starts as the ground under it gives (a pond outdoors, a pool on a floor). */
export function WaterColumn() {
  const picked = useStore((s) => shownWaterPreset(s as MapBuilderStore));
  return (
    // Five tiles: past three the column gives way when the dock runs out of room, and scrolls.
    <DockColumn title="Water" data-column="materials" data-testid="terrain-materials" className="min-w-[201px] shrink-[999]">
      <TileStrip label="Water">
        <WaterPresetTiles value={picked} onPick={pickWaterPreset} />
      </TileStrip>
    </DockColumn>
  );
}
