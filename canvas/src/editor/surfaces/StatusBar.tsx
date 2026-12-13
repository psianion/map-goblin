import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { CircleHelp, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { IconKeyButton, StatusChip, Button, Kbd } from '@dnd/ui';
import { useStore } from '@/store/store';
import { rulerMeasurement } from '@/engine/rulerMeasurement';
import { editHint } from '@/editor/statusHints';
import { currentZoom, DEFAULT_ZOOM, fitToContent, zoomPercent } from '@/editor/zoomControl';
import { useDropTarget } from '@/editor/dropToLayer';
import { toggleSolo } from '@/editor/models/layerActions';
import { previewLabel, usePreview } from '@/editor/viewPrefs';
import type { HintLine } from '@/editor/registry';
import { useShell } from '@/editor/shell/shellStore';
import { selectChildById } from '@/store/selectors';
import type { AnyChild, DungeonLayer, Layer } from '@/store/types';
import { unionChildBounds } from '@dnd/core/src/engine/hitTest';
import { isOwnPiece } from '@dnd/core/src/shared/doorwaySeal';
import { labelMiss, subscribeLabelMiss } from '@dnd/core/src/engine/tools/TextTool';
import { doorHoverLine, subscribeDoorHoverLine } from '@dnd/core/src/engine/tools/DoorTool';
import { subscribeWallCutNote, wallCutNote } from '@/canvas/wallNodeEdit';
import { GridPopover } from './GridPopover';
import { PreviewPopover } from './PreviewPopover';
import { useActiveTool } from './hooks';

const SNAP_FRACTION: Record<number, string> = { 1: '1', 2: '½', 3: '⅓', 4: '¼', 6: '⅙', 8: '⅛' };

const chipButton = 'h-7 rounded-none px-0 font-mono text-[11px] font-normal text-text-3 hover:bg-transparent hover:text-text';

/**
 * `child` as it draws: a door on its own piece no wider than the piece, whatever width it
 * stores (the resolve's cap), so the selection is measured as it is seen.
 */
function asDrawn(layers: readonly Layer[], child: AnyChild): AnyChild {
  // Only a door flagged free-standing is capped: one saved before the flag opens into the walls beside it.
  if (child.childType !== 'door' || child.freestanding !== true) return child;
  const layer = layers.find((l): l is DungeonLayer => l.type === 'dungeon' && l.children.some((c) => c.id === child.id));
  const piece = layer ? isOwnPiece(layer, child.id) : null;
  if (!piece) return child;
  const [a, b] = piece.points;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return child.width > length ? { ...child, width: length } : child;
}

function Hint({ line }: { line: HintLine }) {
  return (
    <StatusChip className="gap-1.5 text-text-2" data-testid="shell-status-hint">
      {line.segments.map((seg, i) => (seg.key ? <Kbd key={i}>{seg.text}</Kbd> : <span key={i}>{seg.text}</span>))}
    </StatusChip>
  );
}

/** The live zoom and ruler, which live outside the store: polled once a frame. */
function useLiveView(): { zoom: number; ruler: string } {
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [ruler, setRuler] = useState('');
  const cellScale = useStore((s) => s.mapSettings.cellScale);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const z = currentZoom();
      if (z !== null) setZoom((p) => (Math.abs(p - z) > 0.01 ? z : p));
      const m = rulerMeasurement.current;
      const next = m ? `${(m.cells * cellScale.value).toFixed(1)}${cellScale.unit} · ${m.cells.toFixed(1)} sq` : '';
      setRuler((p) => (p !== next ? next : p));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cellScale]);
  return { zoom, ruler };
}

/**
 * The bottom bar, 28 tall in mono 11: grid (its popover), snap and Preview as (its popover), then one hint slot
 * (a drop target, a live ruler, the node editor's keys, else the tool in hand's own line),
 * the selection's size, the solo chip, zoom with Fit, and help last.
 */
export function StatusBar() {
  const grid = useStore(useShallow((s) => ({ visible: s.grid.visible, snap: s.grid.snapEnabled, division: s.grid.snapDivision })));
  const cellScale = useStore((s) => s.mapSettings.cellScale);
  const preview = usePreview();
  const solo = useStore(
    useShallow((s) => {
      const id = s.ui.solo?.layerId;
      const layer = id ? s.layers.find((l) => l.id === id) : undefined;
      return layer ? { id: layer.id, name: layer.name || 'Unnamed layer' } : null;
    }),
  );
  const tool = useActiveTool();
  const toolHintKey = useStore((s) => (tool ? JSON.stringify(tool.hint(s)) : ''));
  const toolHint = useMemo(() => (toolHintKey ? (JSON.parse(toolHintKey) as HintLine) : null), [toolHintKey]);
  const nodeTools = useStore(
    useShallow((s) => ({
      nodeEditWallId: s.tools.nodeEditWallId,
      shapeNodeEditId: s.tools.shapeNodeEditId,
      selectedNodeT: s.tools.selectedNodeT,
      selectedNodeTs: s.tools.selectedNodeTs,
    })),
  );
  const node = useMemo(() => editHint(nodeTools), [nodeTools]);
  const drop = useDropTarget();
  // A label click that found no door or room to bind to says why, for a few seconds.
  const miss = useSyncExternalStore(subscribeLabelMiss, labelMiss, () => null);
  // While the Door tool hovers where a click would place a door, what kind of door it would be.
  const doorLine = useSyncExternalStore(subscribeDoorHoverLine, doorHoverLine, () => null);
  // An Alt+click cut a wall node edit refused says why, for a few seconds.
  const cutNote = useSyncExternalStore(subscribeWallCutNote, wallCutNote, () => null);
  const flyout = useShell((s) => s.flyout !== null);
  const { zoom, ruler } = useLiveView();
  // What is picked, measured: the box round every picked child, as it draws.
  const selection = useStore((s) => {
    const kids = s.selection.selectedIds
      .map((id) => selectChildById(s, id))
      .filter((c): c is AnyChild => c !== undefined)
      .map((c) => asDrawn(s.layers, c));
    const b = kids.length ? unionChildBounds(kids) : null;
    return b ? `${b.width.toFixed(1)} × ${b.height.toFixed(1)} sq selected` : '';
  });

  let hint: HintLine | null = toolHint;
  if (drop) hint = { label: 'Move', segments: [{ text: `Release to move to ${drop.name}` }] };
  else if (ruler) hint = { label: 'Measure', segments: [{ text: ruler }] };
  else if (miss && tool?.engine.includes('text')) hint = { label: 'Label', segments: [{ text: miss }] };
  else if (doorLine && tool?.engine.includes('door')) hint = { label: 'Door', segments: [{ text: doorLine }] };
  else if (node && cutNote) hint = { label: node.label, segments: [{ text: `${node.label} ·` }, { text: cutNote }] };
  else if (node) hint = { label: node.label, segments: [{ text: `${node.label} ·` }, ...node.segments] };
  else if (!tool || flyout) hint = { label: '', segments: [{ text: 'Pick a tool' }] };

  return (
    <footer
      className="absolute right-0 bottom-0 left-14 z-10 flex h-7 items-center gap-4 border-t border-line bg-panel pr-2 pl-3"
      data-testid="shell-status"
      data-chrome
      data-keys="canvas"
    >
      <GridPopover
        trigger={
          <Button variant="ghost" className={chipButton} data-testid="shell-grid-chip" data-tip="Grid and snap">
            Grid {cellScale.value} {cellScale.unit}
            {!grid.visible && ' · hidden'}
          </Button>
        }
      />
      <Button variant="ghost" className={chipButton} aria-pressed={grid.snap} data-tip="Snap to grid" onClick={() => useStore.getState().setSnapEnabled(!grid.snap)}>
        Snap {grid.snap ? SNAP_FRACTION[grid.division] : 'off'}
      </Button>
      <PreviewPopover
        trigger={
          <Button variant="ghost" className={chipButton} data-testid="shell-preview-chip" data-tip="Preview as" data-tip-key="I">
            {previewLabel(preview)}
          </Button>
        }
      />
      {hint && <Hint line={hint} />}
      <span className="flex-1" />
      {selection && (
        <StatusChip data-testid="shell-status-selection">
          {selection}
        </StatusChip>
      )}
      {solo && (
        <Button variant="ghost" className={`${chipButton} gap-1.5 text-text-2`} data-testid="shell-solo" onClick={() => toggleSolo(solo.id)}>
          Solo {solo.name}
          <X aria-hidden strokeWidth={1.75} className="size-3" />
        </Button>
      )}
      <StatusChip>
        <Button variant="ghost" className={`${chipButton} gap-2`} data-tip="Fit to content" onClick={() => fitToContent()}>
          Fit <Kbd>0</Kbd>
        </Button>
        · {zoomPercent(zoom)}%
      </StatusChip>
      <IconKeyButton
        icon={CircleHelp}
        label="Keyboard shortcuts"
        shortcut="?"
        iconSize={14}
        data-testid="shell-help"
        data-tip="Keyboard shortcuts"
        onClick={() => useShell.getState().openSheet('shortcuts')}
      />
    </footer>
  );
}
