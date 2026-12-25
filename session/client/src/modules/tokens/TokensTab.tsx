// Table v2: the DM dock's Tokens tab, across the whole dock in three views. Party: a card per
// player seat, to hand a character over, edit its token and put it on the map. Library: the
// token types with filter chips and search; drag a tile onto the map to place it (Alt places it
// hidden), click it to arm click-to-place, its pencil opens the type editor. On the map: every
// token on the live scene; the picked tile is the selected token, its settings beside it.
// Picking a card or tile opens its settings in place, the picked one staying put as the shared
// element of a view transition (a plain swap where the browser has none, or asks for less motion).

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  Caption,
  Chip,
  IconKeyButton,
  Input,
  PrimaryButton,
  SecondaryButton,
  Seg,
  SelectRow,
  SwitchRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@dnd/ui';
import { ChevronLeft, Eye, EyeOff, Lock, MapPin, MapPinPlus, Pencil, Plus, SquareDashed, Trash2, Users } from '@dnd/ui/icons';
import { useStore } from '@dnd/core/src/store/store';
import { tokenLevelId } from '@dnd/core/src/shared/visionGate';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { TableState } from '@dnd/mechanics/table';
import { besideParty, type HpVisibility, type Nameplate, type Token, type TokenDef, type TokensState } from '@dnd/mechanics/tokens';
import { useModuleState, useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { armPartyStart, handCharacter, pcDefs, useLiveSceneKey, useRoster, useTable } from '../../shell/lobby/lobbyState';
import { prefersReducedMotion } from '../../shell/lobby/motion';
import { Picker, SeatStatus } from '../../shell/lobby/SeatRoster';
import { seatColour } from '../../shell/seatColour';
import { DiscordAvatar } from '../../shell/top/DiscordAvatar';
import { isGuest, pickablePlayers, withoutSupersededSeats } from '../../shell/top/roster';
import { showOnLevel } from '../map/levels';
import { TOKEN_DEF_DRAG, lastMapPoint, useTokenInteraction } from './drag';
import { NumberedName } from './NumberedName';
import { HP_LABEL, KIND_LABEL, NAMEPLATE_LABEL, filterLibrary, hpDanger, kindOf, placedCounts, sceneTokens, sendTokens, tableFlags, type LibraryFilter } from './play';
import { usePreppedEncounters } from './prepped';
import { PreppedNotice, SpawnButton } from './SpawnButton';
import { LinkMark } from './SheetMarks';
import { classLevel } from './tokenMarks';
import { TokenArtEditor } from './TokenArtEditor';
import { TokenPortrait } from './TokenPortrait';
import { TokenTypeEditor } from './TokenTypeSheet';
import { useTokensTab, type SeatPanel, type TokensView } from './tokensTabState';

const NO_PLAYERS: readonly PlayerInfo[] = [];

const options = <K extends string>(labels: Record<K, string>) =>
  (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value] }));

/** A setting with its label over it, as the dock's short height wants. */
const STACKED = 'w-full grid-cols-1 gap-y-0.5';

/** A picture tile: the same look as the seat roster's character pictures. */
const TILE =
  'relative flex shrink-0 flex-col items-center gap-1 rounded-control border px-1 pt-2 pb-1.5 text-center outline-none transition-[background-color,border-color,transform] duration-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus motion-reduce:transition-none';
const TILE_IDLE = 'border-line bg-panel hover:border-line-strong hover:bg-panel-2 active:scale-[0.98] motion-reduce:active:scale-100';
const TILE_ON = 'border-ink bg-panel-2';

type Transitioning = Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } };

/** Runs `update`; where the browser can, as a view transition with the card `cardId` as the shared element. */
type Morph = (cardId: string | null, update: () => void) => void;

function morphIn(root: HTMLElement | null, cardId: string | null, update: () => void): void {
  const doc = document as Transitioning;
  if (!root || typeof doc.startViewTransition !== 'function' || prefersReducedMotion()) return update();
  const tag = () => {
    if (!cardId) return;
    const card = [...root.querySelectorAll<HTMLElement>('[data-card]')].find((el) => el.dataset.card === cardId);
    if (card) card.style.viewTransitionName = 'tokens-picked';
  };
  tag();
  doc
    .startViewTransition(() => {
      flushSync(update);
      tag();
    })
    .finished.then(
      () => root.querySelectorAll<HTMLElement>('[data-card]').forEach((el) => el.style.removeProperty('view-transition-name')),
      () => {},
    );
}

/** The active scene's tokens, defaults filled. */
function useSceneTokens() {
  const state = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  return useMemo(() => sceneTokens(state, sceneId), [state, sceneId]);
}

const VIEWS: { value: TokensView; label: string }[] = [
  { value: 'party', label: 'Party' },
  { value: 'library', label: 'Library' },
  { value: 'map', label: 'On the map' },
];

/** The top row: the view switch, then the open view's actions. */
function Head({ morph, children }: { morph: Morph; children?: ReactNode }) {
  const view = useTokensTab((s) => s.view);
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Seg
        aria-label="View"
        value={view}
        onValueChange={(v) => morph(null, () => useTokensTab.setState({ view: v as TokensView, seatId: null, seatPanel: null }))}
        options={VIEWS.map((v) => ({ ...v, testId: `tokens-view-${v.value}` }))}
      />
      {children}
    </div>
  );
}

/** A panel's caption and its way back. */
function PanelHead({ title, back, onBack, testId }: { title: string; back: string; onBack: () => void; testId: string }) {
  return (
    <div className="flex items-center gap-2">
      <Caption className="min-w-0 truncate">{title}</Caption>
      <SecondaryButton icon={ChevronLeft} className="ml-auto" data-testid={testId} onClick={onBack}>
        {back}
      </SecondaryButton>
    </div>
  );
}

/** An icon-only mark beside a tile, its words on hover and on keyboard focus. */
function TipMark({ words, className, children }: { words: string; className?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span tabIndex={0} aria-label={words} className={cn('rounded-key text-text-3 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus', className)}>
            {children}
          </span>
        }
      />
      <TooltipContent>{words}</TooltipContent>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------------------------
// Party

function SeatCard({
  seat,
  pc,
  guest,
  ready,
  onMap,
  hasStart,
  active,
  panel,
  onPanel,
}: {
  seat: PlayerInfo;
  pc: TokenDef | undefined;
  guest: boolean;
  ready: boolean;
  onMap: boolean;
  /** Start has somewhere to put the party on this scene. */
  hasStart: boolean;
  active: boolean;
  panel: SeatPanel | null;
  onPanel: (panel: SeatPanel) => void;
}) {
  const { started } = useTable();
  const id = seat.identityId;
  const cls = pc?.sheet ? classLevel(pc.sheet) : '';
  return (
    <div
      className={cn('flex w-[236px] shrink-0 flex-col gap-2 rounded-float border p-2.5', active ? 'border-line-strong bg-panel-2' : 'border-line bg-panel')}
      data-card={id}
      data-testid="party-seat"
      data-seat={id}
    >
      <div className="flex items-center gap-2">
        <DiscordAvatar
          src={seat.discord?.avatar}
          className={cn('size-5', !seat.connected && 'opacity-40')}
          fallback={<span aria-hidden className={cn('size-2.5 shrink-0 rounded-pill', !seat.connected && 'opacity-40')} style={{ backgroundColor: seatColour(id) }} />}
        />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text">
          {seat.name}
          {guest && <span className="font-normal text-text-3"> · guest</span>}
        </span>
        <SeatStatus seat={seat} ready={ready} />
      </div>
      <div className="flex min-w-0 items-center gap-2.5">
        {pc ? (
          <TokenPortrait name={pc.name} assetId={pc.imageAssetId} ring={pc.ring} className="size-[42px] text-[11px]" />
        ) : (
          <span aria-hidden className="size-[42px] shrink-0 rounded-pill border-[1.5px] border-dashed border-line-strong" />
        )}
        <div className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-1">
            <span className={cn('truncate text-[13px] font-medium', pc ? 'text-text' : 'text-text-2')}>{pc ? pc.name : 'No character'}</span>
            {pc?.sheet && <LinkMark sheet={pc.sheet} />}
          </span>
          <span className="truncate text-[11px] text-text-3">{pc ? cls : 'Choose one to seat them'}</span>
        </div>
      </div>
      <div className="flex gap-1.5">
        {pc ? (
          <>
            <SecondaryButton className="flex-1" active={active && panel === 'pick'} data-testid={`party-change-${id}`} onClick={() => onPanel('pick')}>
              Change character
            </SecondaryButton>
            <SecondaryButton className="flex-1" active={active && panel === 'edit'} data-testid={`party-edit-${id}`} onClick={() => onPanel('edit')}>
              Edit token
            </SecondaryButton>
          </>
        ) : (
          <PrimaryButton className="flex-1" data-testid={`party-change-${id}`} onClick={() => onPanel('pick')}>
            Choose a character
          </PrimaryButton>
        )}
      </div>
      {pc && (
        <div className="mt-auto flex min-h-7 items-center gap-1 text-[11.5px] text-text-2" data-testid={`party-where-${id}`}>
          {!started ? (
            <span className="leading-tight text-text-3">
              {hasStart ? 'Appears on the map at Start' : 'No start area on this scene. Put them on the map by hand.'}
            </span>
          ) : onMap ? (
            <>
              <MapPin aria-hidden strokeWidth={1.75} className="size-3.5" />
              On the map
            </>
          ) : (
            <SecondaryButton icon={MapPinPlus} data-testid={`party-place-${id}`} onClick={() => sendTokens('place-pc', { defId: pc.id })}>
              Put on the map
            </SecondaryButton>
          )}
        </div>
      )}
    </div>
  );
}

function EditPanel({ seat, pc, onBack }: { seat: PlayerInfo; pc: TokenDef; onBack: () => void }) {
  const [nameplate, setNameplate] = useState<Nameplate>(pc.nameplate ?? 'hover');
  const [showHp, setShowHp] = useState<HpVisibility>(pc.showHp ?? 'dm');
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto" data-testid="party-edit-panel">
      <PanelHead title={`Token for ${pc.name}`} back="Seats" onBack={onBack} testId="party-back" />
      <TokenArtEditor
        key={pc.id}
        layout="row"
        name={pc.name}
        imageAssetId={pc.imageAssetId}
        ring={pc.ring}
        defaultRing={seatColour(seat.identityId)}
        onCancel={onBack}
        onSave={(art) => {
          sendTokens('library-upsert', { id: pc.id, ...art, nameplate, showHp });
          onBack();
        }}
      >
        <div className="flex w-[150px] shrink-0 flex-col gap-1.5">
          <SelectRow label="Nameplate" className={STACKED} value={nameplate} options={options(NAMEPLATE_LABEL)} onValueChange={(v) => setNameplate(v as Nameplate)} />
          <SelectRow label="HP bar" className={STACKED} value={showHp} options={options(HP_LABEL)} onValueChange={(v) => setShowHp(v as HpVisibility)} />
        </div>
      </TokenArtEditor>
    </div>
  );
}

function PartyView({ morph }: { morph: Morph }) {
  const roster = useRoster();
  const tokens = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const readyKey = useLiveSceneKey();
  const table = useTable();
  const flags = tableFlags(useModuleState<TableState>('table'));
  const { seatId, seatPanel } = useTokensTab();
  const selectedId = useTokenInteraction((s) => s.selectedId);
  const pointed = useTokenInteraction((s) => s.pointed);
  const partyStartArmed = useActiveTool((s) => s.activeTool === 'party-start');
  const onScene = useSceneTokens();

  const seats = withoutSupersededSeats(roster).filter((p) => p.role === 'player');
  const pcs = pcDefs(tokens).sort((a, b) => a.name.localeCompare(b.name));
  const picked = seatPanel ? seats.find((s) => s.identityId === seatId) : undefined;
  const party = onScene.filter((t) => kindOf(t) === 'pc');
  // Where Start puts the party: the scene's area, else beside a character already there (the server's `partyPlacement`).
  const hasStart = !!(sceneId && tokens?.partyStart?.[sceneId]) || besideParty(onScene) !== null;
  const around = onScene.find((t) => t.id === selectedId);
  const canGather = party.length > 0 && (!!around || pointed);
  const gather = () => {
    const anchor = around ?? lastMapPoint();
    if (!anchor || party.length === 0) return;
    sendTokens('gather', { targets: party.map((t) => t.id), x: anchor.x, y: anchor.y });
  };
  const gatherWords =
    party.length === 0
      ? 'No character on this map to gather'
      : around
        ? `Gathers around ${around.name}`
        : pointed
          ? 'Gathers where the pointer last was on the map'
          : 'Select a token, or point at the map, to gather there';
  const back = (id: string) => morph(id, () => useTokensTab.setState({ seatPanel: null }));
  const card = (seat: PlayerInfo, active: boolean) => {
    const pc = pcs.find((d) => d.ownerIdentityId === seat.identityId);
    return (
      <SeatCard
        key={seat.identityId}
        seat={seat}
        pc={pc}
        guest={isGuest(seat, roster)}
        ready={!!readyKey && table.ready[seat.identityId] === readyKey}
        onMap={!!pc && onScene.some((t) => t.defId === pc.id)}
        hasStart={hasStart}
        active={active}
        panel={active ? seatPanel : null}
        onPanel={(panel) =>
          active && seatPanel === panel
            ? back(seat.identityId)
            : morph(seat.identityId, () => useTokensTab.setState({ seatId: seat.identityId, seatPanel: panel }))
        }
      />
    );
  };
  const pickedPc = picked && pcs.find((d) => d.ownerIdentityId === picked.identityId);

  return (
    <>
      <Head morph={morph}>
        <span className="ml-auto min-w-0 truncate text-xs text-text-3" data-testid="tokens-gather-where">
          {gatherWords}
        </span>
        <SecondaryButton icon={Users} data-testid="tokens-gather" disabled={!canGather} onClick={gather}>
          Gather party
        </SecondaryButton>
        <SecondaryButton
          icon={SquareDashed}
          active={partyStartArmed}
          data-testid="tokens-party-start"
          title="Drag a rectangle on the map where the party appears at Start"
          onClick={() => (partyStartArmed ? useActiveTool.getState().setActiveTool(null) : armPartyStart())}
        >
          Party start
        </SecondaryButton>
        <SecondaryButton
          icon={Lock}
          active={flags.movementLocked}
          data-testid="tokens-lock-movement"
          onClick={() => useSessionStore.getState().sendCommand('table', 'lock-movement', { on: !flags.movementLocked })}
        >
          {flags.movementLocked ? 'Movement locked' : 'Lock movement'}
        </SecondaryButton>
      </Head>
      {seats.length === 0 ? (
        <p className="text-xs text-text-3" data-testid="party-empty">
          Nobody has joined yet. Players who join wait here.
        </p>
      ) : picked ? (
        <div className="flex min-h-0 flex-1 gap-3">
          {card(picked, true)}
          {seatPanel === 'pick' || !pickedPc ? (
            <div className="flex min-w-0 flex-1 flex-col gap-2" data-testid="party-pick-panel">
              <PanelHead title={`Character for ${picked.name}`} back="Seats" onBack={() => back(picked.identityId)} testId="party-back" />
              <Picker
                seat={picked}
                pcs={pcs}
                held={pickedPc}
                className="flex overflow-x-auto p-0.5 [&>li]:w-[84px] [&>li]:shrink-0"
                onPick={(defId) => {
                  handCharacter(picked, defId, tokens, sceneId);
                  back(picked.identityId);
                }}
              />
            </div>
          ) : (
            <EditPanel key={pickedPc.id} seat={picked} pc={pickedPc} onBack={() => back(picked.identityId)} />
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-2.5 overflow-x-auto" data-testid="party-seats">
          {seats.map((s) => card(s, false))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Library

const FILTERS: { id: LibraryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'pc', label: 'PCs' },
  { id: 'npc', label: 'NPCs' },
  { id: 'monster', label: 'Monsters' },
  { id: 'prepped', label: 'Prepped' },
];

/** `standing` is the character's token when it is on the map already: the tile then finds it instead of placing another. */
function LibTile({ def, count, armed, standing, onEdit }: { def: TokenDef; count: number; armed: boolean; standing: Token | undefined; onEdit: () => void }) {
  const levels = useStore((s) => s.levels);
  const find = (t: Token) => {
    useTokenInteraction.getState().select(t.id);
    showOnLevel(levels.length > 1 ? tokenLevelId({ levels }, t.levelId) : undefined, t.x, t.y);
  };
  return (
    <div className="relative shrink-0 self-start" data-card={def.id}>
      <button
        type="button"
        draggable
        aria-pressed={armed}
        aria-label={standing ? `${def.name} is on the map: click to find it` : `${def.name}: click to place, or drag onto the map`}
        data-testid="token-tile"
        data-def={def.id}
        className={cn(TILE, 'w-[84px] cursor-grab', armed ? TILE_ON : TILE_IDLE)}
        onDragStart={(e) => {
          e.dataTransfer.setData(TOKEN_DEF_DRAG, def.id);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={(e) => (standing ? find(standing) : useTokenInteraction.getState().setPlacing(armed ? null : def.id, e.altKey))}
      >
        {count ? (
          <span className="absolute top-1 left-1 rounded-key bg-panel-3 px-1 font-mono text-[10px] leading-snug text-text-2" data-testid="token-tile-count">
            {count}
          </span>
        ) : null}
        <TokenPortrait name={def.name} assetId={def.imageAssetId} ring={def.ring} className="size-11 text-[11px]" />
        <span className="w-full truncate text-[11px] leading-tight font-medium text-text">{def.name}</span>
        <span className={cn('text-[10px] leading-tight', standing ? 'text-text-2' : 'text-text-3')}>{standing ? 'On the map' : KIND_LABEL[kindOf(def)]}</span>
      </button>
      <Tooltip>
        <TooltipTrigger render={<IconKeyButton size={26} icon={Pencil} label="Edit token type" className="absolute top-0.5 right-0.5" data-testid="token-tile-edit" onClick={onEdit} />} />
        <TooltipContent>Edit token type</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** The Prepped chip: the scene's prepared encounters the search keeps, by name or by who is in them. */
function PreppedCards({ search }: { search: string }) {
  const { list, loading, error, retry } = usePreppedEncounters();
  const q = search.trim().toLowerCase();
  const shown = list.filter((p) => !q || `${p.label} ${p.roster}`.toLowerCase().includes(q));
  return (
    <div className="flex min-h-0 flex-1 gap-2.5 overflow-x-auto">
      {shown.length === 0 ? (
        <PreppedNotice
          loading={loading}
          error={error}
          retry={retry}
          none={list.length === 0 ? 'No room on this scene has an encounter prepared.' : 'No prepared encounter matches the search.'}
        />
      ) : (
        shown.map((p) => (
          <div key={p.roomId} className="flex w-[200px] shrink-0 flex-col gap-1.5 self-start rounded-float border border-line p-2.5" data-testid="prepped-encounter">
            <span className="truncate text-[12.5px] font-medium text-text">{p.label}</span>
            <span className="line-clamp-2 text-xs text-text-3">{p.roster}</span>
            <SpawnButton encounter={p} testId="prepped-spawn" />
          </div>
        ))
      )}
    </div>
  );
}

function LibraryView({ morph }: { morph: Morph }) {
  const state = useModuleState<TokensState>('tokens');
  const tokens = useSceneTokens();
  const placingDefId = useTokenInteraction((s) => s.placingDefId);
  const filter = useTokensTab((s) => s.libraryFilter);
  const search = useTokensTab((s) => s.librarySearch);
  const defs = filterLibrary(state?.library, filter, search);
  const counts = placedCounts(tokens);
  const armed = placingDefId ? state?.library?.[placingDefId] : undefined;
  const edit = (defId?: string) => morph(defId ?? null, () => useTokensTab.setState({ typeEditor: defId ? { defId } : {} }));

  return (
    <>
      <Head morph={morph}>
        <div className="flex items-center gap-1.5">
          {FILTERS.map((f) => (
            <Chip key={f.id} pressed={filter === f.id} data-testid={`tokens-filter-${f.id}`} onPressedChange={() => useTokensTab.setState({ libraryFilter: f.id })}>
              {f.label}
            </Chip>
          ))}
        </div>
        <Input
          className="ml-auto w-40"
          placeholder="Search tokens"
          aria-label="Search tokens"
          data-testid="tokens-search"
          value={search}
          onChange={(e) => useTokensTab.setState({ librarySearch: e.target.value })}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <SecondaryButton icon={Plus} data-testid="token-new" onClick={() => edit()}>
          New token
        </SecondaryButton>
      </Head>
      {filter === 'prepped' ? (
        <PreppedCards search={search} />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5" data-testid="tokens-strip">
          <div className="flex min-w-0 gap-2 overflow-x-auto p-0.5">
            {defs.map((def) => (
              <LibTile
                key={def.id}
                def={def}
                count={counts.get(def.id) ?? 0}
                armed={placingDefId === def.id}
                standing={kindOf(def) === 'pc' ? tokens.find((t) => t.defId === def.id) : undefined}
                onEdit={() => edit(def.id)}
              />
            ))}
          </div>
          <p className="text-xs text-text-2" data-testid="tokens-arm-hint">
            {armed ? `Click the map to place ${armed.name}. Hold Alt to place it hidden.` : 'Drag a tile onto the map, or click it and then click the map.'}
          </p>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// On the map

function MapTile({ token, picked, onPick }: { token: Token; picked: boolean; onPick: () => void }) {
  // Every floor's tokens are listed; on a map with several, each tile says which it stands on.
  const levels = useStore((s) => s.levels);
  const floor = levels.length > 1 ? levels.find((l) => l.id === tokenLevelId({ levels }, token.levelId))?.name : undefined;
  return (
    <div className="relative shrink-0 self-start" data-card={token.id}>
      <button
        type="button"
        aria-pressed={picked}
        data-testid="map-tile"
        data-token={token.id}
        className={cn(TILE, picked ? 'w-[150px] px-2 py-3' : 'w-[76px]', picked ? TILE_ON : TILE_IDLE)}
        onClick={onPick}
      >
        <TokenPortrait
          name={token.name}
          assetId={token.imageAssetId}
          ring={token.ring}
          className={cn(picked ? 'size-[52px]' : 'size-[38px]', 'text-[11px]', token.hidden && 'opacity-45')}
        />
        <NumberedName name={token.name} className="w-full justify-center text-[11px] leading-tight font-medium text-text" />
        <span className={cn('font-mono text-[10px] leading-tight tabular-nums', hpDanger(token) ? 'text-danger' : 'text-text-3')}>
          {token.hp ? `${token.hp.current}/${token.hp.max}` : KIND_LABEL[kindOf(token)]}
        </span>
        {floor && (
          <span className="w-full truncate text-[10px] leading-tight text-text-3" data-testid="map-tile-floor">
            {floor}
          </span>
        )}
      </button>
      {token.hidden && (
        <TipMark words="Hidden from players" className="absolute top-1 right-1">
          <EyeOff aria-hidden strokeWidth={2} className="size-3" />
        </TipMark>
      )}
    </div>
  );
}

function TokenPanel({ token, onBack, onEditType }: { token: Token; onBack: () => void; onEditType: () => void }) {
  const players = pickablePlayers(useSessionStore((s) => s.session?.players ?? NO_PLAYERS), token.ownerId);
  // A deleted type leaves its tokens on the map, and a spawned token never had one.
  const typed = useSessionStore((s) => !!token.defId && !!(s.session?.modules.tokens as TokensState | undefined)?.library?.[token.defId]);
  // The map's levels: the DM moves a token between floors here (the seat that holds it follows).
  const levels = useStore((s) => s.levels);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto" data-testid="token-panel">
      <PanelHead title={`${token.name} on the map`} back="On the map" onBack={onBack} testId="token-panel-back" />
      <div className="flex items-start gap-6">
        <div className="grid shrink-0 grid-cols-[150px_150px] gap-x-3 gap-y-1.5">
          <SelectRow
            label="Owner"
            className={STACKED}
            value={token.ownerId ?? 'none'}
            options={[{ value: 'none', label: 'The DM' }, ...players.map((p) => ({ value: p.identityId, label: p.name }))]}
            onValueChange={(v) => sendTokens('assign', { id: token.id, identityId: v === 'none' ? null : v })}
          />
          <SelectRow
            label="Nameplate"
            className={STACKED}
            value={token.nameplate ?? 'hover'}
            options={options(NAMEPLATE_LABEL)}
            onValueChange={(v) => sendTokens('update', { id: token.id, nameplate: v as Nameplate })}
          />
          <SelectRow
            label="HP bar"
            className={STACKED}
            value={token.showHp ?? 'dm'}
            options={options(HP_LABEL)}
            onValueChange={(v) => sendTokens('update', { id: token.id, showHp: v as HpVisibility })}
          />
          {levels.length > 1 && (
            <SelectRow
              label="Level"
              className={STACKED}
              value={tokenLevelId({ levels }, token.levelId)}
              options={levels.map((l) => ({ value: l.id, label: l.name }))}
              onValueChange={(levelId) => sendTokens('set-token-level', { tokenId: token.id, levelId })}
            />
          )}
        </div>
        <SwitchRow label="Hidden from players" className="w-[190px] shrink-0" checked={token.hidden} onCheckedChange={(hidden) => sendTokens('hide', { id: token.id, hidden })} />
        <div className="ml-auto flex shrink-0 flex-col gap-1.5 self-stretch">
          <SecondaryButton icon={Pencil} disabled={!typed} data-testid="token-panel-edit-type" onClick={onEditType}>
            Edit type
          </SecondaryButton>
          {!typed && (
            <p className="text-xs text-text-3" data-testid="token-panel-no-type">
              {token.defId ? 'Its type was deleted.' : 'It has no type.'}
            </p>
          )}
          <SecondaryButton
            icon={Trash2}
            className="text-danger"
            data-testid="token-panel-remove"
            onClick={() => {
              sendTokens('delete', { id: token.id });
              onBack();
            }}
          >
            Take off the map
          </SecondaryButton>
        </div>
      </div>
    </div>
  );
}

const GROUPS: { label: string; has: (t: Token) => boolean }[] = [
  { label: 'Party', has: (t) => kindOf(t) === 'pc' },
  { label: 'NPCs', has: (t) => kindOf(t) === 'npc' },
  { label: 'Monsters', has: (t) => kindOf(t) === 'monster' },
];

function MapView({ morph }: { morph: Morph }) {
  const tokens = useSceneTokens();
  // The picked tile is the selected token: one picked on the map picks its tile here.
  const selected = useTokenInteraction((s) => (s.selectedIds.length <= 1 ? s.selectedId : null));
  const picked = tokens.find((t) => t.id === selected);
  const npcs = tokens.filter((t) => kindOf(t) !== 'pc');
  const hide = (ids: string[], hidden: boolean) => ids.forEach((id) => sendTokens('hide', { id, hidden }));
  const pick = (id: string | null) => morph(id ?? picked?.id ?? null, () => useTokenInteraction.getState().select(id));

  return (
    <>
      <Head morph={morph}>
        <span className="ml-auto" />
        <SecondaryButton icon={EyeOff} data-testid="tokens-hide-npcs" disabled={!npcs.some((t) => !t.hidden)} onClick={() => hide(npcs.filter((t) => !t.hidden).map((t) => t.id), true)}>
          Hide all monsters and NPCs
        </SecondaryButton>
        <SecondaryButton icon={Eye} data-testid="tokens-show-all" disabled={!npcs.some((t) => t.hidden)} onClick={() => hide(npcs.filter((t) => t.hidden).map((t) => t.id), false)}>
          Show all monsters and NPCs
        </SecondaryButton>
      </Head>
      {tokens.length === 0 ? (
        <p className="text-xs text-text-3">Nothing on the map yet. Place tokens from the Library.</p>
      ) : picked ? (
        <div className="flex min-h-0 flex-1 gap-3">
          <MapTile token={picked} picked onPick={() => pick(null)} />
          <TokenPanel
            token={picked}
            onBack={() => pick(null)}
            onEditType={() => picked.defId && morph(null, () => useTokensTab.setState({ typeEditor: { defId: picked.defId as string } }))}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto" data-testid="map-tiles">
          {GROUPS.map((g) => {
            const list = tokens.filter(g.has).sort((a, b) => a.name.localeCompare(b.name));
            if (list.length === 0) return null;
            return (
              <div key={g.label} className="flex shrink-0 flex-col gap-1.5 border-line [&:not(:first-child)]:border-l [&:not(:first-child)]:pl-3" data-testid="map-group">
                <Caption>{g.label}</Caption>
                <div className="flex gap-1.5">
                  {list.map((t) => (
                    <MapTile key={t.id} token={t} picked={false} onPick={() => pick(t.id)} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------

/** The Tokens tab: the view switch and the open view, or the type editor across the whole tab. */
export function TokensTab() {
  const root = useRef<HTMLDivElement>(null);
  const view = useTokensTab((s) => s.view);
  const typeEditor = useTokensTab((s) => s.typeEditor);
  const morph: Morph = (cardId, update) => morphIn(root.current, cardId, update);
  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5" data-testid="tokens-tab" data-view={view}>
      {typeEditor ? (
        <TokenTypeEditor key={typeEditor.defId ?? 'new'} defId={typeEditor.defId} onDone={() => morph(null, () => useTokensTab.setState({ typeEditor: null }))} />
      ) : view === 'party' ? (
        <PartyView morph={morph} />
      ) : view === 'library' ? (
        <LibraryView morph={morph} />
      ) : (
        <MapView morph={morph} />
      )}
    </div>
  );
}
