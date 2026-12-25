// Table v2: the token type editor: a library def's whole make-up, across the whole Tokens tab
// in place. Opened from the Library's "New token" (blank, starting from the values the last
// saved type used) or a tile's pencil, and from the On the map view's Edit type. Save is one
// `library-upsert`; the server carries what the edit changed onto every token already placed
// from it.

import { useRef, useState } from 'react';
import { Caption, ColourRow, InputRow, PrimaryButton, SecondaryButton, Seg, SelectRow, SwitchRow } from '@dnd/ui';
import { ChevronLeft, Trash2 } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import type { TokenDef, TokenKind, TokenSize, TokensState, Nameplate, HpVisibility } from '@dnd/mechanics/tokens';
import { useSessionStore } from '../../session/store';
import { HP_MAX } from '@dnd/mechanics/initiative';
import { AC_MAX, HP_LABEL, KIND_DISPOSITION, KIND_LABEL, LIBRARY_MAX, NAME_MAX, NAMEPLATE_LABEL, SIZE_LABEL, SPEED_MAX, numText, parseWhole, sendTokens, useNewTokenDefaults, wholeProblem } from './play';
import { showInLibrary } from './tokensTabState';
import { seatColour } from '../../shell/seatColour';
import { pickablePlayers } from '../../shell/top/roster';
import { DEFAULT_LIGHT, DEFAULT_SIGHT, mapScale, toCells } from './sight';
import { TokenArtEditor, type TokenArt } from './TokenArtEditor';
import { DISPOSITION_COLOR } from './TokenRenderer';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';

/** One empty roster while the session is on its way, so the store never sees a fresh array per read. */
const NO_PLAYERS: readonly PlayerInfo[] = [];

const options = <K extends string>(labels: Record<K, string>) =>
  (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value] }));

/** A field with its label over it, as the dock's short height wants. */
const STACKED = 'w-full grid-cols-1 gap-y-0.5';
const stop = (e: React.KeyboardEvent) => e.stopPropagation();

interface Draft {
  name: string;
  kind: TokenKind;
  imageAssetId: string | null;
  size: TokenSize;
  hpMax: string;
  ac: string;
  speed: string;
  passive: string;
  sightOn: boolean;
  /** In the map's units (feet on a 5 ft grid). */
  sightRange: string;
  darkvision: boolean;
  lightOn: boolean;
  lightRadius: string;
  lightColor: string;
  nameplate: Nameplate;
  showHp: HpVisibility;
  ownerIdentityId: string;
  /** Absent keeps the disposition ring (table lobby pass). */
  ring: string | undefined;
}

function draftOf(def: TokenDef | undefined, scaleValue: number, defaults: ReturnType<typeof useNewTokenDefaults.getState>): Draft {
  const units = (cells: number) => String(Number((cells * scaleValue).toFixed(2)));
  return {
    name: def?.name ?? '',
    kind: def?.kind ?? 'npc',
    imageAssetId: def?.imageAssetId ?? null,
    size: def?.size ?? defaults.size,
    hpMax: numText(def?.hp?.max),
    ac: numText(def?.ac),
    speed: numText(def?.speed),
    passive: numText(def?.passive),
    sightOn: !!def?.sight,
    sightRange: units((def?.sight ?? DEFAULT_SIGHT).range),
    darkvision: def?.sight?.visionMode === 'darkvision',
    lightOn: !!def?.light,
    lightRadius: units((def?.light ?? DEFAULT_LIGHT).dim),
    lightColor: (def?.light ?? DEFAULT_LIGHT).color,
    nameplate: def?.nameplate ?? defaults.nameplate,
    showHp: def?.showHp ?? defaults.showHp,
    ownerIdentityId: def?.ownerIdentityId ?? '',
    ring: def?.ring,
  };
}

function Group({ title, className, children }: { title: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={className ?? 'flex w-[150px] shrink-0 flex-col gap-1.5'}>
      <Caption>{title}</Caption>
      {children}
    </div>
  );
}

/** A field with what is wrong with it under it, on the field's own width. */
function Field({ problem, children }: { problem: string | undefined; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {children}
      {problem && (
        <p role="alert" className="w-0 min-w-full text-xs leading-tight text-danger" data-testid="token-type-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

export function TokenTypeEditor({ defId, onDone }: { defId?: string; onDone: () => void }) {
  // The one def, not the module: a token moving on the map leaves this editor alone.
  const def = useSessionStore((s) => (s.session?.modules.tokens as TokensState | undefined)?.library?.[defId ?? '']);
  const scale = mapScale(useSessionStore((s) => s.mapData));
  const players = useSessionStore((s) => s.session?.players ?? NO_PLAYERS).filter((p) => p.role === 'player');
  const [draft, setDraft] = useState<Draft>(() => draftOf(def, scale.value, useNewTokenDefaults.getState()));
  const [saving, setSaving] = useState(false);
  /** Save was pressed: from then on a missing name is said. */
  const [tried, setTried] = useState(false);
  const full = useSessionStore((s) => !defId && Object.keys((s.session?.modules.tokens as TokensState | undefined)?.library ?? {}).length >= LIBRARY_MAX);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const commitArt = useRef<(() => Promise<TokenArt>) | null>(null);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const unit = scale.unit;
  const amount = (text: string) => (text.trim() === '' ? NaN : Number(text));
  const problems = {
    name: draft.name.trim().length > NAME_MAX ? `At most ${NAME_MAX} characters` : tried && !draft.name.trim() ? 'A token type needs a name' : undefined,
    hpMax: wholeProblem(draft.hpMax, 1, HP_MAX),
    ac: wholeProblem(draft.ac, 0, AC_MAX),
    speed: wholeProblem(draft.speed, 0, SPEED_MAX),
    passive: wholeProblem(draft.passive, 0, AC_MAX),
    sightRange: draft.sightOn && !(Number.isFinite(amount(draft.sightRange)) && amount(draft.sightRange) >= 0) ? 'A number, 0 or more' : undefined,
    lightRadius: draft.lightOn && !(Number.isFinite(amount(draft.lightRadius)) && amount(draft.lightRadius) > 0) ? 'A number above 0' : undefined,
  };
  const wrong = Object.values(problems).some(Boolean);
  // The editor shows the ring the map draws today: the player's seat colour for a PC with a
  // player, else the disposition's.
  const owner = players.find((p) => p.identityId === draft.ownerIdentityId);
  const seated = draft.kind === 'pc' && !!owner;
  const disposition = def?.disposition ?? KIND_DISPOSITION[draft.kind];
  const startRing =
    draft.ring ??
    (seated ? seatColour(owner.identityId) : `#${(DISPOSITION_COLOR[disposition] ?? DISPOSITION_COLOR.neutral).toString(16).padStart(6, '0')}`);

  // A disposition ring nobody touched stays absent, so it follows the disposition.
  const ringOf = (art: TokenArt) => (!seated && draft.ring === undefined && art.ring === startRing ? undefined : art.ring);

  const send = (imageAssetId: string | null, ring: string | undefined) => {
    const name = draft.name.trim();
    const hpMax = parseWhole(draft.hpMax, 1, HP_MAX);
    const range = Number(draft.sightRange);
    const radius = Number(draft.lightRadius);
    const defaults = useNewTokenDefaults.getState();
    sendTokens('library-upsert', {
      ...(defId ? { id: defId } : { disposition }),
      name,
      kind: draft.kind,
      imageAssetId,
      size: draft.size,
      // A new pool keeps the damage the type's tokens carry; the server works that out.
      hp: hpMax === undefined ? null : { max: hpMax, ...(def?.hp ? { current: Math.min(def.hp.current, hpMax) } : {}) },
      ac: parseWhole(draft.ac, 0, AC_MAX) ?? null,
      speed: parseWhole(draft.speed, 0, SPEED_MAX) ?? null,
      passive: parseWhole(draft.passive, 0, AC_MAX) ?? null,
      sight: draft.sightOn ? { range: toCells(range, scale), angle: 360, visionMode: draft.darkvision ? 'darkvision' : 'normal' } : null,
      light: draft.lightOn
        ? (() => {
            const dim = toCells(radius, scale);
            return { dim, bright: dim / 2, color: draft.lightColor, angle: 360 };
          })()
        : null,
      nameplate: draft.nameplate,
      showHp: draft.showHp,
      ...(ring !== undefined ? { ring } : {}),
      ownerIdentityId: draft.kind === 'pc' && owner ? owner.identityId : null,
      ownerName: draft.kind === 'pc' && owner ? owner.name : null,
    });
    // The next new token starts from what was saved here.
    defaults.set({ size: draft.size, nameplate: draft.nameplate, showHp: draft.showHp });
    if (!defId) showInLibrary({ id: 'new', name, kind: draft.kind, imageAssetId: null, size: draft.size, disposition, sight: null, light: null });
    onDone();
  };

  // The player a saved character belongs to, by their seat's name, else the name the character keeps.
  const playedBy =
    def?.kind === 'pc' && def.ownerIdentityId
      ? (players.find((p) => p.identityId === def.ownerIdentityId)?.name ?? def.ownerName ?? 'A player')
      : null;

  /** Removes the type from the library. Tokens already placed from it stay on the map as they are. */
  const remove = () => {
    if (!defId) return;
    sendTokens('library-delete', { id: defId });
    onDone();
  };

  /** Save: whatever is open in the picture editor goes up first, then one upsert. */
  const save = () => {
    setTried(true);
    if (!draft.name.trim() || wrong || full) return;
    const pending = commitArt.current;
    if (!pending) return send(draft.imageAssetId, draft.ring);
    setSaving(true);
    pending()
      .then((art) => send(art.imageAssetId, ringOf(art)))
      .catch((err) => {
        notify.error(err instanceof Error ? err.message : 'That picture could not be saved.');
        setSaving(false);
      });
  };

  return (
    // `data-form`: a digit typed with focus anywhere in the editor is the editor's, never the dock's.
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5" data-testid="token-type-editor" data-form>
      {confirmDelete && def ? (
        <div className="flex shrink-0 items-center gap-1.5" data-testid="token-type-delete-confirm">
          <p className="min-w-0 flex-1 text-xs text-text-2">
            Delete {def.name}?
            {playedBy && ` ${playedBy} plays this character: the D&D Beyond link and rejoin-by-name are lost.`} Tokens already on the
            map stay there.
          </p>
          <SecondaryButton data-testid="token-type-delete-keep" onClick={() => setConfirmDelete(false)}>
            Keep
          </SecondaryButton>
          <SecondaryButton className="text-danger" data-testid="token-type-delete-confirm-yes" onClick={remove}>
            Delete
          </SecondaryButton>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-2">
          <SecondaryButton icon={ChevronLeft} data-testid="token-type-back" onClick={onDone}>
            Back
          </SecondaryButton>
          <span className="truncate text-[13px] font-medium text-text">{def ? def.name : 'New token'}</span>
          <span className="truncate text-xs text-text-3">
            {full
              ? `The library holds ${LIBRARY_MAX} token types, the most it can. Delete one first.`
              : def
                ? `${KIND_LABEL[def.kind ?? 'npc']} type`
                : 'Starts from the values you used last time'}
          </span>
          <span className="ml-auto" />
          {def && (
            <SecondaryButton icon={Trash2} className="text-danger" data-testid="token-type-delete" onClick={() => setConfirmDelete(true)}>
              Delete type
            </SecondaryButton>
          )}
          {wrong && <span className="shrink-0 text-xs text-danger">Fix the marked fields to save.</span>}
          <PrimaryButton disabled={saving || wrong || full} data-testid="token-type-save" onClick={save}>
            {saving ? 'Saving…' : 'Save'}
          </PrimaryButton>
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-y-auto">
        <TokenArtEditor
          layout="row"
          bare
          name={draft.name || '?'}
          imageAssetId={draft.imageAssetId}
          ring={draft.ring}
          defaultRing={startRing}
          commitRef={commitArt}
          onSave={() => {}}
        >
          <Group title="Who">
            <Field problem={problems.name}>
              <InputRow label="Name" className={STACKED} value={draft.name} maxLength={NAME_MAX} aria-invalid={!!problems.name} placeholder="Goblin" data-testid="token-type-name" onChange={(e) => set({ name: e.target.value })} onKeyDown={stop} />
            </Field>
            <Seg
              aria-label="Kind"
              className="self-start"
              value={draft.kind}
              onValueChange={(v) => set({ kind: v as TokenKind })}
              options={(Object.keys(KIND_LABEL) as TokenKind[]).map((k) => ({ value: k, label: KIND_LABEL[k], testId: `token-type-kind-${k}` }))}
            />
            {draft.kind === 'pc' && (
              <SelectRow
                label="Player"
                className={STACKED}
                value={draft.ownerIdentityId || 'none'}
                options={[{ value: 'none', label: 'Nobody yet' }, ...pickablePlayers(players, draft.ownerIdentityId).map((p) => ({ value: p.identityId, label: p.name }))]}
                onValueChange={(v) => set({ ownerIdentityId: v === 'none' ? '' : v })}
              />
            )}
            <SelectRow label="Size" className={STACKED} value={draft.size} options={options(SIZE_LABEL)} onValueChange={(v) => set({ size: v as TokenSize })} />
          </Group>
          <Group title="Stats" className="flex shrink-0 flex-col gap-1.5">
            <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
              <Field problem={problems.hpMax}>
                <InputRow label="HP max" className={STACKED} inputMode="numeric" value={draft.hpMax} aria-invalid={!!problems.hpMax} data-testid="token-type-hp" onChange={(e) => set({ hpMax: e.target.value })} onKeyDown={stop} />
              </Field>
              <Field problem={problems.ac}>
                <InputRow label="AC" className={STACKED} inputMode="numeric" value={draft.ac} aria-invalid={!!problems.ac} data-testid="token-type-ac" onChange={(e) => set({ ac: e.target.value })} onKeyDown={stop} />
              </Field>
              <Field problem={problems.speed}>
                <InputRow label="Speed" className={STACKED} inputMode="numeric" value={draft.speed} aria-invalid={!!problems.speed} data-testid="token-type-speed" onChange={(e) => set({ speed: e.target.value })} onKeyDown={stop} />
              </Field>
              <Field problem={problems.passive}>
                <InputRow label="Passive" className={STACKED} inputMode="numeric" value={draft.passive} aria-invalid={!!problems.passive} data-testid="token-type-passive" onChange={(e) => set({ passive: e.target.value })} onKeyDown={stop} />
              </Field>
            </div>
          </Group>
          <Group title="Vision and light" className="flex w-[200px] shrink-0 flex-col gap-0.5">
            <SwitchRow label="Sees" className="w-full" checked={draft.sightOn} onCheckedChange={(sightOn) => set({ sightOn })} />
            {draft.sightOn && (
              <>
                <Field problem={problems.sightRange}>
                  <InputRow label={`Sight range (${unit})`} className="w-full" inputMode="decimal" value={draft.sightRange} aria-invalid={!!problems.sightRange} onChange={(e) => set({ sightRange: e.target.value })} onKeyDown={stop} />
                </Field>
                <SwitchRow label="Darkvision" className="w-full" checked={draft.darkvision} onCheckedChange={(darkvision) => set({ darkvision })} />
              </>
            )}
            <SwitchRow label="Carries a light" className="w-full" checked={draft.lightOn} onCheckedChange={(lightOn) => set({ lightOn })} />
            {draft.lightOn && (
              <>
                <Field problem={problems.lightRadius}>
                  <InputRow label={`Radius (${unit})`} className="w-full" inputMode="decimal" value={draft.lightRadius} aria-invalid={!!problems.lightRadius} onChange={(e) => set({ lightRadius: e.target.value })} onKeyDown={stop} />
                </Field>
                <ColourRow label="Colour" className="w-full" value={draft.lightColor} onValueChange={(lightColor) => set({ lightColor })} />
              </>
            )}
          </Group>
          <Group title="On the map">
            <SelectRow label="Nameplate" className={STACKED} value={draft.nameplate} options={options(NAMEPLATE_LABEL)} onValueChange={(v) => set({ nameplate: v as Nameplate })} />
            <SelectRow label="HP bar" className={STACKED} value={draft.showHp} options={options(HP_LABEL)} onValueChange={(v) => set({ showHp: v as HpVisibility })} />
          </Group>
        </TokenArtEditor>
      </div>
    </div>
  );
}
