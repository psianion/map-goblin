// The session's map document, handed to the core store. A whole document (the first load, a
// scene switch, a republish, a fresh cut after a fog change) goes through `loadFromFile`, which
// rebuilds the scene. A reveal does not: the rooms it folds into the document already open go in
// layer by layer (`revealedLayers`), so the engine redraws the layers that changed and nothing
// else, and the store ends exactly where a full load of the same document would put it.
import type { SerializedMapData } from '@dnd/core/src/store/types';
import { useStore } from '@dnd/core/src/store/store';
import { revealedLayers } from '@dnd/core/src/store/slices/maps';
import { useSessionStore } from '../session/store';

/** The document the core store last took, and the scene and publish it is. */
export interface HeldDocument {
  doc: SerializedMapData;
  sceneId: string | null;
  mapId: string | null;
}

/**
 * Hand `doc` to the core store and answer what is held now. Throws whatever the engine throws on
 * a malformed document, on either path: the caller turns that into a message.
 */
export function takeMapDocument(
  held: HeldDocument | null,
  doc: SerializedMapData,
  scene: { sceneId: string; mapId: string } | null,
  splatPngs: [Blob | null, Blob | null, Blob | null],
): HeldDocument {
  const core = useStore.getState();
  // Only a document grown from the one open, for the same scene and the same publish of it.
  const sameMap = held !== null && scene !== null && held.sceneId === scene.sceneId && held.mapId === scene.mapId;
  const layers = sameMap ? revealedLayers(held.doc, doc, core.layers) : null;
  if (layers) {
    useStore.setState((state) => {
      state.layers = layers;
    });
    // The read-boundary shims `loadFromFile` runs; on a layer they already ran over they change nothing.
    useStore.getState().applyAssetNameShim();
    useStore.getState().normalizeChildGroups();
  } else {
    core.loadFromFile(doc, splatPngs);
  }
  useSessionStore.setState({ docShown: doc });
  return { doc, sceneId: scene?.sceneId ?? null, mapId: scene?.mapId ?? null };
}
