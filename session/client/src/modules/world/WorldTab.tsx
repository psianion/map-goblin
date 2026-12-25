import { useEffect, useRef } from 'react';
import { useStore } from '@dnd/core/src/store/store';
import { sceneTriggersOf, worldOf, worldSkyOf, type TriggersState } from '@dnd/mechanics/triggers';
import { Button, SliderRow, SwitchRow, TimeTiles } from '@dnd/ui';
import { useModuleState, useSessionStore } from '../../session/store';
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

/** The Sky tab: the campaign's time of day, this scene's darkness, and the DM's lit view. */
export function WorldBody() {
  const triggers = useModuleState<TriggersState>('triggers');
  const state = triggers ?? { byScene: {} };
  const world = worldOf(state);
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const map = useStore((s) => s.mapSettings);
  const dmLit = useDmLit();
  const preview = useDarknessPreview();
  const stored = sceneId ? sceneTriggersOf(state, sceneId).darkness : undefined;
  // What Auto would read: the time of day with no slider on top.
  const autoDarkness = worldSkyOf(state, map, null).darkness;
  const auto = stored === undefined && preview === null;
  const darkness = preview ?? stored ?? autoDarkness;
  const waiting = useRef<Waiting | null>(null);
  // The thumb's value belongs to the scene it was dragged on: leaving the scene or the tab sends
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

  return (
    <div className="flex flex-col gap-2" data-testid="world-body">
      <TimeTiles value={world.time} onPick={(time) => time !== world.time && send('set-world', { time })} />
      {sceneId && (
        <>
          <SliderRow
            label={auto ? 'Darkness · Auto' : 'Darkness'}
            className="w-full"
            value={Math.round(darkness * 100)}
            min={0}
            max={100}
            format={(v) => (v / 100).toFixed(2)}
            onValueChange={(v) => {
              setDarknessPreview(v / 100);
              settle(waiting, false);
              waiting.current = { sceneId, value: v / 100, timer: setTimeout(() => settle(waiting, true), COMMIT_MS) };
            }}
          />
          <Button
            variant="ghost"
            size="xs"
            className="self-start"
            disabled={auto}
            data-testid="world-darkness-auto"
            onClick={() => {
              settle(waiting, false);
              setDarknessPreview(null);
              send('set-darkness', { sceneId, value: null });
            }}
          >
            Auto
          </Button>
          <SwitchRow label="Show me everything lit" className="w-full" checked={dmLit} onCheckedChange={setDmLit} />
        </>
      )}
    </div>
  );
}
