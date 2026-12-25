import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { MAP_FILE_ACCEPT } from '@dnd/core/src/shared/mapFile';
import { Button, Caption, Input, PrimaryButton, SwitchRow, cn } from '@dnd/ui';
import type { SceneMeta } from '../../session/auth';
import { useSessionStore } from '../../session/store';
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

function FilePick({ label, testId, disabled, onFile }: { label: string; testId: string; disabled: boolean; onFile: (f: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant="outline" size="sm" data-testid={testId} disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </Button>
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

/**
 * The picked scene's Rename, Replace map, visibility and Delete. Keyed by scene, so a half-typed
 * name or an open question never carries over to another scene.
 */
function PickedScene({ scene }: { scene: SceneMeta }) {
  const busy = useSceneLibrary((s) => s.busy);
  const uploading = useSceneLibrary((s) => s.uploading);
  const live = useSessionStore((s) => s.session?.activeSceneId === scene.id);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** The file chosen to replace the map with, until the question is answered. */
  const [file, setFile] = useState<File | null>(null);
  const lib = useSceneLibrary.getState;

  if (file) {
    return (
      <div className="flex flex-col gap-2" data-testid="scene-replace-confirm">
        <p className="text-xs break-words text-text">
          Replace {scene.name}'s map with {file.name}?
        </p>
        {live && <p className="text-xs text-text-2">Players see the new map at once.</p>}
        <div className="flex gap-1">
          <PrimaryButton
            className="h-6 px-2.5 text-xs"
            data-testid="scene-replace-yes"
            disabled={busy}
            onClick={() => {
              setFile(null);
              void lib().republish(scene.id, file);
            }}
          >
            Replace
          </PrimaryButton>
          <Button variant="ghost" size="sm" onClick={() => setFile(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="scene-picked">
      <Caption>{scene.name}</Caption>
      <form
        className="flex gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void lib().rename(scene.id, name);
          setName('');
        }}
      >
        <Input value={name} placeholder="New name" aria-label="Rename the scene" data-testid="scene-rename" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="outline" size="sm" disabled={busy || !name.trim()}>
          Rename
        </Button>
      </form>
      <div className="flex gap-1">
        <FilePick label={uploading === 'replace' ? 'Replacing…' : 'Replace map'} testId="scene-replace" disabled={busy} onFile={setFile} />
      </div>
      <SwitchRow
        label="Players can see it"
        className="w-full"
        checked={live || scene.visibleToPlayers}
        disabled={live}
        onCheckedChange={() => void lib().toggleVisible(scene)}
      />
      {live && <p className="text-xs text-text-3">The live scene is always shown to players.</p>}
      {confirmDelete && !live ? (
        <div className="flex flex-col gap-1" data-testid="scene-delete-confirm">
          <p className="text-xs text-text-2">Fog, tokens and notes go too.</p>
          <div className="flex gap-1">
            <Button
              variant="destructive"
              size="sm"
              data-testid="scene-delete-yes"
              onClick={() => {
                void lib().remove(scene.id);
                usePickedScene.setState({ id: null });
              }}
            >
              Delete {scene.name}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="destructive" size="sm" className="self-start" data-testid="scene-delete" disabled={live} onClick={() => setConfirmDelete(true)}>
          Delete
        </Button>
      )}
      {live && <p className="text-xs text-text-3">This scene is live. Switch to another scene first.</p>}
    </div>
  );
}

/** Board 19, left: import a map, and the picked scene's Rename, Replace, visibility and Delete. */
export function ScenesBody() {
  const scenes = useSceneLibrary((s) => s.scenes);
  const busy = useSceneLibrary((s) => s.busy);
  const uploading = useSceneLibrary((s) => s.uploading);
  const error = useSceneLibrary((s) => s.error);
  const pickedId = usePickedScene((s) => s.id);
  const picked = scenes.find((s) => s.id === pickedId) ?? null;

  useEffect(() => {
    void useSceneLibrary.getState().refresh();
  }, []);

  return (
    <div className="flex flex-col gap-2" data-testid="scenes-body">
      <div className="flex gap-1">
        <FilePick
          label={uploading === 'import' ? 'Importing…' : 'Import file'}
          testId="scene-import"
          disabled={busy}
          onFile={(f) => void useSceneLibrary.getState().upload(f)}
        />
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {picked ? (
        <PickedScene key={picked.id} scene={picked} />
      ) : (
        <p className="text-xs text-text-3">Pick a scene to rename, replace or delete it.</p>
      )}
    </div>
  );
}

/** Board 19, right: every scene, Live or Ready, with Switch now and Prepare. */
export function ScenesStrip() {
  const library = useSceneLibrary((s) => s.scenes);
  const activeId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const ready = usePreparedScenes((s) => s.ready);
  const pending = usePreparedScenes((s) => s.pending);
  const pickedId = usePickedScene((s) => s.id);
  if (library.length === 0) return <p className="text-xs text-text-3">No scenes yet. Import a map file.</p>;
  return (
    <ul className="flex gap-2" data-testid="scenes-strip">
      {library.map((s) => {
        const live = s.id === activeId;
        const isReady = ready[s.id] === s.mapId;
        return (
          <li
            key={s.id}
            data-testid="scene-card"
            data-scene-id={s.id}
            className={cn('flex w-40 shrink-0 flex-col gap-1 rounded-control border border-line p-1.5', pickedId === s.id && 'ring-1 ring-inset ring-ink')}
          >
            <button type="button" className="flex flex-col gap-1 text-left" onClick={() => pickScene(s.id)}>
              <SceneThumb scene={s} className="flex h-14 items-center justify-center rounded-key border border-line bg-panel-2 text-sm text-text-3" />
              <span className="truncate text-xs text-text">{s.name}</span>
            </button>
            <div className="flex flex-wrap items-center gap-1">
              {live && (
                <span className="rounded-pill border border-ink px-2 text-xs text-text" data-testid="scene-live">
                  Live
                </span>
              )}
              {!live && isReady && (
                <span className="rounded-pill border border-line px-2 text-xs text-text-2" data-testid="scene-ready">
                  Ready
                </span>
              )}
              {!live && !s.visibleToPlayers && <span className="text-xs text-text-3">Hidden</span>}
            </div>
            {!live && (
              <div className="flex gap-1">
                <PrimaryButton className="h-6 px-2 text-xs" data-testid="scene-switch" onClick={() => switchScene(s.id)}>
                  Switch now
                </PrimaryButton>
                {!isReady && (
                  <Button variant="outline" size="xs" disabled={!!pending[s.id]} data-testid="scene-prepare" onClick={() => void prepareScene(s.id, s.mapId)}>
                    Prepare
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
