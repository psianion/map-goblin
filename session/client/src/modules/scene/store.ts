import { create } from 'zustand';
import { PROTOCOL_VERSION } from '@dnd/core/src/shared/protocol';
import {
  UNREACHABLE,
  deleteScene,
  listScenes,
  patchScene,
  publishScene,
  reorderScenes,
  uploadMapFile,
  type SceneMeta,
} from '../../session/auth';
import { readMapFile } from '../../session/mapFile';
import { useSessionStore } from '../../session/store';

/**
 * #47 — the wire snapshot's `scenes` (`session.scenes`) is deliberately thin (`{id, name}`,
 * filtered to what players may see — D5). The DM's own management view needs the full
 * library — sort order, visibility, which map backs each scene — so this store keeps its
 * own copy fetched over REST (`listScenes`) and refetches after anything that changes it.
 * D6's activation itself is still the `scenes:activate` command over the wire, unchanged.
 *
 * A zustand store rather than component state: `ScenePanel` (body) and `SceneFooter` are
 * siblings under `Popover`, not parent/child (M3 shell), so the busy/error/upload state the
 * footer needs has nowhere else to live — the same reason `useDoorSelection` and
 * `useEncounterPick` exist.
 */
interface SceneLibrary {
  scenes: SceneMeta[];
  /** The table has answered with the list at least once, so an empty one means there are none. */
  loaded: boolean;
  /** The last load failed or went unanswered; the scenes known before it stay. */
  listFailed: boolean;
  busy: boolean;
  /** The map upload under way, for the button that says so. */
  uploading: 'import' | 'replace' | null;
  /** What went wrong last, as a sentence; gone once an action succeeds or another scene is picked. */
  error: string | null;
  refresh: () => Promise<void>;
  upload: (file: File) => Promise<void>;
  republish: (sceneId: string, file: File) => Promise<void>;
  rename: (sceneId: string, name: string) => Promise<void>;
  toggleVisible: (scene: SceneMeta) => Promise<void>;
  move: (index: number, by: -1 | 1) => Promise<void>;
  remove: (sceneId: string) => Promise<void>;
}

/** Each action's failure, as the DM reads it. */
const FAILED = {
  import: 'That map could not be imported.',
  replace: 'The map could not be replaced.',
  rename: 'The scene could not be renamed.',
  visible: 'Who sees the scene could not be changed.',
  move: 'The scenes could not be put in that order.',
  remove: 'The scene could not be deleted.',
} as const;
type Doing = keyof typeof FAILED;

/** What failed and what to do about it, never the exception's own text. */
export function sceneError(doing: Doing, e: unknown): string {
  const said = e instanceof Error ? e.message : '';
  if (said === UNREACHABLE) return `${FAILED[doing]} The table did not answer. Check your connection and try again.`;
  if (doing === 'import' || doing === 'replace') {
    if (/too large/i.test(said)) return `${FAILED[doing]} The file is over the 20 MB limit.`;
    return `${FAILED[doing]} Check that the file is a map saved from the editor, then try again.`;
  }
  return `${FAILED[doing]} Try again in a moment.`;
}

/** A load with no answer by now is said to have failed; an answer that still comes is taken. */
export const LIST_WAIT_MS = 10_000;

/** The newest load: an answer to an older one is out of date. */
let loads = 0;

export const useSceneLibrary = create<SceneLibrary>()((set, get) => ({
  scenes: [],
  loaded: false,
  listFailed: false,
  busy: false,
  uploading: null,
  error: null,

  refresh: async () => {
    const { session, token } = useSessionStore.getState();
    if (!session || !token) return;
    const load = ++loads;
    set({ listFailed: false });
    await new Promise<void>((done) => {
      const failed = (why: unknown): void => {
        console.warn('[scenes] list failed', why);
        if (load === loads) set({ listFailed: true });
        done();
      };
      const timer = setTimeout(() => failed('no answer'), LIST_WAIT_MS);
      listScenes(session.campaignId, token)
        .then(({ scenes }) => {
          if (load === loads) set({ scenes, loaded: true, listFailed: false, error: null });
          done();
        }, failed)
        .finally(() => clearTimeout(timer));
    });
  },

  upload: (file) =>
    run('import', async () => {
      const { session, token, client } = useSessionStore.getState();
      if (!token || !session) return;
      // The editor's own save is gzipped (`readMapFile`); a testdata fixture is plain JSON.
      await uploadMapFile(session.campaignId, token, await readMapFile(file));
      // D6: the wire's own scene list only travels inside a snapshot, and `join` is what
      // asks for one — re-sending it is the refetch for the WS-driven parts of the table
      // (fog's map picker, the player-facing list). `refresh()` is the matching refetch for
      // this store's own REST-backed copy.
      client?.send({ type: 'join', protocolVersion: PROTOCOL_VERSION, patches: true });
    }),

  republish: (sceneId, file) =>
    run('replace', async () => {
      const { token, client } = useSessionStore.getState();
      if (!token) return;
      await publishScene(sceneId, token, await readMapFile(file));
      client?.send({ type: 'join', protocolVersion: PROTOCOL_VERSION, patches: true });
    }),

  rename: (sceneId, name) =>
    run('rename', async () => {
      const { token } = useSessionStore.getState();
      const trimmed = name.trim();
      if (!token || !trimmed) return;
      await patchScene(sceneId, token, { name: trimmed });
    }),

  toggleVisible: (scene) =>
    run('visible', async () => {
      const { token } = useSessionStore.getState();
      if (!token) return;
      await patchScene(scene.id, token, { visibleToPlayers: !scene.visibleToPlayers });
    }),

  move: (index, by) =>
    run('move', async () => {
      const { session, token } = useSessionStore.getState();
      if (!token || !session) return;
      const order = get().scenes.map((s) => s.id);
      const target = index + by;
      if (target < 0 || target >= order.length) return;
      [order[index], order[target]] = [order[target]!, order[index]!];
      await reorderScenes(session.campaignId, token, order);
    }),

  remove: (sceneId) =>
    run('remove', async () => {
      const { token } = useSessionStore.getState();
      if (!token) return;
      // No `window.confirm` here — the row's own `⋯` menu is the confirm gate now
      // (M3 §Scene): by the time this fires, the menu has already flipped to "Delete
      // <name>?" and been clicked a second time.
      await deleteScene(sceneId, token);
    }),
}));

/** Every mutating call is the same three lines around the request that differs. */
function run(doing: Doing, action: () => Promise<void>): Promise<void> {
  useSceneLibrary.setState({ busy: true, uploading: doing === 'import' || doing === 'replace' ? doing : null, error: null });
  return action()
    .then(() => useSceneLibrary.getState().refresh())
    .catch((e: unknown) => fail(doing, e))
    .finally(() => useSceneLibrary.setState({ busy: false, uploading: null }));
}

function fail(doing: Doing, e: unknown): void {
  console.warn(`[scenes] ${doing} failed`, e);
  useSceneLibrary.setState({ error: sceneError(doing, e) });
}
