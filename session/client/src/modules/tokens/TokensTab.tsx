// Table v2: the DM dock's Tokens tab, across the whole dock in three views. Party: a card per
// player seat, to hand a character over, change its token's settings and put it on the map.
// Library: the token types with filter chips and search; drag a tile onto the map to place it (Alt
// places it hidden), click it to arm click-to-place, its pencil opens the type editor. On the map:
// every token on the live scene, a zone per kind; the picked tile is the selected token, its
// settings in the zones after them. Each view is one header line and what is under it. Where the
// browser can, a change of what is under it is a view transition, a plain swap otherwise.

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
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
import { ChevronLeft, Eye, EyeOff, Lock, MapPin, MapPinPlus, Pencil, Plus, Search, SquareDashed, Trash2, Users } from '@dnd/ui/icons';
import { useStore } from '@dnd/core/src/store/store';
import { tokenLevelId } from '@dnd/core/src/shared/visionGate';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { TableState } from '@dnd/mechanics/table';
import { besideParty, type HpVisibility, type Nameplate, type Token, type TokenDef, type TokensState } from '@dnd/mechanics/tokens';
import { useModuleState, useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { CARD, CARD_NAME, CARD_ON, CardRow, HeaderLine, INLINE_SELECT, NOTE, Reason, SMALL_PRIMARY, STACKED, Zone, Zones } from '../../shell/dock/parts';
import { ENCOUNTER_CARDS, TOKEN_CARDS, TOKEN_ZONES, TYPE_ZONES } from '../../shell/dock/rules';
import { armPartyStart, handCharacter, pcDefs, useLiveSceneKey, useRoster, useTable } from '../../shell/lobby/lobbyState';
import { prefersReducedMotion } from '../../shell/lobby/motion';
import { Picker, SeatStatus } from '../../shell/lobby/SeatRoster';
import { seatColour } from '../../shell/seatColour';
import { DiscordAvatar } from '../../shell/top/DiscordAvatar';
import { isGuest, pickablePlayers, withoutSupersededSeats } from '../../shell/top/roster';
import { showOnLevel } from '../map/levels';
import { TOKEN_DEF_DRAG, landsHidden, lastMapPoint, useTokenInteraction } from './drag';
import { NumberedName } from './NumberedName';
import { HP_LABEL, KIND_LABEL, NAMEPLATE_LABEL, filterLibrary, hpDanger, kindOf, placedCounts, sceneTokens, sendTokens, tableFlags, type LibraryFilter } from './play';
import { usePreppedEncounters } from './prepped';
import { PreppedCard, PreppedNotice } from './SpawnButton';
import { LinkMark } from './SheetMarks';
import { classLevel } from './tokenMarks';
import { TokenArtEditor } from './TokenArtEditor';
import { TokenPortrait } from './TokenPortrait';
import { ringHex } from './TokenRenderer';
import { TokenTypeEditor } from './TokenTypeSheet';
import { useTokensTab, type SeatPanel, type TokensView } from './tokensTabState';

const NO_PLAYERS: readonly PlayerInfo[] = [];

const options = <K extends string>(labels: Record<K, string>) =>
  (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value] }));

/** A picture tile filling its card: the same look as the seat roster's character pictures. */
const TILE =
  'flex size-full flex-col items-center justify-center gap-0.5 rounded-control border px-1.5 py-1 text-center outline-none transition-[background-color,border-color] duration-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus motion-reduce:transition-none';
const TILE_IDLE = 'border-line bg-panel hover:border-line-strong hover:bg-panel-2';
const TILE_ON = cn(CARD_ON, 'bg-panel-2');
const TILE_NAME = 'w-full justify-center text-[0.6875rem] leading-[0.875rem] font-medium text-text';
const TILE_NOTE = 'max-w-full truncate text-[0.625rem] leading-3';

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

/** The header line: the view switch, the open view's controls, then its grey hint. */
function Head({ morph, hint, children }: { morph: Morph; hint?: ReactNode; children?: ReactNode }) {
  const view = useTokensTab((s) => s.view);
  return (
    <HeaderLine hint={hint}>
      <Seg
        aria-label="View"
        value={view}
        onValueChange={(v) => morph(null, () => useTokensTab.setState({ view: v as TokensView, seatId: null, seatPanel: null }))}
        options={VIEWS.map((v) => ({ ...v, testId: `tokens-view-${v.value}` }))}
      />
      {children}
    </HeaderLine>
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

/** Where a seat's character stands, at the end of its line: on the map, a way to put it there, or what Start will do. */
function Where({ seatId, pc, onMap, hasStart }: { seatId: string; pc: TokenDef; onMap: boolean; hasStart: boolean }) {
  const { started } = useTable();
  return (
    <div className="ml-auto flex max-w-[7.25rem] shrink-0 items-center gap-1 text-[0.71875rem] text-text-2" data-testid={`party-where-${seatId}`}>
      {!started ? (
        <Reason className="text-right">{hasStart ? 'Appears on the map at Start' : 'No start area here. Place them by hand.'}</Reason>
      ) : onMap ? (
        <>
          <MapPin aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
          On the map
        </>
      ) : (
        <SecondaryButton icon={MapPinPlus} data-testid={`party-place-${seatId}`} onClick={() => sendTokens('place-pc', { defId: pc.id })}>
          Put on the map
        </SecondaryButton>
      )}
    </div>
  );
}

function SeatCard({
  seat,
  pc,
  guest,
  ready,
  onMap,
  hasStart,
  active,
  onPanel,
}: {
  seat: PlayerInfo;
  pc: TokenDef | undefined;
  guest: boolean;
  ready: boolean;
  onMap: boolean;
  /** Start has somewhere to put the party on this scene. */
  hasStart: boolean;
  /** Its characters are laid out beside it. */
  active: boolean;
  onPanel: (panel: SeatPanel) => void;
}) {
  const id = seat.identityId;
  const cls = pc?.sheet ? classLevel(pc.sheet) : '';
  return (
    <li className={cn(CARD, 'h-full justify-between px-[0.5625rem] py-[0.4375rem]', active && 'border-line-strong bg-panel-2')} data-card={id} data-testid="party-seat" data-seat={id}>
      <div className="flex h-[1.125rem] items-center gap-1.5">
        <DiscordAvatar
          src={seat.discord?.avatar}
          className={cn('size-[1.125rem]', !seat.connected && 'opacity-40')}
          fallback={<span aria-hidden className={cn('size-[0.5625rem] shrink-0 rounded-pill', !seat.connected && 'opacity-40')} style={{ backgroundColor: seatColour(id) }} />}
        />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-text">
          {seat.name}
          {guest && <span className="text-[0.6875rem] font-normal text-text-3"> · guest</span>}
        </span>
        <SeatStatus seat={seat} ready={ready} />
      </div>
      <div className="flex h-9 min-w-0 items-center gap-2.5">
        {pc ? (
          <TokenPortrait name={pc.name} assetId={pc.imageAssetId} ring={pc.ring} className="size-9 text-[0.6875rem]" />
        ) : (
          <span aria-hidden className="size-9 shrink-0 rounded-pill border-[1.5px] border-dashed border-line-strong" />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-center gap-1">
            <span className={cn(CARD_NAME, 'truncate', !pc && 'text-text-2')} title={pc?.name}>
              {pc ? pc.name : 'No character'}
            </span>
            {pc?.sheet && <LinkMark sheet={pc.sheet} />}
          </span>
          {(cls || !pc) && <span className={cn(NOTE, 'truncate')}>{pc ? cls : 'Choose one to seat them'}</span>}
        </div>
        {pc && <Where seatId={id} pc={pc} onMap={onMap} hasStart={hasStart} />}
      </div>
      <div className="flex gap-1.5">
        {pc ? (
          <>
            <SecondaryButton className="flex-1" active={active} data-testid={`party-change-${id}`} onClick={() => onPanel('pick')}>
              Change character
            </SecondaryButton>
            <SecondaryButton className="flex-1" data-testid={`party-edit-${id}`} onClick={() => onPanel('edit')}>
              Token settings
            </SecondaryButton>
          </>
        ) : (
          <PrimaryButton className={cn(SMALL_PRIMARY, 'flex-1')} data-testid={`party-change-${id}`} onClick={() => onPanel('pick')}>
            Choose a character
          </PrimaryButton>
        )}
      </div>
    </li>
  );
}

/** A character's token settings across the whole tab, in the type editor's zones. */
function TokenSettings({ seat, pc, onDone }: { seat: PlayerInfo; pc: TokenDef; onDone: () => void }) {
  const [nameplate, setNameplate] = useState<Nameplate>(pc.nameplate ?? 'hover');
  const [showHp, setShowHp] = useState<HpVisibility>(pc.showHp ?? 'dm');
  return (
    // `data-form`, as on the type editor: a digit typed in here never opens another tab.
    <div className="h-full" data-testid="party-edit-panel" data-form>
      <Zones>
        <TokenArtEditor
          layout="row"
          name={pc.name}
          imageAssetId={pc.imageAssetId}
          ring={pc.ring}
          defaultRing={seatColour(seat.identityId)}
          onCancel={onDone}
          onSave={(art) => {
            sendTokens('library-upsert', { id: pc.id, ...art, nameplate, showHp });
            onDone();
          }}
        >
          <Zone label="Shown to players" size={TYPE_ZONES.shown}>
            <div className="flex flex-col gap-3">
              <SelectRow label="Nameplate" className={STACKED} value={nameplate} options={options(NAMEPLATE_LABEL)} onValueChange={(v) => setNameplate(v as Nameplate)} />
              <SelectRow label="HP bar" className={STACKED} value={showHp} options={options(HP_LABEL)} onValueChange={(v) => setShowHp(v as HpVisibility)} />
            </div>
          </Zone>
        </TokenArtEditor>
      </Zones>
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
      ? 'No character on this map to gather.'
      : around
        ? `Gathers around ${around.name}.`
        : pointed
          ? 'Gathers where the pointer last was on the map.'
          : 'Select a token, or point at the map, to gather there.';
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
        onPanel={(panel) =>
          active && seatPanel === panel
            ? back(seat.identityId)
            : morph(seat.identityId, () => useTokensTab.setState({ seatId: seat.identityId, seatPanel: panel }))
        }
      />
    );
  };
  const pickedPc = picked && pcs.find((d) => d.ownerIdentityId === picked.identityId);

  if (picked && pickedPc && seatPanel === 'edit') {
    return <TokenSettings key={pickedPc.id} seat={picked} pc={pickedPc} onDone={() => back(picked.identityId)} />;
  }
  if (picked) {
    return (
      <>
        <HeaderLine>
          <SecondaryButton icon={ChevronLeft} data-testid="party-back" onClick={() => back(picked.identityId)}>
            Seats
          </SecondaryButton>
          <span className={cn(CARD_NAME, 'min-w-0 !shrink truncate')}>Character for {picked.name}</span>
        </HeaderLine>
        <div className="flex min-h-0 flex-1 gap-2" data-testid="party-pick-panel">
          <ul className="w-[16.5rem] shrink-0">{card(picked, true)}</ul>
          <Picker
            seat={picked}
            pcs={pcs}
            held={pickedPc}
            row={TOKEN_CARDS.token}
            onPick={(defId) => {
              handCharacter(picked, defId, tokens, sceneId);
              back(picked.identityId);
            }}
          />
        </div>
      </>
    );
  }
  return (
    <>
      <Head morph={morph} hint={<span data-testid="tokens-gather-where">{gatherWords}</span>}>
        <SecondaryButton
          icon={SquareDashed}
          active={partyStartArmed}
          data-testid="tokens-party-start"
          title="Drag a rectangle on the map where the party appears at Start"
          onClick={() => (partyStartArmed ? useActiveTool.getState().setActiveTool(null) : armPartyStart())}
        >
          Mark the party start
        </SecondaryButton>
        <SecondaryButton
          icon={Lock}
          active={flags.movementLocked}
          data-testid="tokens-lock-movement"
          onClick={() => useSessionStore.getState().sendCommand('table', 'lock-movement', { on: !flags.movementLocked })}
        >
          {flags.movementLocked ? 'Movement locked' : 'Lock movement'}
        </SecondaryButton>
        <SecondaryButton icon={Users} data-testid="tokens-gather" disabled={!canGather} onClick={gather}>
          Gather party
        </SecondaryButton>
      </Head>
      {seats.length === 0 ? (
        <Reason data-testid="party-empty">Nobody has joined yet. Players who join wait here.</Reason>
      ) : (
        <CardRow size={TOKEN_CARDS.seat} data-testid="party-seats">
          {seats.map((s) => card(s, false))}
        </CardRow>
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
    <li className="relative" data-card={def.id}>
      <button
        type="button"
        draggable
        aria-pressed={armed}
        aria-label={standing ? `${def.name} is on the map: click to find it` : `${def.name}: click to place, or drag onto the map`}
        data-testid="token-tile"
        data-def={def.id}
        className={cn(TILE, 'cursor-grab', armed ? TILE_ON : TILE_IDLE)}
        onDragStart={(e) => {
          e.dataTransfer.setData(TOKEN_DEF_DRAG, def.id);
          e.dataTransfer.effectAllowed = 'copy';
          if (!standing) useTokenInteraction.setState({ draggedDefId: def.id });
        }}
        onDragEnd={() => useTokenInteraction.setState({ draggedDefId: null })}
        onClick={(e) => (standing ? find(standing) : useTokenInteraction.getState().setPlacing(armed ? null : def.id, e.altKey))}
      >
        <TokenPortrait name={def.name} assetId={def.imageAssetId} ring={def.ring} className="mb-[0.1875rem] size-11 text-[0.6875rem]" />
        <NumberedName name={def.name} className={TILE_NAME} />
        <span className={cn(TILE_NOTE, 'text-text-3')}>
          {KIND_LABEL[kindOf(def)]}
          {standing ? (
            ' · on the map'
          ) : count > 0 ? (
            <>
              {' · '}
              <span data-testid="token-tile-count">{count}</span> on map
            </>
          ) : null}
        </span>
      </button>
      <Tooltip>
        <TooltipTrigger render={<IconKeyButton size={26} icon={Pencil} label="Edit token type" className="absolute top-0.5 right-0.5 size-6" data-testid="token-tile-edit" onClick={onEdit} />} />
        <TooltipContent>Edit token type</TooltipContent>
      </Tooltip>
    </li>
  );
}

/** The Prepped chip: the scene's prepared encounters the search keeps, by name or by who is in them. */
function PreppedCards({ search }: { search: string }) {
  const { list, loading, error, retry } = usePreppedEncounters();
  const q = search.trim().toLowerCase();
  const shown = list.filter((p) => !q || `${p.label} ${p.roster}`.toLowerCase().includes(q));
  if (shown.length === 0) {
    return (
      <PreppedNotice
        loading={loading}
        error={error}
        retry={retry}
        none={list.length === 0 ? 'No room on this scene has an encounter prepared.' : 'No prepared encounter matches the search.'}
      />
    );
  }
  return (
    <CardRow size={ENCOUNTER_CARDS.prepped} data-testid="tokens-prepped">
      {shown.map((p) => (
        <PreppedCard key={p.roomId} encounter={p} testId="prepped-encounter" spawnTestId="prepped-spawn" />
      ))}
    </CardRow>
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
  const hint = !armed
    ? 'Drag a tile onto the map, or click it and then click the map. Monsters and NPCs land hidden from the players.'
    : landsHidden(armed)
      ? `Click the map to place ${armed.name}, hidden from the players. Hold Alt to place it shown.`
      : `Click the map to place ${armed.name}. Hold Alt to place it hidden.`;

  return (
    <>
      <Head morph={morph} hint={filter !== 'prepped' && <span data-testid="tokens-arm-hint">{hint}</span>}>
        <div className="flex items-center gap-1.5">
          {FILTERS.map((f) => (
            <Chip key={f.id} pressed={filter === f.id} data-testid={`tokens-filter-${f.id}`} onPressedChange={() => useTokensTab.setState({ libraryFilter: f.id })}>
              {f.label}
            </Chip>
          ))}
        </div>
        <div className="relative w-[10.625rem]">
          <Search aria-hidden strokeWidth={1.75} className="pointer-events-none absolute top-[0.3125rem] left-2 size-3.5 text-text-3" />
          <Input
            className="pl-7 text-ellipsis"
            placeholder="Search tokens"
            aria-label="Search tokens"
            data-testid="tokens-search"
            value={search}
            onChange={(e) => useTokensTab.setState({ librarySearch: e.target.value })}
            onKeyDown={(e) => e.stopPropagation()}
          />
        </div>
        <SecondaryButton icon={Plus} data-testid="token-new" onClick={() => edit()}>
          New token
        </SecondaryButton>
      </Head>
      {filter === 'prepped' ? (
        <PreppedCards search={search} />
      ) : defs.length === 0 ? (
        <Reason>{search.trim() ? 'No token type matches the search.' : 'No token types here yet. New token makes one.'}</Reason>
      ) : (
        <CardRow size={TOKEN_CARDS.type} data-testid="tokens-strip">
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
        </CardRow>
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
    <li className="relative" data-card={token.id}>
      <button type="button" aria-pressed={picked} data-testid="map-tile" data-token={token.id} className={cn(TILE, picked ? TILE_ON : TILE_IDLE)} onClick={onPick}>
        <TokenPortrait
          name={token.name}
          assetId={token.imageAssetId}
          ring={ringHex(token)}
          className={cn('size-[2.125rem] text-[0.6875rem]', !floor && 'mb-[0.1875rem]', token.hidden && 'opacity-45')}
        />
        <NumberedName name={token.name} className={TILE_NAME} />
        <span className={cn(TILE_NOTE, token.hp && 'font-mono tabular-nums', hpDanger(token) ? 'text-danger' : 'text-text-3')}>
          {token.hp ? `${token.hp.current}/${token.hp.max}` : KIND_LABEL[kindOf(token)]}
        </span>
        {floor && (
          <span className={cn(TILE_NOTE, 'text-text-3')} title={floor} data-testid="map-tile-floor">
            {floor}
          </span>
        )}
      </button>
      {token.hidden && (
        <TipMark words="Hidden from players" className="absolute top-1 right-1">
          <EyeOff aria-hidden strokeWidth={2} className="size-3" />
        </TipMark>
      )}
    </li>
  );
}

/** The picked token's three zones: itself, whose it is and who may see it, and what players are shown of it. */
function PickedToken({ token, onGone, onEditType }: { token: Token; onGone: () => void; onEditType: () => void }) {
  const players = pickablePlayers(useSessionStore((s) => s.session?.players ?? NO_PLAYERS), token.ownerId);
  // A deleted type leaves its tokens on the map, and a spawned token never had one.
  const typed = useSessionStore((s) => !!token.defId && !!(s.session?.modules.tokens as TokensState | undefined)?.library?.[token.defId]);
  // The map's levels: the DM moves a token between floors here (the seat that holds it follows).
  const levels = useStore((s) => s.levels);
  // Three settings fit the zone's height only with their labels beside them.
  const many = levels.length > 1;
  return (
    <>
      <Zone label="Picked" size={TOKEN_ZONES.picked} data-testid="token-panel">
        <div className="flex min-h-0 flex-1 items-center gap-3">
          <TokenPortrait name={token.name} assetId={token.imageAssetId} ring={ringHex(token)} className={cn('size-14 text-[0.6875rem]', token.hidden && 'opacity-45')} />
          <div className="flex min-w-0 flex-1 flex-col justify-between self-stretch py-[0.1875rem]">
            <div className="flex min-w-0 flex-col">
              <NumberedName name={token.name} className="text-[0.8125rem] leading-[1.0625rem] font-semibold text-text" />
              <span className={NOTE}>
                {token.hp && <span className={cn('font-mono tabular-nums', hpDanger(token) && 'text-danger')}>{`${token.hp.current}/${token.hp.max}`}</span>}
                {token.hp && ' · '}
                {KIND_LABEL[kindOf(token)]}
              </span>
              {!typed && <Reason data-testid="token-panel-no-type">{token.defId ? 'Its type was deleted.' : 'It has no type.'}</Reason>}
            </div>
            <div className="flex gap-1.5">
              <SecondaryButton icon={Pencil} disabled={!typed} data-testid="token-panel-edit-type" onClick={onEditType}>
                Edit type
              </SecondaryButton>
              <SecondaryButton
                icon={Trash2}
                className="text-danger hover:text-danger"
                data-testid="token-panel-remove"
                onClick={() => {
                  sendTokens('delete', { id: token.id });
                  onGone();
                }}
              >
                Take off the map
              </SecondaryButton>
            </div>
          </div>
        </div>
      </Zone>
      <Zone label="Who" size={TOKEN_ZONES.who}>
        <div className="flex min-h-0 flex-1 flex-col justify-between">
          <SelectRow
            label="Owner"
            className={many ? INLINE_SELECT : STACKED}
            value={token.ownerId ?? 'none'}
            options={[{ value: 'none', label: 'The DM' }, ...players.map((p) => ({ value: p.identityId, label: p.name }))]}
            onValueChange={(v) => sendTokens('assign', { id: token.id, identityId: v === 'none' ? null : v })}
          />
          {many && (
            <SelectRow
              label="Level"
              className={INLINE_SELECT}
              value={tokenLevelId({ levels }, token.levelId)}
              options={levels.map((l) => ({ value: l.id, label: l.name }))}
              onValueChange={(levelId) => sendTokens('set-token-level', { tokenId: token.id, levelId })}
            />
          )}
          <SwitchRow label="Hidden from players" className="min-h-6 w-full" checked={token.hidden} onCheckedChange={(hidden) => sendTokens('hide', { id: token.id, hidden })} />
        </div>
      </Zone>
      <Zone label="Shown to players" size={TOKEN_ZONES.shown}>
        <div className="flex min-h-0 flex-1 flex-col justify-between">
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
        </div>
      </Zone>
    </>
  );
}

const GROUPS = [
  { label: 'Party', kind: 'pc', size: TOKEN_ZONES.party },
  { label: 'NPCs', kind: 'npc', size: TOKEN_ZONES.npcs },
  { label: 'Monsters', kind: 'monster', size: TOKEN_ZONES.monsters },
] as const;

/** What the two bulk buttons would do, or why one is off. */
function hiddenWords(npcs: number, hidden: number): string {
  if (npcs === 0) return 'No monsters or NPCs on this map';
  if (hidden === 0) return 'Nothing is hidden';
  return hidden === npcs ? 'All of them are hidden' : `${hidden} of ${npcs} hidden`;
}

function MapView({ morph }: { morph: Morph }) {
  const tokens = useSceneTokens();
  // The picked tile is the selected token: one picked on the map picks its tile here.
  const selected = useTokenInteraction((s) => (s.selectedIds.length <= 1 ? s.selectedId : null));
  const picked = tokens.find((t) => t.id === selected);
  const npcs = tokens.filter((t) => kindOf(t) !== 'pc');
  const hidden = npcs.filter((t) => t.hidden);
  const hide = (ids: string[], hidden: boolean) => ids.forEach((id) => sendTokens('hide', { id, hidden }));
  const pick = (id: string | null) => useTokenInteraction.getState().select(id);

  return (
    <>
      <Head morph={morph} hint={hiddenWords(npcs.length, hidden.length)}>
        <SecondaryButton icon={EyeOff} data-testid="tokens-hide-npcs" disabled={hidden.length === npcs.length} onClick={() => hide(npcs.filter((t) => !t.hidden).map((t) => t.id), true)}>
          Hide all monsters and NPCs
        </SecondaryButton>
        <SecondaryButton icon={Eye} data-testid="tokens-show-all" disabled={hidden.length === 0} onClick={() => hide(hidden.map((t) => t.id), false)}>
          Show all monsters and NPCs
        </SecondaryButton>
      </Head>
      {tokens.length === 0 ? (
        <Reason>Nothing on the map yet. Place tokens from the Library.</Reason>
      ) : (
        <Zones data-testid="map-tiles">
          {GROUPS.map((g) => {
            const list = tokens.filter((t) => kindOf(t) === g.kind).sort((a, b) => a.name.localeCompare(b.name));
            if (list.length === 0) return null;
            return (
              <Zone key={g.kind} label={g.label} size={g.size} data-testid="map-group">
                <CardRow size={TOKEN_CARDS.token}>
                  {list.map((t) => (
                    <MapTile key={t.id} token={t} picked={t.id === picked?.id} onPick={() => pick(t.id === picked?.id ? null : t.id)} />
                  ))}
                </CardRow>
              </Zone>
            );
          })}
          {picked && (
            <PickedToken
              token={picked}
              onGone={() => pick(null)}
              onEditType={() => picked.defId && morph(null, () => useTokensTab.setState({ typeEditor: { defId: picked.defId as string } }))}
            />
          )}
        </Zones>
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
    <div ref={root} className="flex h-full flex-col" data-testid="tokens-tab" data-view={view}>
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
