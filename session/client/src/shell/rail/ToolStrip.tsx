import type { Role } from '@dnd/core/src/shared/protocol';
import { Button, Seg, cn, type SegOption } from '@dnd/ui';
import { Eraser, LocateFixed } from '@dnd/ui/icons';
import { useRole, useSessionStore } from '../../session/store';
import { toolLabel, useActiveTool } from '../../session/tools';
import { putDownDockTools, useArmedTool, type ArmedTool } from '../dock/armedTool';
import { tableOf } from '../lobby/lobbyState';
import { pullEveryoneHere } from '../marks/markInput';
import { clearAll, useMarks, useTemplateShape, type TemplateShape } from '../marks/marks';
import { railTool, type RailToolId } from './registry';
import { activeRailTool } from './tools';

const SHAPES: SegOption[] = [
  { value: 'circle', label: 'Circle', testId: 'template-shape-circle' },
  { value: 'cone', label: 'Cone', testId: 'template-shape-cone' },
  { value: 'line', label: 'Line', testId: 'template-shape-line' },
  { value: 'square', label: 'Square', testId: 'template-shape-square' },
];

/** What a click does with the tool in hand, in one line. */
function hintFor(id: RailToolId, role: Role): string {
  switch (id) {
    case 'ping':
      return role === 'dm' ? 'Click to ping a spot. Shift+Alt+click pulls everyone’s view there.' : 'Click to ping a spot for the table.';
    case 'measure':
      return 'Drag to count cells, a diagonal as one. Hold Alt for a straight line. Esc or right-click cancels.';
    case 'template':
      return 'Drag from a corner or a cell centre. Click a template to take it away.';
    case 'draw':
      return 'Drag to draw. A drawing fades after ten seconds.';
    case 'pin':
      return 'Click to drop a pin, or click a pin to edit it.';
    default:
      return '';
  }
}

const Clear = ({ what, testId, children }: { what: 'template' | 'draw'; testId: string; children: string }) => {
  const any = useMarks((s) => s.marks.some((m) => m.msg.kind === what));
  return (
    <Button variant="outline" size="sm" className="self-start" data-testid={testId} disabled={!any} onClick={() => clearAll(what)}>
      <Eraser />
      {children}
    </Button>
  );
};

const STRIP =
  'absolute left-[64px] z-20 flex w-[248px] max-w-[calc(100vw-76px)] flex-col gap-2 rounded-float border border-line bg-panel p-2.5 shadow-e animate-in fade-in-0 duration-150 motion-safe:slide-in-from-left-1';

/** A tool armed from the dock: its name, what a click does, and the way out. */
function DockToolStrip({ tool }: { tool: ArmedTool }) {
  // Before Start the lobby strip, with its Start button, has this spot: below it, then.
  const waiting = useSessionStore((s) => !tableOf(s.session).started);
  return (
    <section aria-label={tool.name} data-testid="tool-strip" data-tool="dock" data-chrome className={cn(STRIP, waiting ? 'top-[120px]' : 'top-16')}>
      <div className="text-[12px] font-medium break-words text-text">{tool.name}</div>
      <p className="text-[11px] leading-snug text-text-3" data-testid="tool-strip-hint">
        {tool.hint}
      </p>
      <Button variant="outline" size="sm" className="self-start" data-testid="tool-strip-put-down" onClick={() => putDownDockTools()}>
        Put down
      </Button>
    </section>
  );
}

/**
 * The options strip beside the rail while a tool is in hand: its name, its options, what a click
 * does, and its clear button; for a tool armed from the dock, Put down. Nothing for Select.
 */
export function ToolStrip() {
  const role = useRole();
  const tool = useActiveTool((s) => s.activeTool);
  const shape = useTemplateShape((s) => s.shape);
  const armed = useArmedTool();
  const rail = activeRailTool(tool);
  const def = rail && rail !== 'select' ? railTool(rail) : undefined;
  if (role === 'dm' && !def && armed?.tab) return <DockToolStrip tool={armed} />;
  if (!role || !def || !tool) return null;
  const Icon = def.icon;
  const hint = hintFor(def.id, role);
  return (
    <section
      aria-label={`${def.title} options`}
      data-testid="tool-strip"
      data-tool={def.id}
      data-chrome
      className={cn(STRIP, 'top-16')}
    >
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-text">
        <Icon className="size-3.5 text-text-2" aria-hidden />
        {toolLabel(tool)}
      </div>
      {def.id === 'template' && (
        <Seg
          aria-label="Template shape"
          options={SHAPES}
          value={shape}
          onValueChange={(v) => useTemplateShape.getState().setShape(v as TemplateShape)}
        />
      )}
      <p className="text-[11px] leading-snug text-text-3" data-testid="tool-strip-hint">
        {hint}
      </p>
      {def.id === 'ping' && role === 'dm' && (
        <Button variant="outline" size="sm" className="self-start" data-testid="strip-pull" onClick={pullEveryoneHere}>
          <LocateFixed />
          Pull everyone here
        </Button>
      )}
      {def.id === 'template' && (
        <Clear what="template" testId="strip-clear-templates">
          Clear templates
        </Clear>
      )}
      {def.id === 'draw' && (
        <Clear what="draw" testId="strip-clear-drawings">
          Clear drawings
        </Clear>
      )}
    </section>
  );
}
