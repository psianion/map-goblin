// The water presets as picture tiles (Pool, Pond, River, Swamp, Sea): each tile shows its own
// water over stone, with its name under it and a tip saying what it looks like. The Water
// brush's dock column and the Floor card's Preset row both draw through here.

import { Tile } from '@dnd/ui';
import type { SettingProps } from '@/editor/registry/types';
import { swatchLabel } from '@/editor/swatchLabel';
import { ClearWaterSwatch } from '@/editor/ClearWaterSwatch';
import { WATER_PRESETS, type WaterPreset } from '@dnd/core/src/shared/clearWater';

/** The five tiles; `value` is the one drawn picked ('' for none). */
export function WaterPresetTiles({ value, onPick }: { value: WaterPreset | ''; onPick: (id: WaterPreset) => void }) {
  return (
    <>
      {WATER_PRESETS.map((p) => (
        <Tile
          key={p.id}
          name={p.label}
          aria-label={p.label}
          data-tip={p.tip}
          active={value === p.id}
          data-preset={p.id}
          className="shrink-0"
          onClick={() => onPick(p.id)}
        >
          <ClearWaterSwatch look={p.look} />
        </Tile>
      ))}
    </>
  );
}

/** The Floor card's Preset row: the tiles under the field's label, wrapping. */
export function WaterPresetField({ def, value, onChange }: SettingProps<string>) {
  const label = swatchLabel(def);
  return (
    <div data-composite="swatch-field" className="flex w-[248px] flex-col gap-1 py-1">
      {label ? <span className="text-[12px] text-text-2">{label}</span> : null}
      <div role="group" aria-label={def.label} className="flex flex-wrap gap-1.5">
        <WaterPresetTiles value={value as WaterPreset | ''} onPick={onChange} />
      </div>
    </div>
  );
}
