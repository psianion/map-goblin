// The door card's custom rows: Name, Width, Angle and Material; and the Door tool's Kit column.

import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@/store/store';
import { selectLayerForChild } from '@/store/selectors';
import { minDoorWidth } from '@dnd/core/src/shared/doorSpan';
import { isOwnPiece } from '@dnd/core/src/shared/doorwaySeal';
import { passageLeast, passageWidth } from '@dnd/core/src/shared/freestandingDoor';
import { DOOR_ANGLE_STEP } from '@dnd/core/src/engine/tools/DoorTool';
import { DockColumn, InputRow, SettingRow, SliderRow, Stepper } from '@dnd/ui';
import type { SettingProps } from '@/editor/registry/types';
import { SwatchPicker, type Swatch } from '@/editor/SwatchPicker';
import { swatchLabel } from '@/editor/swatchLabel';
import { DOOR_WIDTH_STEP, doorModel, doorWidthValue } from '@/editor/models/selectionModel';
import { doorHost, doorKitSwatches, pickDoorKit, pickedKitDoors } from './doorModel';

/** Typed freely, landed on Enter or blur as one step; Escape puts it back; empty keeps the old name. */
export function NameField({ def, value, onChange }: SettingProps<string>) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <InputRow
      label={def.label}
      value={draft ?? value}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null) onChange(draft);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          e.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}

/** The span the door may take where it hangs, read live: the opening caps it. */
export function WidthField({ def, value, onChange }: SettingProps<number>) {
  const span = useStore(
    useShallow((s) => {
      const id = s.selection.selectedIds[0];
      const host = id ? doorHost(s, id) : null;
      const w = host ? doorModel(host.door, host.room, host.wallSetId).width : null;
      if (!w) return { min: 1, max: 1, fills: false };
      // A door on its own piece may be narrower than its style's least (a piece cut to a
      // passage's rock): the slider reaches down to the width it has, so it can show and keep it.
      // Across a passage it reaches up to the passage, wall line to wall line or rock face to rock face,
      // and down no narrower than keeps both its ends joined to their walls (`resizeOwnPiece`).
      if (!host || !isOwnPiece(host.layer, host.door.id)) return { min: w.min, max: w.max, fills: false };
      const passage = passageWidth(host.layer, host.door);
      // A passage with under a step of room above the style's least (a Double between rock faces
      // less than two cells apart) takes the narrowest door's least, so the slider still moves
      // once the door fills the passage.
      const least = passage !== null && passage - w.min < DOOR_WIDTH_STEP ? minDoorWidth('single') : w.min;
      const min = Math.max(Math.min(least, value), passageLeast(host.layer, host.door) ?? 0);
      return { min, max: passage === null ? w.max : Math.max(min, passage), fills: passage !== null };
    }),
  );
  return (
    <SliderRow
      label={def.label}
      value={value}
      min={span.min}
      max={span.max}
      step={DOOR_WIDTH_STEP}
      format={(v) => `${v.toFixed(2)} sq`}
      // Across a passage the top of the slider is the passage itself, though it lies off the steps.
      onValueChange={(v) => onChange(doorWidthValue(span.fills && span.max - v < DOOR_WIDTH_STEP / 2 ? span.max : v, span))}
    />
  );
}

/** A freestanding door, on its own piece of wall, turns here in 5° steps; any other takes its wall's angle. */
export function AngleField({ def, value, onChange }: SettingProps<number>) {
  const own = useStore((s) => {
    const id = s.selection.selectedIds[0];
    const layer = id ? selectLayerForChild(s, id) : undefined;
    return Boolean(layer && id && isOwnPiece(layer, id));
  });
  if (!own) {
    return (
      <SettingRow label={def.label}>
        <span className="text-[11px] text-text-3">
          <span className="font-mono text-text-2">{value}°</span> · turn the wall to turn it
        </span>
      </SettingRow>
    );
  }
  return (
    <SettingRow label={def.label}>
      <span className="flex items-center gap-1.5">
        <Stepper
          label={def.label}
          value={value}
          min={0}
          max={180 - DOOR_ANGLE_STEP}
          step={DOOR_ANGLE_STEP}
          format={(v) => `${v}°`}
          onValueChange={onChange}
        />
        <span className="text-[10px] text-text-3">{DOOR_ANGLE_STEP}° steps</span>
      </span>
    </SettingRow>
  );
}

/** Auto (the wall's kit) and the kits the installed packs ship. */
export function MaterialField({ def, value, onChange }: SettingProps<string>) {
  // Read as one string, so the selector hands back the same value while nothing moved.
  const key = useStore((s) => {
    const id = s.selection.selectedIds[0];
    const host = id ? doorHost(s, id) : null;
    return JSON.stringify(doorKitSwatches(s, host?.wallSetId));
  });
  const swatches = useMemo(() => JSON.parse(key) as Swatch[], [key]);
  return <SwatchPicker label={swatchLabel(def)} name={def.label} swatches={swatches} value={value} onPick={onChange} compact={def.home === 'dock'} twoLines />;
}

/** The Door tool's Kit column: Auto and the installed kits, as pictures. No pack with a door kit, no column. */
export function DoorKitColumn() {
  const key = useStore((s) => {
    const doors = pickedKitDoors(s);
    const host = doors[0] ? doorHost(s, doors[0].id) : null;
    const swatches = doorKitSwatches(s, host?.wallSetId);
    // With no door picked Auto is whatever wall the next door lands on.
    if (doors.length === 0 && swatches[0]) swatches[0] = { value: 'auto', label: 'Auto' };
    return JSON.stringify({ swatches, value: (doors.length > 0 ? doors[0].kit : s.tools.settings.doorKit) ?? 'auto' });
  });
  const { swatches, value } = useMemo(() => JSON.parse(key) as { swatches: Swatch[]; value: string }, [key]);
  if (swatches.length < 2) return null;
  return (
    <DockColumn title="Kit" data-column="door-kit" data-testid="design-door-kit">
      {/* As the Walls picker: the picked tile, opening a wrapping grid of every kit above it. */}
      <SwatchPicker name="Door kit" swatches={swatches} value={value} onPick={pickDoorKit} compact twoLines />
    </DockColumn>
  );
}
