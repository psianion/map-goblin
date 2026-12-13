// What the status bar says while a node editor is open: which mode, and its key map.
//
// Both status bars read this, so the v1 bar's plain line and the v2 bar's keycaps can
// never drift apart. Pure: it takes the tools state, so it can be tested without a store
// or a renderer.

import type { ToolsSlice } from '@/store/types';

export type EditHintKind = 'band' | 'wall' | 'outline';

/** One run of a hint: plain words, or a key to press (drawn as a keycap in v2). */
export interface HintSegment {
  text: string;
  key?: boolean;
}

export interface EditHint {
  kind: EditHintKind;
  /** The mode, e.g. "Editing wall". */
  label: string;
  /** The key map as one line, keys inline: "Tab piece · Esc done". */
  text: string;
  /** The same line split so keys can be drawn apart from the words around them. */
  segments: HintSegment[];
}

export type EditHintTools = Pick<
  ToolsSlice,
  'nodeEditWallId' | 'shapeNodeEditId' | 'selectedNodeT' | 'selectedNodeTs'
>;

/**
 * Hints are written with keys in angle brackets, so each one reads as a sentence here
 * and still knows which runs are keys. `<Shift>+click groups` is a Shift keycap.
 */
function parse(source: string): Pick<EditHint, 'text' | 'segments'> {
  const segments: HintSegment[] = [];
  for (const part of source.split(/(<[^>]+>)/)) {
    if (!part) continue;
    if (part.startsWith('<') && part.endsWith('>')) segments.push({ text: part.slice(1, -1), key: true });
    else segments.push({ text: part });
  }
  return { text: segments.map((s) => s.text).join(''), segments };
}

function hint(kind: EditHintKind, label: string, source: string): EditHint {
  return { kind, label, ...parse(source) };
}

// Built once, so a status bar that re-reads the same mode gets the same object back.
const HINTS = {
  // A drawn wall on a cave kit or a continuous set: its art is laid along the
  // wall's own line, so the line's corners are what moves.
  spineNode: hint('band', 'Editing wall line', 'drag the corner, the wall follows · <Del> removes it · <Alt>+click cuts the wall · <Esc> done'),
  spineNone: hint('band', 'Editing wall line', 'drag a corner of the line, the wall follows · <Alt>+click cuts the wall · <Esc> done'),
  wallNode: hint(
    'wall',
    'Editing wall',
    '<[> <]> rotate · <-> <+> size · <,> <.> gap · <Tab> piece · <{> <}> insert · <Del> remove · <Esc> done',
  ),
  wallNone: hint('wall', 'Editing wall', 'click a stone · <Shift>+click groups · double-click elsewhere exits'),
  // A drawn wall's stones (not a floor edge's): its line can be cut too.
  drawnNode: hint(
    'wall',
    'Editing wall',
    '<[> <]> rotate · <-> <+> size · <,> <.> gap · <Tab> piece · <{> <}> insert · <Del> remove · <Alt>+click cuts the wall · <Esc> done',
  ),
  drawnNone: hint('wall', 'Editing wall', 'click a stone · <Shift>+click groups · <Alt>+click cuts the wall · double-click elsewhere exits'),
  outline: hint(
    'outline',
    'Node mode',
    'drag a node · drag a midpoint to add · <Del> remove · <Shift> straight · <Esc> done',
  ),
} as const;

/**
 * The hint for whichever node editor is open, or null when none is. A drawn cave wall
 * wins over a wall (its id carries a wall id too), a wall over an outline.
 */
export function editHint(tools: EditHintTools): EditHint | null {
  const nodeSelected = tools.selectedNodeT !== null || tools.selectedNodeTs.length > 0;
  const wallId = tools.nodeEditWallId;
  // `spine:<wallId>`, see SPINE_WALL_PREFIX in wallNodeOverlay.ts. Read off the id
  // so this stays pure.
  if (wallId?.startsWith('spine:')) return nodeSelected ? HINTS.spineNode : HINTS.spineNone;
  // `floor:<ring>`, see FLOOR_WALL_PREFIX: a floor's edge, which is never cut.
  if (wallId?.startsWith('floor:')) return nodeSelected ? HINTS.wallNode : HINTS.wallNone;
  if (wallId) return nodeSelected ? HINTS.drawnNode : HINTS.drawnNone;
  if (tools.shapeNodeEditId) return HINTS.outline;
  return null;
}
