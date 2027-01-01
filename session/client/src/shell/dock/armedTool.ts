// Table fix pass §4.2 (F21): arming a token placement, a fog tool or a template used to change
// nothing on screen, so the next map click surprised the DM (a second Bram). The dock says what
// is armed and the way out, the strip beside the rail says what a click does, and a tool is put
// down when the DM opens a dock tab that is not the tool's own.

import { useMemo } from 'react';
import type { TokensState } from '@dnd/mechanics/tokens';
import { BRUSH_DETAIL } from '../../modules/fog/brush';
import { landsHidden, useTokenInteraction } from '../../modules/tokens/drag';
import { useSessionStore } from '../../session/store';
import { toolLabel, useActiveTool, type ToolId } from '../../session/tools';
import { isReopeningDock, useTableShell } from '../tableShell';
import type { DockTabId } from './registry';

/** The dock tab that owns token placing, which is not a `ToolId` (`useTokenInteraction`). */
const PLACING_TAB: DockTabId = 'tokens';

interface DockTool {
  /** The tab that owns the tool: opening any other puts it down. */
  tab: DockTabId;
  /** What it is. */
  what: (detail: string | null) => string;
  /** The gesture and the way out. */
  how: string;
  /** What a click does, for the strip beside the rail. */
  hint: (detail: string | null) => string;
}

/** The map tools armed from the dock. The rail's own tools are not here. */
const DOCK_TOOLS: Partial<Record<ToolId, DockTool>> = {
  fog: {
    tab: 'fog',
    what: (detail) => `${detail === BRUSH_DETAIL.fog ? 'Painting' : 'Clearing'} fog`,
    how: 'drag on the map, Esc cancels',
    hint: (detail) =>
      detail === BRUSH_DETAIL.fog ? 'Drag to cover ground again. Hold Alt to clear it instead.' : 'Drag to clear ground for the players. Hold Alt to cover it instead.',
  },
  sound: {
    tab: 'sound',
    what: () => 'Placing a sound',
    how: 'click the map, Esc cancels',
    hint: () => 'Click a cell to put the sound there.',
  },
  'party-start': {
    tab: 'tokens',
    what: () => 'Marking the party start',
    how: 'drag on the map, Esc cancels',
    hint: () => 'Drag a box over the cells where the party appears at Start.',
  },
  // The detail is the level's name (`armLevelSpot`).
  'level-spot': {
    tab: 'map',
    what: (detail) => `Marking the spot for ${detail ?? 'this level'}`,
    how: 'drag on the map, Esc cancels',
    hint: () => 'Drag a box over the cells where tokens land on this level.',
  },
  'encounter-area': {
    tab: 'encounter',
    what: () => 'Marking the encounter area',
    how: 'drag on the map, Esc cancels',
    hint: () => 'Drag a box on the map around who fights.',
  },
};

/** What is armed, in words. */
export interface ArmedTool {
  /** The dock tab that owns it; null for a rail tool. */
  tab: DockTabId | null;
  /** The chip row's text: what it is, the gesture, the way out. */
  text: string;
  /** What it is alone, for the tab row: the whole sentence is cut there on a small screen, and the strip beside the rail has the rest. */
  short: string;
  /** The strip's title. */
  name: string;
  /** The strip's one line on what a click does. */
  hint: string;
  /** Arming it folds the dock to its tab row, so the map is there to click. */
  folds: boolean;
}

/**
 * What is armed, or null when nothing is that the dock speaks for. A dock tool goes before a
 * token placement: the tool has the pointer while both are armed, and Esc puts it down first.
 */
export function armedTool(placingName: string | null, activeTool: ToolId | null, toolDetail: string | null, placingHides = false): ArmedTool | null {
  const tool = activeTool ? DOCK_TOOLS[activeTool] : undefined;
  if (activeTool && tool) {
    const what = tool.what(toolDetail);
    return { tab: tool.tab, text: `${what}, ${tool.how}`, short: what, name: toolLabel(activeTool, toolDetail), hint: tool.hint(toolDetail), folds: false };
  }
  if (placingName !== null) {
    return {
      tab: PLACING_TAB,
      // A monster or an NPC lands hidden, so Alt is what shows it (`landsHidden`).
      text: placingHides ? `Placing ${placingName} hidden: click the map, Alt shows it, Esc stops` : `Placing ${placingName}: click the map, Alt hides it, Esc stops`,
      short: `Placing ${placingName}`,
      name: `Placing ${placingName}`,
      hint: placingHides ? 'Click the map to place it, hidden from the players. Hold Alt to place it shown.' : 'Click the map to place it. Hold Alt to place it hidden.',
      folds: true,
    };
  }
  if (activeTool === 'template') return { tab: null, text: 'Template', short: 'Template', name: 'Template', hint: '', folds: true };
  return null;
}

/** What is armed, live. */
export function useArmedTool(): ArmedTool | null {
  const placingDefId = useTokenInteraction((s) => s.placingDefId);
  // The one name, not the module: a token moving on the map does not redraw the chip.
  const placingName = useSessionStore((s) =>
    placingDefId ? ((s.session?.modules.tokens as TokensState | undefined)?.library?.[placingDefId]?.name ?? 'a token') : null,
  );
  const placingHides = useSessionStore((s) =>
    placingDefId ? landsHidden((s.session?.modules.tokens as TokensState | undefined)?.library?.[placingDefId]) : false,
  );
  const activeTool = useActiveTool((s) => s.activeTool);
  const toolDetail = useActiveTool((s) => s.toolDetail);
  return useMemo(() => armedTool(placingName, activeTool, toolDetail, placingHides), [placingName, activeTool, toolDetail, placingHides]);
}

/** Put down whatever the dock armed; with `keep`, all but that tab's own. */
export function putDownDockTools(keep?: DockTabId): void {
  const { activeTool, setActiveTool } = useActiveTool.getState();
  const tool = activeTool ? DOCK_TOOLS[activeTool] : undefined;
  if (tool && tool.tab !== keep) setActiveTool(null);
  const { placingDefId, setPlacing } = useTokenInteraction.getState();
  if (placingDefId && keep !== PLACING_TAB) setPlacing(null);
}

// The put-down rule, for every way a tab opens (a click, a digit, a card's button). Folding the
// dock keeps the tool, and so does B or the chevron bringing the same dock back.
useTableShell.subscribe((s, prev) => {
  if (s.dockTab && s.dockTab !== prev.dockTab && !isReopeningDock()) putDownDockTools(s.dockTab);
});
