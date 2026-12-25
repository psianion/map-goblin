import { useEffect, useRef } from 'react';
import type { LightChild } from '@dnd/core/src/shared/types';
import { useStore } from '@dnd/core/src/store/store';
import type { LightEdit } from '@dnd/mechanics/triggers';
import { useSessionStore } from '../../session/store';
import { patchLightLocal, sendSwitch, switchIdsOf } from './lights';

const send = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('triggers', action, payload);

/** A slider's value goes to the table this long after the hand stops. */
const COMMIT_MS = 250;

export type LightCommit = (patch: LightEdit, now?: boolean) => void;

/**
 * On or off for a light and its group: the light card's switch and the Map tab's tile. A darkness
 * source is not one of the table's lights to switch (`set-lights` refuses it): its own edit.
 */
export function switchLightOn(light: LightChild, commit: LightCommit, visible: boolean): void {
  if (light.darkness) commit({ visible }, true);
  else sendSwitch(switchIdsOf(useStore.getState().layers, [light.id]), visible);
}

/** Commits a light patch once the dial settles; the light is patched locally as it moves. */
export function useLightCommit(lightId: string | null): LightCommit {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<LightEdit>({});
  useEffect(() => () => clearTimeout(timer.current), []);
  return (patch, now = false) => {
    if (!lightId) return;
    patchLightLocal(lightId, patch);
    pending.current = { ...pending.current, ...patch };
    clearTimeout(timer.current);
    const flush = (): void => {
      send('set-light', { lightId, patch: pending.current });
      pending.current = {};
    };
    if (now) flush();
    else timer.current = setTimeout(flush, COMMIT_MS);
  };
}

