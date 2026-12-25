import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useStore } from '@dnd/core/src/store/store';
import { sceneTriggersOf, worldOf, worldSkyOf, type TriggersState } from '@dnd/mechanics/triggers';
import { SecondaryButton, Slider, Switch, TimeTiles } from '@dnd/ui';
import { useModuleState, useSessionStore } from '../../session/store';
import { NOTE } from '../../shell/dock/parts';
import { setDarknessPreview, setDmLit, useDarknessPreview, useDmLit } from './worldPrefs';

const send = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('triggers', action, payload);

/** Slider values go to the table this long after the hand stops. */
const COMMIT_MS = 300;

/** A slider value the hand has settled on and the table has not been sent yet. */
interface Waiting {
  sceneId: string;
  value: number;
  timer: ReturnType<typeof setTimeout>;
}

/** Forget the waiting value; with `sendIt`, the table gets it first. */
function settle(waiting: { current: Waiting | null }, sendIt: boolean): void {
  const w = waiting.current;
  if (!w) return;
  waiting.current = null;
  clearTimeout(w.timer);
  if (sendIt) send('set-darkness', { sceneId: w.sceneId, value: w.value });
}

/** One part of the popover: its small name with what it covers, and what it holds. */
function Part({ label, about, children }: { label: string; about: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-2 border-b border-line px-3.5 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="shrink-0 text-[0.59375rem] leading-[0.625rem] font-semibold tracking-[0.07em] text-text-3 uppercase">{label}</span>
        <span className={`${NOTE} min-w-0 truncate`}>{about}</span>
      </div>
      {children}
    </section>
  );
}

/** The four times across the whole popover, in place of the tiles' own 56. */
const TILES_ACROSS = 'flex-nowrap [&>*]:w-auto [&>*]:min-w-0 [&>*]:flex-1 [&_[data-slot=tile-thumb]]:w-full';

/** The Sky popover's content: the campaign's time of day, this scene's darkness, and the DM's lit view. */
export function WorldBody() {
  const triggers = useModuleState<TriggersState>('triggers');
  const state = triggers ?? { byScene: {} };
  const world = worldOf(state);
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const sceneName = useSessionStore((s) => s.session?.scenes.find((sc) => sc.id === s.session?.activeSceneId)?.name ?? '');
  const map = useStore((s) => s.mapSettings);
  const dmLit = useDmLit();
  const preview = useDarknessPreview();
  const stored = sceneId ? sceneTriggersOf(state, sceneId).darkness : undefined;
  // What Auto would read: the time of day with no slider on top.
  const autoDarkness = worldSkyOf(state, map, null).darkness;
  const auto = stored === undefined && preview === null;
  const darkness = preview ?? stored ?? autoDarkness;
  const waiting = useRef<Waiting | null>(null);
  // The thumb's value belongs to the scene it was dragged on: leaving the scene or closing the popover sends
  // what is still waiting, and the view goes back to the table's value.
  useEffect(
    () => () => {
      settle(waiting, true);
      setDarknessPreview(null);
    },
    [sceneId],
  );
  // The table's value moved (this drag landing, an undo, another DM seat) and the hand is still:
  // the slider and the DM's view follow the table again.
  useEffect(() => {
    if (!waiting.current) setDarknessPreview(null);
  }, [stored]);

  const ids = useId();
  return (
    <div className="flex flex-col" data-testid="world-body">
      <Part label="Time of day" about="For the whole campaign">
        <TimeTiles value={world.time} className={TILES_ACROSS} onPick={(time) => time !== world.time && send('set-world', { time })} />
      </Part>
      {sceneId && (
        <>
          <Part label="Darkness on this scene" about={sceneName}>
            <div className="flex items-center gap-3">
              <span id={`${ids}-dark`} className="sr-only">
                Darkness
              </span>
              <Slider
                className="min-w-0 flex-1"
                aria-labelledby={`${ids}-dark`}
                value={[Math.round(darkness * 100)]}
                min={0}
                max={100}
                onValueChange={(next: number | readonly number[]) => {
                  const value = (typeof next === 'number' ? next : next[0]!) / 100;
                  setDarknessPreview(value);
                  settle(waiting, false);
                  waiting.current = { sceneId, value, timer: setTimeout(() => settle(waiting, true), COMMIT_MS) };
                }}
              />
              <span className="font-mono text-xs text-text tabular-nums">{darkness.toFixed(2)}</span>
              {/* Ringed while the scene is on Auto; pressing it then changes nothing. */}
              <SecondaryButton
                active={auto}
                data-testid="world-darkness-auto"
                onClick={() => {
                  if (auto) return;
                  settle(waiting, false);
                  setDarknessPreview(null);
                  send('set-darkness', { sceneId, value: null });
                }}
              >
                Auto
              </SecondaryButton>
            </div>
            <p className={NOTE}>Auto follows the time of day.</p>
          </Part>
          <div className="flex flex-col gap-1 px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2.5">
              <span id={`${ids}-lit`} className="text-xs text-text">
                Show me everything lit
              </span>
              <Switch aria-labelledby={`${ids}-lit`} checked={dmLit} onCheckedChange={(on: boolean) => setDmLit(on)} />
            </div>
            <p className={NOTE}>Your own view. Players see no change.</p>
          </div>
        </>
      )}
    </div>
  );
}
