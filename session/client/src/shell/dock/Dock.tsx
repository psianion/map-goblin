import { Activity, memo, useEffect, useRef, useState } from 'react';
import { Button, FloatBox, IconKeyButton, cn } from '@dnd/ui';
import { ChevronDown, ChevronUp } from '@dnd/ui/icons';
import { Tip } from '../../replay/Tip';
import { useSessionStore } from '../../session/store';
import { ZoomControls } from '../ZoomControls';
import { useTableShell } from '../tableShell';
import { useArmedTool } from './armedTool';
import { useDockSize } from './dockSize';
import type { DockTabDef, DockTabId } from './registry';
import { useDockTabs } from './useDockTabs';
import { useSideScroll } from './useSideScroll';
import './dock.css';

const noContext = (): null => null;

/** One tab's button, with the tab's own mark while it has one; the mark's words show on the whole tab, by pointer and by keyboard. */
function TabButton({ tab, open }: { tab: DockTabDef; open: boolean }) {
  const words = (tab.mark?.useWords ?? noContext)();
  const Mark = tab.mark?.icon;
  const button = (
    <Button
      variant="ghost"
      size="sm"
      role="tab"
      aria-selected={open}
      data-testid={`dock-tab-${tab.id}`}
      className={cn('h-8 gap-1.5 px-2.5 text-xs', open && 'text-text ring-1 ring-inset ring-ink')}
      onClick={() => useTableShell.getState().pickDockTab(tab.id)}
    >
      <tab.icon aria-hidden strokeWidth={1.75} className="size-4" />
      {tab.title}
      {words && Mark && <Mark role="img" aria-label={words} strokeWidth={1.75} className="size-3.5 text-danger" data-testid={`dock-tab-${tab.id}-mark`} />}
      <span aria-hidden className="font-mono text-xs text-text-3">
        {tab.key}
      </span>
    </Button>
  );
  return words ? <Tip words={words}>{button}</Tip> : button;
}

/**
 * The text at the right of the tab row: what is armed, then the open tab's context. Keyed by tab
 * in the dock, so each tab's `useContext` hook stays one hook for the life of a component, and a
 * change of context redraws this text alone.
 */
function ContextText({ tab, armed }: { tab: DockTabDef | undefined; armed: string | null }) {
  // F23: read through the session store so a module change (the order locking) re-renders the
  // text; the selector returns a string, so nothing else re-renders it.
  const read = useSessionStore(() => tab?.context?.() ?? null);
  const useOwn = tab?.useContext ?? noContext;
  const own = useOwn();
  return <>{[armed, own ?? read].filter(Boolean).join(' · ')}</>;
}

/** A tab's content. Memoised: what is armed or which tab is open redraws no body. */
const Content = memo(function Content({ tab }: { tab: DockTabDef }) {
  return <tab.Body />;
});

/**
 * One tab's body: the same height for every tab. Once opened it stays mounted and hidden, so what
 * was typed, picked and scrolled to is there on the way back; hidden, its effects stop and store
 * changes do not redraw it. Its test id is on it only while it shows.
 */
function TabBody({ tab, shown }: { tab: DockTabDef; shown: boolean }) {
  // Only a dock too narrow for the zones at their smallest scrolls the body itself.
  const body = useSideScroll<HTMLDivElement>();
  return (
    <div
      ref={body}
      hidden={!shown}
      className={cn('dock-scroll', shown && 'dock-body')}
      data-testid={shown ? `dock-body-${tab.id}` : undefined}
      data-dock-hidden={shown ? undefined : ''}
    >
      <Activity mode={shown ? 'visible' : 'hidden'}>
        <Content tab={tab} />
      </Activity>
    </div>
  );
}

/**
 * The DM dock (board 1, 2): the tab row, the open tab's context text, zoom and the collapse
 * chevron; picking a tab opens its body above the row, picking it again folds it.
 */
export function Dock() {
  const tabs = useDockTabs();
  const open = useTableShell((s) => s.dockTab);
  const tab = tabs.find((t) => t.id === open);
  const { toggleDock } = useTableShell.getState();
  const armed = useArmedTool();
  const text = armed?.text ?? null;
  const folds = armed?.folds ?? false;
  // F21: arming a placement folds the dock to its tab row, so the map is there to click. The
  // other dock tools keep it open: the fog brush's size and other brush stay in reach.
  useEffect(() => {
    if (text && folds) useTableShell.getState().foldDock();
  }, [text, folds]);
  const root = useRef<HTMLDivElement>(null);
  useDockSize(root);
  const [opened, setOpened] = useState<readonly DockTabId[]>([]);
  if (open && !opened.includes(open)) setOpened([...opened, open]);
  // With the dock open on an armed dock tool, the tab row names it beside the scene instead of a
  // chip row eating into the body's height.
  const inline = !!armed?.tab && tab !== undefined;
  const foldLabel = tab ? 'Fold the dock' : 'Open the dock';
  return (
    <FloatBox
      ref={root}
      className="absolute right-3 bottom-3 left-16 z-20 flex flex-col p-0"
      data-testid="dock"
      data-open={tab ? '' : undefined}
      data-chrome
      role="region"
      aria-label="Dock"
    >
      {tabs.map((t) => opened.includes(t.id) && <TabBody key={t.id} tab={t} shown={t.id === open} />)}
      {text && !inline && (
        <div className="flex h-8 items-center border-b border-line px-3 text-xs text-text" role="status" data-testid="armed-chip">
          {text}
        </div>
      )}
      <div className="flex h-11 items-center gap-0.5 px-1.5" role="tablist" aria-label="Dock tabs">
        {tabs.map((t) => (
          <TabButton key={t.id} tab={t} open={open === t.id} />
        ))}
        <span className="min-w-0 flex-1 truncate px-2 text-right text-xs text-text-3" data-testid="dock-context">
          <ContextText key={tab?.id ?? 'folded'} tab={tab} armed={inline ? (armed?.short ?? null) : null} />
        </span>
        <ZoomControls />
        <Tip words={`${foldLabel} (B)`}>
          <IconKeyButton
            size={28}
            icon={tab ? ChevronDown : ChevronUp}
            label={foldLabel}
            shortcut="B"
            data-testid="dock-collapse"
            onClick={toggleDock}
          />
        </Tip>
      </div>
    </FloatBox>
  );
}
