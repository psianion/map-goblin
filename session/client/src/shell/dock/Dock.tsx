import { useEffect } from 'react';
import { Button, FloatBox, IconKeyButton, cn } from '@dnd/ui';
import { ChevronDown, ChevronUp } from '@dnd/ui/icons';
import { Tip } from '../../replay/Tip';
import { useSessionStore } from '../../session/store';
import { ZoomControls } from '../ZoomControls';
import { useTableShell } from '../tableShell';
import { useArmedTool } from './armedTool';
import type { DockTabDef } from './registry';
import { useDockTabs } from './useDockTabs';

const noContext = (): null => null;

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

/**
 * The DM dock (board 1, 2): the tab row, the open tab's context text, zoom and the collapse
 * chevron; picking a tab opens its body above the row (tools left, strip right), picking it
 * again folds it.
 */
export function Dock() {
  const tabs = useDockTabs();
  const open = useTableShell((s) => s.dockTab);
  const tab = tabs.find((t) => t.id === open);
  const { pickDockTab, toggleDock } = useTableShell.getState();
  const armed = useArmedTool();
  const text = armed?.text ?? null;
  const folds = armed?.folds ?? false;
  // F21: arming a placement folds the dock to its tab row, so the map is there to click. The
  // other dock tools keep it open: the fog brush's size and other brush stay in reach.
  useEffect(() => {
    if (text && folds) useTableShell.getState().foldDock();
  }, [text, folds]);
  const Body = tab?.Body;
  const Strip = tab?.Strip;
  // With the dock open on an armed dock tool, the tab row names it beside the scene instead of a
  // chip row eating into the body's height.
  const inline = !!armed?.tab && tab !== undefined;
  const foldLabel = tab ? 'Fold the dock' : 'Open the dock';
  return (
    <FloatBox
      className="absolute right-3 bottom-3 left-16 z-20 flex flex-col p-0"
      data-testid="dock"
      data-open={tab ? '' : undefined}
      data-chrome
      role="region"
      aria-label="Dock"
    >
      {tab && Body && (
        <div
          className={cn('flex min-h-0 border-b border-line', tab.height === 'sm' ? 'h-36' : 'h-56')}
          data-testid={`dock-body-${tab.id}`}
          data-height={tab.height ?? 'lg'}
        >
          {tab.layout === 'full' ? (
            <div className="flex min-w-0 flex-1 overflow-x-auto p-3" data-testid="dock-full">
              <Body />
            </div>
          ) : (
            <>
              <div className="flex min-h-0 w-80 shrink-0 flex-col gap-1 overflow-y-auto border-r border-line px-3 py-2">
                <Body />
              </div>
              <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto px-3 py-2" data-testid="dock-strip">
                {Strip && <Strip />}
              </div>
            </>
          )}
        </div>
      )}
      {text && !inline && (
        <div className="flex h-8 items-center border-b border-line px-3 text-xs text-text" role="status" data-testid="armed-chip">
          {text}
        </div>
      )}
      <div className="flex h-11 items-center gap-0.5 px-1.5" role="tablist" aria-label="Dock tabs">
        {tabs.map((t) => (
          <Button
            key={t.id}
            variant="ghost"
            size="sm"
            role="tab"
            aria-selected={open === t.id}
            data-testid={`dock-tab-${t.id}`}
            className={cn('h-8 gap-1.5 px-2.5 text-xs', open === t.id && 'text-text ring-1 ring-inset ring-ink')}
            onClick={() => pickDockTab(t.id)}
          >
            <t.icon aria-hidden strokeWidth={1.75} className="size-4" />
            {t.title}
            <span aria-hidden className="font-mono text-xs text-text-3">
              {t.key}
            </span>
          </Button>
        ))}
        <span className="ml-auto truncate px-2 text-xs text-text-3" data-testid="dock-context">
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
