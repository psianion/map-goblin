import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { MAP_FILE_ACCEPT } from '@dnd/core/src/shared/mapFile';
import { Button, Input, PrimaryButton, SecondaryButton, SwitchRow, cn } from '@dnd/ui';
import { FileUp, Trash2 } from '@dnd/ui/icons';
import type { SceneMeta } from '../../session/auth';
import { useSessionStore } from '../../session/store';
import { CARD, CARD_NAME, CARD_ON, CardRow, Reason, Zone, Zones } from '../../shell/dock/parts';
import { SCENE_CARDS, SCENE_ZONES } from '../../shell/dock/rules';
import { useWhenHidden } from '../../shell/dock/useWhenHidden';
import { prepareScene, switchScene, usePreparedScenes } from './prepared';
import { SceneThumb } from './SceneThumb';
import { useSceneLibrary } from './store';

/** The scene the Scenes tab has picked, for its Rename / Replace / Delete. */
const usePickedScene = create<{ id: string | null }>()(() => ({ id: null }));

/** Pick a scene to manage; the last scene's error is not this one's. */
function pickScene(id: string): void {
  if (usePickedScene.getState().id !== id) useSceneLibrary.setState({ error: null });
  usePickedScene.setState({ id });
}

/** Import file and Replace map: a button over a hidden file input. */
function FilePick({ label, testId, disabled, className, onFile }: { label: string; testId: string; disabled: boolean; className?: string; onFile: (f: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <SecondaryButton icon={FileUp} className={className} data-testid={testId} disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </SecondaryButton>
      <input
        ref={input}
        type="file"
        accept={MAP_FILE_ACCEPT}
        className="hidden"
        data-testid={`${testId}-input`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
    </>
  );
}

/** A question that takes over the picked scene's zone until it is answered. */
function Question({ testId, ask, note, children }: { testId: string; ask: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-between" data-testid={testId}>
      <div className="flex flex-col gap-1">
        <p className="line-clamp-3 text-[0.8125rem] leading-[1.125rem] break-words text-text" title={ask}>
          {ask}
        </p>
        {note && <Reason>{note}</Reason>}
      </div>
      <div className="flex gap-1.5">{children}</div>
    </div>
  );
}

/**
 * The picked scene's Rename, Replace map, visibility and Delete, in two equal columns. Keyed by
 * scene, so a half-typed name or an open question never carries over to another scene.
 */
function PickedScene({ scene }: { scene: SceneMeta }) {
  const busy = useSceneLibrary((s) => s.busy);
  const uploading = useSceneLibrary((s) => s.uploading);
  const live = useSessionStore((s) => s.session?.activeSceneId === scene.id);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** The file chosen to replace the map with, until the question is answered. */
  const [file, setFile] = useState<File | null>(null);
  const field = useId();
  const lib = useSceneLibrary.getState;
  // A question does not wait in a tab out of sight; the typed name does.
  useWhenHidden(() => {
    setConfirmDelete(false);
    setFile(null);
  });

  if (file) {
    return (
      <Question testId="scene-replace-confirm" ask={`Replace ${scene.name}'s map with ${file.name}?`} note={live ? 'Players see the new map at once.' : undefined}>
        <PrimaryButton
          data-testid="scene-replace-yes"
          disabled={busy}
          onClick={() => {
            setFile(null);
            void lib().republish(scene.id, file);
          }}
        >
          Replace
        </PrimaryButton>
        <Button variant="outline" onClick={() => setFile(null)}>
          Cancel
        </Button>
      </Question>
    );
  }
  if (confirmDelete && !live) {
    return (
      <Question testId="scene-delete-confirm" ask={`Delete ${scene.name}?`} note="Fog, tokens and notes go too.">
        <Button
          variant="destructive"
          size="default"
          data-testid="scene-delete-yes"
          onClick={() => {
            void lib().remove(scene.id);
            usePickedScene.setState({ id: null });
          }}
        >
          <Trash2 aria-hidden strokeWidth={1.75} />
          Delete it
        </Button>
        <Button variant="outline" onClick={() => setConfirmDelete(false)}>
          Cancel
        </Button>
      </Question>
    );
  }

  return (
    <div className="grid min-h-0 flex-1 grid-cols-2 gap-5" data-testid="scene-picked">
      <div className="flex min-w-0 flex-col justify-between">
        <form
          className="flex flex-col gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void lib().rename(scene.id, name);
            setName('');
          }}
        >
          <label htmlFor={field} className="text-xs leading-[0.875rem] text-text-2">
            Name
          </label>
          <div className="flex gap-1.5">
            <Input id={field} value={name} placeholder="New name" aria-label="Rename the scene" data-testid="scene-rename" onChange={(e) => setName(e.target.value)} />
            <Button type="submit" variant="outline" size="sm" disabled={busy || !name.trim()}>
              Rename
            </Button>
          </div>
          {!name.trim() && <Reason>Type a new name first.</Reason>}
        </form>
        <FilePick label={uploading === 'replace' ? 'Replacing…' : 'Replace map'} testId="scene-replace" className="self-start" disabled={busy} onFile={setFile} />
      </div>
      <div className="flex min-w-0 flex-col justify-between">
        <div>
          <SwitchRow
            label="Players can see it"
            className="min-h-6 w-full"
            checked={live || scene.visibleToPlayers}
            disabled={live}
            onCheckedChange={() => void lib().toggleVisible(scene)}
          />
          {live && <Reason>The live scene is always shown to players.</Reason>}
        </div>
        <div className="flex flex-col items-start gap-1">
          <Button variant="destructive" size="sm" data-testid="scene-delete" disabled={live} onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden strokeWidth={1.75} />
            Delete
          </Button>
          {live && <Reason>This scene is live. Switch to another first.</Reason>}
        </div>
      </div>
    </div>
  );
}

/** A scene as the table's own list names it; who sees it is known once the library has answered. */
type ListedScene = Pick<SceneMeta, 'id' | 'name' | 'mapId' | 'thumbnail'> & { visibleToPlayers?: boolean };

/** One empty list while the session is on its way, so the store never sees a fresh array per read. */
const NO_SCENES: ListedScene[] = [];

/** One scene: its picture, its name and where it stands, and Switch now and Prepare. */
function SceneCard({ scene: s }: { scene: ListedScene }) {
  const live = useSessionStore((st) => st.session?.activeSceneId === s.id);
  const isReady = usePreparedScenes((st) => st.ready[s.id] === s.mapId);
  const pending = usePreparedScenes((st) => !!st.pending[s.id]);
  const picked = usePickedScene((st) => st.id === s.id);
  return (
    <li data-testid="scene-card" data-scene-id={s.id} className={cn(CARD, 'gap-1', picked && CARD_ON)}>
      <button type="button" aria-pressed={picked} className="flex min-h-0 flex-1 flex-col gap-1 text-left" onClick={() => pickScene(s.id)}>
        <SceneThumb scene={s} className="flex min-h-0 w-full flex-1 items-center justify-center rounded-control border border-line bg-panel-2 text-sm text-text-3" />
        <span className="flex h-[1.125rem] w-full shrink-0 items-center gap-1.5">
          <span className={cn(CARD_NAME, 'min-w-0 flex-1 truncate')} title={s.name}>
            {s.name}
          </span>
          {!live && s.visibleToPlayers === false && <span className="shrink-0 text-[0.6875rem] text-text-3">Hidden</span>}
          {live && (
            <span className={cn(PILL, 'border-ink text-text')} data-testid="scene-live">
              Live
            </span>
          )}
          {!live && isReady && (
            <span className={cn(PILL, 'border-line text-text-2')} data-testid="scene-ready">
              Ready
            </span>
          )}
        </span>
      </button>
      <div className="flex h-6 shrink-0 items-center gap-1.5">
        {live ? (
          <Reason>Players are here</Reason>
        ) : (
          <>
            <PrimaryButton className="h-6 px-2.5 text-[0.6875rem]" data-testid="scene-switch" onClick={() => switchScene(s.id)}>
              Switch now
            </PrimaryButton>
            {!isReady && (
              <Button variant="outline" size="sm" disabled={pending} data-testid="scene-prepare" onClick={() => void prepareScene(s.id, s.mapId)}>
                {pending ? 'Preparing…' : 'Prepare'}
              </Button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

const PILL = 'inline-flex h-[1.125rem] shrink-0 items-center rounded-pill border px-2 text-[0.6875rem] leading-none';

/** Board 10: import a map, every scene as a card, and the picked one's settings after them. */
export function ScenesBody() {
  const library = useSceneLibrary((s) => s.scenes);
  const wire = useSessionStore((s) => s.session?.scenes ?? NO_SCENES);
  // The table's own list came with the snapshot; it stands in until the library lands.
  const scenes: readonly ListedScene[] = library.length > 0 ? library : wire;
  const loaded = useSceneLibrary((s) => s.loaded);
  const listFailed = useSceneLibrary((s) => s.listFailed);
  const busy = useSceneLibrary((s) => s.busy);
  const uploading = useSceneLibrary((s) => s.uploading);
  const error = useSceneLibrary((s) => s.error);
  const pickedId = usePickedScene((s) => s.id);
  const picked = library.find((s) => s.id === pickedId) ?? null;

  // Once there is a table and a pass to ask with, and again whenever a dropped link is back.
  const campaignId = useSessionStore((s) => s.session?.campaignId);
  const token = useSessionStore((s) => s.token);
  const reconnects = useSessionStore((s) => s.reconnects);
  useEffect(() => {
    void useSceneLibrary.getState().refresh();
  }, [campaignId, token, reconnects]);

  return (
    <Zones data-testid="scenes-body">
      <Zone label="Scenes" hint={!picked && scenes.length > 0 && 'Pick a scene to rename, replace or delete it.'} size={SCENE_ZONES.scenes}>
        <div className="flex min-h-0 flex-1 gap-2.5">
          <FilePick
            label={uploading === 'import' ? 'Importing…' : 'Import file'}
            testId="scene-import"
            className="w-[6.25rem] px-1"
            disabled={busy}
            onFile={(f) => void useSceneLibrary.getState().upload(f)}
          />
          {scenes.length === 0 && !error && !listFailed ? (
            <Reason className="mt-1">{loaded ? 'No scenes yet. Import a map file.' : 'Loading scenes…'}</Reason>
          ) : (
            <CardRow size={SCENE_CARDS.scene} data-testid="scenes-strip">
              {listFailed && (
                <li role="alert" className={cn(CARD, 'items-start justify-between')}>
                  <Reason danger>The scenes could not be loaded</Reason>
                  <Button variant="outline" size="sm" data-testid="scenes-retry" onClick={() => void useSceneLibrary.getState().refresh()}>
                    Try again
                  </Button>
                </li>
              )}
              {error && (
                <li role="alert" className={cn(CARD, 'overflow-hidden')}>
                  <Reason danger>{error}</Reason>
                </li>
              )}
              {scenes.map((s) => (
                <SceneCard key={s.id} scene={s} />
              ))}
            </CardRow>
          )}
        </div>
      </Zone>
      {picked && (
        <Zone label={picked.name} size={SCENE_ZONES.picked}>
          <PickedScene key={picked.id} scene={picked} />
        </Zone>
      )}
    </Zones>
  );
}
