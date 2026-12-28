import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOUND_INITIAL, type PlacedSound, type SoundState, type TableShot } from '@dnd/mechanics/sound';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import type { TriggerLogEntry } from '@dnd/mechanics/triggers';
import { useSessionStore } from '../../session/store';

// Count every reach field worked out, without changing what it returns.
const counted = vi.hoisted(() => ({ reach: 0 }));
vi.mock('@dnd/core/src/shared/hearing', async (importOriginal) => {
  const real = await importOriginal<typeof import('@dnd/core/src/shared/hearing')>();
  return {
    ...real,
    reach: (...args: Parameters<typeof real.reach>) => {
      counted.reach += 1;
      return real.reach(...args);
    },
  };
});

const { setReplaySound, setReplaying } = await import('../../replay/replaying');
const { mixer } = await import('./mixer');
const { newCues, startSoundDirector } = await import('./director');

const ME = { identityId: 'p1', role: 'player' as const, name: 'Kit' };
const fire: PlacedSound = { id: 's1', soundId: 'fireplace', x: 5.5, y: 5.5, volume: 0.8, range: 6, throughWalls: false, on: true };
const token = (x: number) => ({ t1: { id: 't1', defId: null, kind: 'pc', ownerId: 'p1', name: 'Kit', x, y: 5.5, size: 'medium' } });

function seat(x: number, log: TriggerLogEntry[] = []) {
  useSessionStore.setState({
    you: ME,
    loadedScene: { sceneId: 'sc1', mapId: 'm1' },
    session: {
      activeSceneId: 'sc1',
      scenes: [{ id: 'sc1', mapId: 'm1', name: 'Cellar' }],
      players: [],
      modules: {
        table: { ...TABLE_INITIAL },
        sound: { ...SOUND_INITIAL, byScene: { sc1: [fire] } },
        tokens: { byScene: { sc1: token(x) }, library: {} },
        triggers: { byScene: { sc1: { fired: {}, armed: {}, disabled: {}, lightOverrides: {}, log } } },
      },
    },
  } as never);
}

describe('sound director', () => {
  let stop: () => void;
  let applied: ReturnType<typeof vi.spyOn>;
  let once: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    counted.reach = 0;
    applied = vi.spyOn(mixer, 'apply');
    once = vi.spyOn(mixer, 'playOnce').mockImplementation(() => undefined);
    seat(6.5);
    stop = startSoundDirector();
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  const gainNow = () => {
    const specs = applied.mock.lastCall![0] as { key: string; gain: number }[];
    return specs.find((v) => v.key === 'placed:s1')?.gain ?? 0;
  };

  it('works out a reach field once, and never again as the token walks', () => {
    expect(counted.reach).toBe(1);
    const gains = [gainNow()];
    for (const x of [7.5, 8.5, 9.5, 10.5]) {
      seat(x);
      gains.push(gainNow());
    }
    expect(counted.reach).toBe(1);
    expect(gains).toEqual([...gains].sort((a, b) => b - a));
    expect(gains[0]).toBeGreaterThan(gains[4]!);
  });

  it('works the field out again when the sound moves', () => {
    useSessionStore.setState((s) => ({
      session: { ...s.session!, modules: { ...s.session!.modules, sound: { ...SOUND_INITIAL, byScene: { sc1: [{ ...fire, x: 4.5 }] } } } },
    }));
    expect(counted.reach).toBe(2);
  });

  it('plays a new trap sound once, and none of the lines already there', () => {
    const old: TriggerLogEntry = { id: 'old', at: 0, kind: 'sound', text: '', toPlayers: true, sound: { soundId: 'click', volume: 1 } };
    stop();
    seat(6.5, [old]);
    stop = startSoundDirector();
    expect(once).not.toHaveBeenCalled();
    const fresh: TriggerLogEntry = { ...old, id: 'new', sound: { soundId: 'click', volume: 0.5 } };
    seat(6.5, [old, fresh]);
    seat(7.5, [old, fresh]);
    expect(once).toHaveBeenCalledTimes(1);
    expect(once).toHaveBeenCalledWith('click', 0.5, false);
  });
});

describe('a replay', () => {
  const cue = (id: string): TriggerLogEntry => ({ id, at: 0, kind: 'sound', text: '', toPlayers: true, sound: { soundId: 'click', volume: 1 } });
  let stop: () => void;
  let applied: ReturnType<typeof vi.spyOn>;
  let once: ReturnType<typeof vi.spyOn>;
  let seeks = 0;
  beforeEach(() => {
    applied = vi.spyOn(mixer, 'apply');
    once = vi.spyOn(mixer, 'playOnce').mockImplementation(() => undefined);
    seat(6.5, [cue('a')]);
    setReplaying(true);
    stop = startSoundDirector();
  });
  afterEach(() => {
    stop();
    setReplaying(false);
    vi.restoreAllMocks();
  });
  const voices = () => (applied.mock.lastCall![0] as unknown[]).length;
  /** What the player does around a jump. */
  const jump = (log: TriggerLogEntry[]) => {
    setReplaySound({ cues: false });
    seat(6.5, log);
    setReplaySound({ seeks: ++seeks });
    setReplaySound({ cues: true });
  };

  it('is silent while it stands still, and heard while it plays', () => {
    expect(voices()).toBe(0);
    setReplaySound({ paused: false, cues: true });
    expect(voices()).toBeGreaterThan(0);
    setReplaySound({ paused: true, cues: false });
    expect(voices()).toBe(0);
  });

  it('plays a cue as its row is played, none that a jump brings, and again after a jump back', () => {
    setReplaySound({ paused: false, cues: true });
    expect(once).not.toHaveBeenCalled();
    seat(6.5, [cue('a'), cue('b')]);
    expect(once).toHaveBeenCalledTimes(1);
    jump([cue('a'), cue('b'), cue('c'), cue('d')]);
    expect(once).toHaveBeenCalledTimes(1);
    jump([cue('a')]);
    seat(6.5, [cue('a'), cue('b')]);
    expect(once).toHaveBeenCalledTimes(2);
  });

  it('plays none at 4×, nor later the ones it passed', () => {
    setReplaySound({ paused: false, cues: false });
    seat(6.5, [cue('a'), cue('b')]);
    setReplaySound({ cues: true });
    expect(once).not.toHaveBeenCalled();
  });
});

describe('what the whole table hears', () => {
  const shot = (id: string): TableShot => ({ id, soundId: 'woman-scream', volume: 0.8, at: 0 });
  const WHISPERS = { id: 'w', soundId: 'ghost-whispers', volume: 0.5 };
  let stop: () => void = () => {};
  let running: ReturnType<typeof vi.spyOn>;
  let applied: ReturnType<typeof vi.spyOn>;
  let once: ReturnType<typeof vi.spyOn>;
  let cut: ReturnType<typeof vi.spyOn>;
  let ask: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    applied = vi.spyOn(mixer, 'apply');
    once = vi.spyOn(mixer, 'playShot').mockImplementation(() => undefined);
    cut = vi.spyOn(mixer, 'cutShots').mockImplementation(() => undefined);
    ask = vi.spyOn(mixer, 'askForPress').mockImplementation(() => undefined);
    running = vi.spyOn(mixer, 'running').mockReturnValue(true);
    seat(6.5);
  });
  afterEach(() => {
    stop();
    setReplaying(false);
    useSessionStore.setState({ sessionEnded: false });
    vi.restoreAllMocks();
  });

  /** The table's session with these sounds. */
  const withSound = (over: Partial<SoundState>, started = true) => {
    const session = useSessionStore.getState().session!;
    return { ...session, modules: { ...session.modules, table: { ...TABLE_INITIAL, started }, sound: { ...SOUND_INITIAL, ...over } } };
  };
  /** A write by the DM reaching this seat. */
  const update = (over: Partial<SoundState>, started = true) => useSessionStore.setState({ session: withSound(over, started) } as never);
  /** A whole snapshot: a join or a reconnect. */
  const snapshot = (over: Partial<SoundState>) =>
    useSessionStore.getState().applyServerMessage({ type: 'session-state', state: withSound(over), you: ME } as never);
  const loopNow = () => (applied.mock.lastCall![0] as { key: string }[]).some((v) => v.key === 'loop:w');

  it('plays a fired shot exactly once, at its volume, and the same sound fired again', () => {
    stop = startSoundDirector();
    update({ shots: [shot('a')] });
    expect(once.mock.calls).toEqual([['woman-scream', 0.8]]);
    seat(7.5);
    update({ shots: [shot('a')] });
    update({ shots: [shot('a')], loops: [WHISPERS] });
    expect(once).toHaveBeenCalledTimes(1);
    update({ shots: [shot('a'), shot('b')] });
    expect(once).toHaveBeenCalledTimes(2);
  });

  it('plays none that a join or a reconnect brings, and the next one fired after it', () => {
    snapshot({ shots: [shot('a')] });
    stop = startSoundDirector();
    expect(once).not.toHaveBeenCalled();
    snapshot({ shots: [shot('a'), shot('b')] });
    expect(once).not.toHaveBeenCalled();
    update({ shots: [shot('a'), shot('b'), shot('c')] });
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('drops a shot, and does not keep it, while the browser waits for a press or table sound is off', () => {
    stop = startSoundDirector();
    running.mockReturnValue(false);
    update({ shots: [shot('a')] });
    running.mockReturnValue(true);
    update({ on: false, shots: [shot('a'), shot('b')] });
    update({ shots: [shot('a'), shot('b')] });
    expect(once).not.toHaveBeenCalled();
  });

  it('asks a seat whose browser waits for a press for one when a shot arrives, and no other seat', () => {
    stop = startSoundDirector();
    update({ shots: [shot('a')] });
    expect(ask).not.toHaveBeenCalled();
    running.mockReturnValue(false);
    update({ shots: [shot('a')], loops: [WHISPERS] });
    expect(ask).not.toHaveBeenCalled();
    update({ shots: [shot('a'), shot('b')] });
    expect(ask).toHaveBeenCalledTimes(1);
    update({ on: false, shots: [shot('a'), shot('b'), shot('c')] });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('sounds in the lobby at once, and goes on as it was when the table starts', () => {
    update({}, false);
    stop = startSoundDirector();
    update({ loops: [WHISPERS], shots: [shot('a')] }, false);
    expect(loopNow()).toBe(true);
    expect(once).toHaveBeenCalledTimes(1);
    update({ loops: [WHISPERS], shots: [shot('a')] });
    expect(loopNow()).toBe(true);
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('cuts the shots still sounding when everything is stopped, once, and not as the list rolls on', () => {
    stop = startSoundDirector();
    update({ shots: [shot('a')] });
    update({ shots: [shot('b')] });
    expect(cut).not.toHaveBeenCalled();
    update({ shots: [] });
    update({ shots: [], loops: [WHISPERS] });
    expect(cut).toHaveBeenCalledTimes(1);
  });

  it('stops the loops of a table that has ended, and leaves the music as it is', () => {
    update({ loops: [WHISPERS] });
    stop = startSoundDirector();
    expect(loopNow()).toBe(true);
    useSessionStore.setState({ sessionEnded: true });
    expect(loopNow()).toBe(false);
    expect((applied.mock.lastCall![0] as { key: string }[]).some((v) => v.key.startsWith('music:'))).toBe(true);
    update({ loops: [WHISPERS], shots: [shot('a')] });
    expect(once).not.toHaveBeenCalled();
  });

  it('in a replay plays a shot as its row is played, none a jump brings, and none at 4×', () => {
    setReplaying(true);
    stop = startSoundDirector();
    let seeks = 0;
    const jump = (shots: TableShot[]) => {
      setReplaySound({ cues: false });
      update({ shots });
      setReplaySound({ seeks: ++seeks });
      setReplaySound({ cues: true });
    };
    update({ shots: [shot('a')] });
    setReplaySound({ paused: false, cues: true });
    expect(once).not.toHaveBeenCalled();
    update({ shots: [shot('a'), shot('b')] });
    expect(once).toHaveBeenCalledTimes(1);
    jump([shot('a'), shot('b'), shot('c')]);
    jump([shot('a')]);
    expect(once).toHaveBeenCalledTimes(1);
    update({ shots: [shot('a'), shot('b')] });
    expect(once).toHaveBeenCalledTimes(2);
    setReplaySound({ cues: false });
    update({ shots: [shot('a'), shot('b'), shot('c')] });
    setReplaySound({ cues: true });
    expect(once).toHaveBeenCalledTimes(2);
  });
});

describe('newCues', () => {
  it('picks only unseen lines that carry a sound', () => {
    const seen = new Set<string>();
    const log: TriggerLogEntry[] = [
      { id: 'a', at: 0, kind: 'show-text', text: 'Creak', toPlayers: true },
      { id: 'b', at: 0, kind: 'sound', text: '', toPlayers: true, sound: { soundId: 'click', volume: 1 } },
    ];
    expect(newCues(log, seen).map((e) => e.id)).toEqual(['b']);
    expect(newCues(log, seen)).toEqual([]);
  });
});
