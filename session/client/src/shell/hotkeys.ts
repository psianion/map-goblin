import { useEffect } from 'react';
import type { HistoryStep, Role } from '@dnd/core/src/shared/protocol';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import { fogOn, type FogBrushOp, type FogState } from '@dnd/mechanics/fog';
import { brushArmed, toggleBrush } from '../modules/fog/brush';
import { sceneFog } from '../modules/fog/fog';
import { useDoorSelection } from '../modules/doors/selection';
import { hasEarlierTurn } from '../modules/initiative/useCombatBar';
import { useLightSelection } from '../modules/lights/selection';
import { useTokenInteraction } from '../modules/tokens/drag';
import { closeOpenCard } from '../modules/tokens/opener';
import { useSessionStore } from '../session/store';
import { showToast } from '../session/toasts';
import { useActiveTool } from '../session/tools';
import { dockTabs } from './dock/registry';
import { findMyToken } from './findMyToken';
import { frozenNow } from './pause';
import { railToolsFor } from './rail/registry';
import { pickRailTool } from './rail/tools';
import { closeSheet, openSheetNow, toggleSheet } from './sheets/registry';
import { useTableShell } from './tableShell';

/** Keys belong to whoever is typing, not to the shell. Same guard as `cameraInput.ts`'s. */
export const isTyping = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Focus inside an open sheet or a form in the dock (`data-form`, the token type editor), on any
 * control. Popovers are dialogs too, but not forms: not here.
 */
const inSheet = (t: EventTarget | null): boolean => t instanceof Element && t.closest('[data-sheet], [data-form]') !== null;

/** A popover that keeps the digits for itself while it is open, wherever the focus is (the Sky popover, whose Auto drops it). */
const digitsTaken = (): boolean => document.querySelector('[data-keeps-digits]') !== null;

const roleNow = (): Role | undefined => useSessionStore.getState().you?.role;

/** A fixed binding (board 9): not a rail tool or a dock tab, which come from their registries. */
export interface Binding {
  /** `e.key` lowercased, e.g. 'r', '/', '?'. */
  key: string;
  shift?: boolean;
  /** Roles it answers for. */
  roles: readonly Role[];
  /** Shortcuts sheet group and row. */
  group: string;
  label: string;
  run: () => void;
}

/** Next or previous turn: the DM, and only once the order is locked. */
function stepTurn(action: 'next' | 'previous'): void {
  const store = useSessionStore.getState();
  if (store.you?.role !== 'dm') return;
  const state = store.session?.modules.initiative as InitiativeState | undefined;
  if (state?.status !== 'running') return;
  if (action === 'previous' && !hasEarlierTurn(state)) return;
  store.sendCommand('initiative', action, {});
}

/** `/`: focus the roll field on screen; the DM's lives in the Dice tab, so it opens first. */
function focusRollField(): void {
  const focus = (): void => {
    // The Dice tab stays mounted once opened: never the field in a tab out of sight.
    [...document.querySelectorAll<HTMLInputElement>('[data-roll-input]')].find((el) => !el.closest('[data-dock-hidden]'))?.focus();
  };
  if (roleNow() === 'dm' && useTableShell.getState().dockTab !== 'dice') {
    useTableShell.getState().pickDockTab('dice');
    requestAnimationFrame(focus);
    return;
  }
  focus();
}

/** W and Shift+W: the fog brush, on a scene whose fog is on. Off, there is nothing to paint, so either key only puts an armed brush down. */
function fogBrushKey(op: FogBrushOp): void {
  const { session } = useSessionStore.getState();
  if (fogOn(sceneFog(session?.modules.fog as FogState | undefined, session?.activeSceneId))) toggleBrush(op);
  else if (brushArmed()) useActiveTool.getState().setActiveTool(null);
}

/** Shift+P: pause or resume the table through the `table` module, once the server has one. */
function togglePause(): void {
  const store = useSessionStore.getState();
  const table = store.session?.modules.table as { paused?: boolean } | undefined;
  if (!table) return;
  store.sendCommand('table', 'pause', { on: !table.paused });
}

/** What a step is called in the Undo and Redo tooltips and the toast, by `module.action`. */
const STEP_NAMES: Record<string, string> = {
  'tokens.move': 'token move',
  'tokens.place': 'token placement',
  'tokens.place-pc': 'token placement',
  'tokens.spawn': 'token placement',
  'tokens.delete': 'token removal',
  'tokens.hide': 'token hide',
  'tokens.update': 'token edit',
  'tokens.damage': 'damage',
  'tokens.heal': 'healing',
  'tokens.set-condition': 'condition change',
  'tokens.set-effect': 'effect change',
  'tokens.assign': 'token owner change',
  'tokens.set-token-level': 'level change',
  'tokens.bring': 'move to a level',
  'tokens.set-level-spot': 'level spot',
  'tokens.library-upsert': 'token type edit',
  'tokens.library-delete': 'token type removal',
  'fog.region-set': 'fog brush stroke',
  'fog.clear-all': 'Clear all',
  'fog.fog-all': 'Fog all',
  'fog.set-on': 'fog switch',
  'fog.set-auto-explore': 'Auto-explore switch',
  'fog.set-fog-look': 'fog look change',
  'doors.toggle': 'door',
  'doors.lock': 'door lock',
  'doors.unlock': 'door unlock',
  'doors.reveal-secret': 'secret door reveal',
};

/** By module, for a step the table above does not name. */
const MODULE_NAMES: Record<string, string> = {
  tokens: 'token change',
  fog: 'fog change',
  doors: 'door change',
  triggers: 'lighting change',
  initiative: 'initiative change',
  story: 'story change',
  pins: 'pin change',
  crossings: 'crossing change',
};

export const stepName = (step: HistoryStep): string =>
  STEP_NAMES[`${step.module}.${step.action}`] ?? MODULE_NAMES[step.module] ?? 'last change';

/** The DM's undo or redo of the table's last step; an undo says so, with Redo on the toast. */
export function historyStep(op: 'undo' | 'redo'): void {
  const store = useSessionStore.getState();
  if (store.you?.role !== 'dm') return;
  const step = store.history[op];
  if (!step) return;
  store.sendHistory(op);
  if (op === 'undo') showToast({ message: `Undid ${stepName(step)}`, action: { label: 'Redo', onAction: () => historyStep('redo') } });
  else showToast({ message: `Redid ${stepName(step)}`, action: { label: 'Undo', onAction: () => historyStep('undo') } });
}

/** Ctrl or Cmd+Z undoes; Ctrl or Cmd+Shift+Z and Ctrl+Y redo. */
function historyKey(e: KeyboardEvent): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && e.ctrlKey && !e.shiftKey) return 'redo';
  return null;
}

/** Whether this browser runs on a Mac (or an iPad with a keyboard), where Cmd stands in for Ctrl. */
export const onMac = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** For the shortcuts sheet: the DM's two history keys, with the Mac's own modifier on a Mac. */
export function historyKeys(mac = onMac()): readonly { id: string; label: string; keys: string[] }[] {
  return [
    { id: 'key:undo', label: 'Undo', keys: mac ? ['⌘Z'] : ['Ctrl+Z'] },
    { id: 'key:redo', label: 'Redo', keys: mac ? ['⇧⌘Z'] : ['Ctrl+Shift+Z', 'Ctrl+Y'] },
  ];
}

const DM = ['dm'] as const;
const ALL = ['dm', 'player'] as const;

export const BINDINGS: readonly Binding[] = [
  { key: 'b', roles: DM, group: 'Dock', label: 'Fold or open the dock', run: () => useTableShell.getState().toggleDock() },
  { key: 'w', roles: DM, group: 'Fog', label: 'Clear fog', run: () => fogBrushKey('clear') },
  { key: 'w', shift: true, roles: DM, group: 'Fog', label: 'Paint fog', run: () => fogBrushKey('fog') },
  { key: 'n', roles: DM, group: 'Combat', label: 'Next turn', run: () => stepTurn('next') },
  { key: 'n', shift: true, roles: DM, group: 'Combat', label: 'Previous turn', run: () => stepTurn('previous') },
  { key: '/', roles: ALL, group: 'Dice', label: 'Type a roll', run: focusRollField },
  { key: 'p', shift: true, roles: DM, group: 'Table', label: 'Pause the table', run: togglePause },
  { key: 'f', roles: ALL, group: 'View', label: 'Find my token', run: () => void findMyToken() },
  { key: 'd', shift: true, roles: ALL, group: 'View', label: 'Diagnostics', run: () => useTableShell.getState().toggleDiagnostics() },
  { key: '?', roles: ALL, group: 'Help', label: 'Keyboard shortcuts', run: () => toggleSheet('shortcuts') },
];

/** Keys the camera answers itself (`renderer/cameraInput.ts`), listed for the sheet only. */
export const CAMERA_KEYS: readonly { key: string; label: string }[] = [
  { key: '+', label: 'Zoom in' },
  { key: '-', label: 'Zoom out' },
  { key: '0', label: 'Fit the map' },
];

/** Keys that walk a player's token (`modules/tokens/keyWalk.ts`), by their place on the board. */
export const WALK_KEYS: readonly string[] = ['W', 'A', 'S', 'D'];

/**
 * Esc, one step per press: the armed tool back to Select, then the on-map card, the rail card or
 * a token's card, the sheet, the dock body, and last the selection (door, light, token, combat row).
 */
export function onEscape(): void {
  // An armed tool goes first: Esc while drawing a fog rectangle means "stop drawing", not
  // "fold the dock I am drawing from".
  const tools = useActiveTool.getState();
  if (tools.activeTool) return tools.setActiveTool(null);
  // F21: an armed placement is a tool too, and its chip says Esc cancels it.
  const placing = useTokenInteraction.getState();
  if (placing.placingDefId) return placing.setPlacing(null);
  const shell = useTableShell.getState();
  if (shell.card) return shell.closeCard();
  // An open rail card or token card shuts before the sheet, the dock and the selection.
  if (closeOpenCard()) return;
  if (openSheetNow()) return closeSheet();
  if (shell.dockTab) return shell.foldDock();
  const doors = useDoorSelection.getState();
  if (doors.selectedId) return doors.select(null);
  const lights = useLightSelection.getState();
  if (lights.selectedId) return lights.select(null);
  const tokens = useTokenInteraction.getState();
  if (tokens.selectedId) tokens.select(null);
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  // A player's seat while the DM has paused the table answers no key, Escape included.
  if (frozenNow()) return;

  // Escape always gets through, focus in a text field included: "get me out of this".
  if (e.key === 'Escape') {
    e.preventDefault();
    onEscape();
    return;
  }

  // Undo and redo are the modified keys, so they come before the guard below. In a field they
  // are the field's own.
  const history = historyKey(e);
  if (history && roleNow() === 'dm' && !isTyping(e.target)) {
    e.preventDefault();
    historyStep(history);
    return;
  }

  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (isTyping(e.target)) return;

  const role = roleNow();
  if (!role) return;
  const key = e.key.toLowerCase();
  // `?` arrives with Shift held on most layouts; it is its own key here.
  const shift = e.shiftKey && key !== '?';

  const binding = BINDINGS.find((b) => b.key === key && !!b.shift === shift && b.roles.includes(role));
  if (binding) {
    e.preventDefault();
    binding.run();
    return;
  }
  if (shift) return; // every other Shift combination is reserved, not consumed

  const tool = railToolsFor(role).find((t) => t.key.toLowerCase() === key);
  if (tool) {
    e.preventDefault();
    pickRailTool(tool.id);
    return;
  }

  // F26: a digit typed with focus anywhere in a sheet (the Token type form's selects and
  // buttons, not only its text fields) belongs to that form, never to the dock.
  if (role === 'dm' && !inSheet(e.target) && !digitsTaken()) {
    const tab = dockTabs().find((t) => t.key === key);
    if (tab) {
      e.preventDefault();
      useTableShell.getState().pickDockTab(tab.id);
    }
  }
}

/**
 * Every key this shell answers to for a role, and who claims it: (player) the walk keys, then the
 * fixed bindings, then the rail tools, then (DM) the dock tabs, then the camera's own keys. A press
 * is resolved in that order, so a second claim on a key is simply never reached. Exported for the
 * collision test.
 */
export function keyClaims(role: Role): Map<string, string[]> {
  const claims = new Map<string, string[]>();
  const claim = (key: string, by: string): void => {
    const k = key.toLowerCase();
    claims.set(k, [...(claims.get(k) ?? []), by]);
  };
  if (role === 'player') for (const k of WALK_KEYS) claim(k, 'walk');
  for (const b of BINDINGS) if (b.roles.includes(role)) claim(b.shift ? `shift+${b.key}` : b.key, `shell:${b.label}`);
  for (const t of railToolsFor(role)) claim(t.key, `rail:${t.id}`);
  if (role === 'dm') for (const t of dockTabs()) claim(t.key, `dock:${t.id}`);
  for (const k of CAMERA_KEYS) claim(k.key, `camera:${k.label}`);
  return claims;
}

/** Dev-time only: shout about a key two things claim, since the loser is silently dead. */
function assertNoKeyCollisions(): void {
  for (const role of ['dm', 'player'] as const) {
    for (const [key, by] of keyClaims(role)) {
      if (by.length > 1) {
        console.error(`[hotkeys] '${key}' is claimed by ${by.join(' and ')} for a ${role}: only ${by[0]} will ever run it.`);
      }
    }
  }
}

/** One listener for the whole shell, mounted once from `GameTable`. */
export function useHotkeys(): void {
  useEffect(() => {
    if (import.meta.env.DEV) assertNoKeyCollisions();
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
