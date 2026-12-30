import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronRight, Search, Star, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Caption, Chip, FloatBox, IconKeyButton, Input, PanelHeader, Tile } from '@dnd/ui';
import { useStore } from '@/store/store';
import { undoManager } from '@/store/undoManager';
import { createSwapPropCommand } from '@dnd/core/src/store/propEdits';
import { getCatalogEntry } from '@dnd/core/src/assets/packCatalog';
import { PackThumbnailCanvas } from '@/editor/PackThumbnailCanvas';
import { OTHER_SHELF, pickAssetForTool, setHeading } from '@/editor/models/assetStrip';
import { nameUnder, shownMember, type StyleCell } from '@/editor/models/styleGroups';
import { FoldHeading, StyleColours, StyleTile, WRAP_NAMES } from '@/editor/StyleSwatches';
import {
  lastStyleColour,
  openAssetRow,
  rememberOpenAssetRow,
  rememberStyleColour,
  setHeadingFolded,
  useFoldedHeadings,
} from '@/editor/viewPrefs';
import { LightPropBadge } from '@/editor/families/objects/LightPropBadge';
import { useShell } from '@/editor/shell/shellStore';
import {
  ASSET_CHIPS,
  assetSections,
  assetTiles,
  assetViews,
  cellMembers,
  isPropChip,
  starredIds,
  usedIds,
  viewTiles,
  type AssetChip,
  type AssetSection,
  type AssetTile,
  type AssetView,
} from './assetModel';

/** Pictures drawn at a time, a folded set's one among them; more come as the list is scrolled. A kind with more places than this opens folded. */
const PAGE = 96;

/** A pick from the library: replaces the props a card asked to replace, else goes to the tool in hand. */
function pick(id: string): void {
  const replace = useStore.getState().ui.propReplaceIds;
  if (replace) {
    const cmd = createSwapPropCommand(replace, id, 'natural');
    if (cmd) undoManager.execute(cmd);
    useStore.getState().setPropReplaceIds(null);
    return;
  }
  pickAssetForTool(id);
}

/** What an empty view says, by view. */
const EMPTY: Record<Exclude<AssetView, 'all'>, string> = {
  favourites: 'Star a prop to keep it here.',
  recent: 'What you pick shows here.',
  used: 'Nothing of this kind is on the map yet.',
};

/** A shelf's name over its sets, a hairline running on to the edge. */
function ShelfCaption({ title }: { title: string }) {
  return (
    <div className="flex items-center gap-2" data-testid="shell-assets-shelf">
      <Caption className="text-text-2">{title}</Caption>
      <span aria-hidden className="h-px flex-1 bg-line" />
    </div>
  );
}

/** A set folded to one line: a picture of its first place, its name and how many places it holds. */
function SetRow({ title, count, art, open, onToggle }: { title: string; count: number; art: string; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`${title}, ${count}`}
      data-testid="shell-assets-row"
      className={`-mx-1.5 flex h-9 items-center gap-2.5 rounded-control px-1.5 text-left text-[12px] text-text outline-none hover:bg-panel-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${open ? 'font-medium' : ''}`}
      onClick={onToggle}
    >
      <span className="block h-7 w-9 shrink-0 overflow-hidden rounded-[4px] border border-line bg-panel-2">
        <PackThumbnailCanvas textureId={art} />
      </span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="font-mono text-[11px] font-normal text-text-3 tabular-nums">{count}</span>
      <ChevronRight aria-hidden strokeWidth={2} className={`size-3.5 shrink-0 text-text-3 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
    </button>
  );
}

/** The star in a tile's top left, where the dock draws it: seen on hover and focus, and always once starred. */
function StarButton({ starred, onClick }: { starred: boolean; onClick: () => void }) {
  const label = starred ? 'Remove from favourites' : 'Add to favourites';
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={label}
      data-testid="shell-assets-star"
      data-starred={starred ? '' : undefined}
      className={`absolute top-[3px] left-[3px] flex size-4 items-center justify-center rounded-[4px] bg-panel/85 text-text-2 outline-none before:absolute before:-inset-[3px] hover:text-text focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus group-focus-within/place:opacity-100 group-hover/place:opacity-100 ${
        starred ? '' : 'pointer-events-none opacity-0 group-focus-within/place:pointer-events-auto group-hover/place:pointer-events-auto'
      }`}
      onClick={onClick}
    >
      <Star aria-hidden strokeWidth={starred ? 0 : 2} className={`size-2.5 ${starred ? 'fill-current' : ''}`} />
    </button>
  );
}

/** The end of the tiles drawn so far: as it nears the list's edge, the next ones are asked for. */
function MoreTiles({ scroller, onNear }: { scroller: RefObject<HTMLDivElement | null>; onNear: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  // Watched afresh after every draw: an end still near once tiles were added asks again.
  useEffect(() => {
    if (!end.current || typeof IntersectionObserver === 'undefined') return;
    const near = new IntersectionObserver((hits) => hits.some((h) => h.isIntersecting) && onNear(), { root: scroller.current, rootMargin: '240px' });
    near.observe(end.current);
    return () => near.disconnect();
  });
  return <div ref={end} aria-hidden className="h-px" data-testid="shell-assets-more" />;
}

/** A prop already in the brush, with no card waiting to replace one: a second click on its tile only folds its members away. */
function inHand(id: string): boolean {
  const { tools, ui } = useStore.getState();
  return !ui.propReplaceIds && tools.activeTool === 'scatterBrush' && tools.settings.scatterBrush.assetIds.includes(id);
}

/**
 * The asset library, on demand at the right: right 12, top 68, 320 wide, its bottom 12
 * above the dock so it never covers it. Search, the views (All, Favourites, Recent, Used), a chip
 * per kind of art, then the art: a long kind as shelves of folded sets, one open at a time, a
 * short one as tiles in four columns under folding headings (floors by set, walls by kind). A
 * style's colours or a design's members share one tile that opens them in a row. A pick applies as
 * the old browser's did: a texture to the look of what the tool or the selection targets, a prop to the stamp.
 */
function AssetPanelBody({ chip }: { chip: AssetChip }) {
  const packs = useStore(useShallow((s) => s.packs.installedPacks));
  const layers = useStore((s) => s.layers);
  const recent = useStore((s) => s.assets.recentlyUsed);
  const favourites = useStore((s) => s.assets.favourites);
  const [query, setQuery] = useState('');
  const [view, setView] = useState<AssetView>('all');
  const [limit, setLimit] = useState(PAGE);
  // The last asset picked here, ringed with its style; and the style whose colours are open.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [openStyle, setOpenStyle] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState(() => openAssetRow(chip));
  const scroller = useRef<HTMLDivElement>(null);
  const folds = useFoldedHeadings();
  const openAssets = useShell((s) => s.openAssets);
  const close = useShell((s) => s.closeAssets);
  const isProp = isPropChip(chip);

  // The catalogue changes when packs install; the pack list is the signal.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const every = useMemo(() => assetTiles(chip, ''), [chip, packs]);
  const everySection = useMemo(() => assetSections(chip, every, every), [chip, every]);
  const found = useMemo(() => (query.trim() ? assetTiles(chip, query) : every), [chip, query, every]);
  const inView = useMemo(
    () => (view === 'all' ? [] : view === 'used' ? usedIds(layers) : view === 'recent' ? recent : favourites),
    [view, layers, recent, favourites],
  );
  const tiles = useMemo(() => viewTiles(chip, view, found, inView), [chip, view, found, inView]);
  const searching = !!query.trim();
  const sections = useMemo(
    () => (tiles === every ? everySection : assetSections(chip, tiles, every, searching)),
    [chip, tiles, every, everySection, searching],
  );
  const starred = useMemo(() => new Set(favourites.flatMap(starredIds)), [favourites]);
  const packName = (id: string) => packs.find((p) => p.packId === id)?.name ?? id;
  // A search or a view narrows the members a tile shows to those it finds.
  const narrowed = searching || view !== 'all';
  const wanted = useMemo(() => {
    const keys = new Set(tiles.map((t) => t.key));
    return (t: AssetTile) => keys.has(t.key);
  }, [tiles]);
  const places = (list: readonly AssetSection[]) => list.reduce((n, s) => n + s.cells.length, 0);
  const folded = !narrowed && places(everySection) > PAGE;
  const shelved = sections.some((s) => s.shelf && s.shelf !== OTHER_SHELF);

  /** Another search or view starts its list from the top. */
  const restart = () => {
    setLimit(PAGE);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const choose = (id: string) => {
    setPicked(id);
    pick(id);
  };
  const toggleRow = (key: string) => {
    const next = openRow === key ? null : key;
    setOpenRow(next);
    rememberOpenAssetRow(chip, next);
    setLimit(PAGE);
  };
  /** Stars the member shown, or takes every star off the place, so a filled star always clears. */
  const toggleStar = (members: readonly AssetTile[], shown: AssetTile) => {
    const { toggleFavourite } = useStore.getState();
    const ids = new Set(members.map((t) => t.id));
    const stars = favourites.filter((f) => starredIds(f).some((id) => ids.has(id)));
    if (stars.length > 0) stars.forEach(toggleFavourite);
    else toggleFavourite(shown.id);
  };

  // The open set stands at the top of the list, when it is opened and when the library comes back to it.
  useLayoutEffect(() => {
    const box = scroller.current;
    const row = folded && openRow ? box?.querySelector('[data-testid="shell-assets-row"][aria-expanded="true"]') : null;
    if (box && row) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 4;
  }, [folded, openRow]);

  /** The member a place's tile shows, and what a click on it picks. */
  const shownOf = (c: StyleCell<AssetTile>): AssetTile =>
    c.kind === 'one' ? c.item : shownMember(c.members, (t) => t.id, picked, lastStyleColour(c.key), narrowed ? wanted : undefined).item;

  // Every picture drawn counts toward the page, a folded set's row as one, so a folded heading costs
  // nothing. The page ends inside a heading's tiles or before the next heading, never at an open
  // heading with nothing under it: what is left waits until the list is scrolled near its end.
  let budget = limit - (folded ? sections.length : 0);
  let more = false;
  const drawn: (AssetSection & { title: string; foldId: string; open: boolean; count: number; art: string; cut: boolean })[] = [];
  for (const s of sections) {
    if (!folded && budget <= 0) {
      more = true;
      break;
    }
    // A pack's id as words: gg-forge reads Gg forge, shown in capitals.
    const title = s.heading ?? setHeading(packName(s.packId));
    const foldId = `assets:${chip}:${s.shelf ? `${s.shelf}:` : ''}${title}`;
    const open = narrowed || (folded ? s.key === openRow : !folds.has(foldId));
    const cells = open ? s.cells.slice(0, Math.max(0, budget)) : [];
    const cut = open && cells.length < s.cells.length;
    budget -= cells.length;
    drawn.push({ ...s, title, foldId, open, cells, count: s.cells.length, art: shownOf(s.cells[0]).id, cut });
  }
  // A search runs best match first across the shelves, so it is one run under no shelf.
  const shelves: { shelf: string | undefined; sections: typeof drawn }[] = [];
  for (const s of drawn) {
    const shelf = searching ? undefined : s.shelf;
    const last = shelves[shelves.length - 1];
    if (last && last.shelf === shelf) last.sections.push(s);
    else shelves.push({ shelf, sections: [s] });
  }
  const moreTiles = <MoreTiles scroller={scroller} onNear={() => setLimit((n) => n + PAGE)} />;

  const cell = (c: StyleCell<AssetTile>, heading: string) => {
    const members = cellMembers(c);
    const shown = shownOf(c);
    const on = picked !== undefined && members.some((t) => t.id === picked);
    const expanded = c.kind === 'style' && openStyle === c.key;
    const noun = isProp && c.kind === 'style' && !c.members.every((m) => getCatalogEntry(m.item.id)?.colour === m.colour) ? 'variants' : 'colours';
    const tile =
      c.kind === 'one' ? (
        <Tile
          key={shown.key}
          name={nameUnder(shown.name, heading)}
          title={shown.title ?? shown.name}
          active={isProp ? on : undefined}
          className={WRAP_NAMES}
          data-asset={shown.id}
          onClick={() => choose(shown.id)}
        >
          <PackThumbnailCanvas textureId={shown.id} />
          {chip === 'props' ? <LightPropBadge assetId={shown.id} /> : null}
        </Tile>
      ) : (
        <StyleTile
          key={c.key}
          styleKey={c.key}
          style={c.style}
          name={nameUnder(c.style, heading)}
          art={shown.id}
          assetId={shown.id}
          count={members.length}
          noun={noun}
          fit={isProp ? 'contain' : 'cover'}
          active={on}
          expanded={expanded}
          onClick={() => {
            setOpenStyle(expanded && on ? null : c.key);
            if (expanded && on && isProp && inHand(shown.id)) return;
            rememberStyleColour(c.key, c.members.find((m) => m.item === shown)!.colour);
            choose(shown.id);
          }}
        >
          {chip === 'props' ? <LightPropBadge assetId={shown.id} left /> : null}
        </StyleTile>
      );
    return [
      isProp ? (
        <div key={c.kind === 'one' ? shown.key : c.key} className="group/place relative w-14">
          {tile}
          <StarButton starred={members.some((t) => starred.has(t.id))} onClick={() => toggleStar(members, shown)} />
        </div>
      ) : (
        tile
      ),
      c.kind === 'style' && expanded ? (
        <StyleColours
          key={`${c.key}:colours`}
          style={c.style}
          noun={noun}
          columns={isProp}
          fit={isProp ? 'contain' : undefined}
          colours={c.members.map((m) => ({ value: m.item.id, colour: m.colour, art: m.item.id, name: m.item.title }))}
          // The row marks the colour the tile shows, so the two agree while a search shows another
          // colour than the one picked; nothing is picked by it.
          value={on || narrowed ? shown.id : undefined}
          onPick={(id) => {
            rememberStyleColour(c.key, c.members.find((m) => m.item.id === id)?.colour ?? '');
            choose(id);
          }}
        />
      ) : null,
    ];
  };

  return (
    <FloatBox
      className="absolute top-[68px] right-3 bottom-[164px] z-20 flex w-[320px] flex-col overflow-hidden p-0"
      data-testid="shell-assets"
      data-chip={chip}
      data-chrome
      role="complementary"
      aria-label="Assets"
    >
      <PanelHeader title="Assets">
        <span className="font-mono text-[11px] text-text-3 tabular-nums" data-testid="shell-assets-count">
          {places(sections)}
        </span>
        <IconKeyButton size={26} icon={X} label="Close assets" data-tip="Close assets" data-tip-side="bottom" onClick={close} />
      </PanelHeader>
      <div className="flex flex-col gap-2 border-b border-line px-3 py-2.5">
        <label className="relative block">
          <Search aria-hidden strokeWidth={1.75} className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-text-3" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              restart();
            }}
            placeholder="Search"
            aria-label="Search assets"
            className="pl-7"
          />
        </label>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Show" data-testid="shell-assets-views">
          {assetViews(chip).map((v) => (
            <Chip
              key={v.id}
              pressed={v.id === view}
              data-view={v.id}
              onPressedChange={() => {
                setView(v.id);
                restart();
              }}
            >
              {v.label}
            </Chip>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-line px-3 py-2" role="group" aria-label="Kind">
        {ASSET_CHIPS.map((c) => (
          <Chip key={c.id} pressed={c.id === chip} onPressedChange={() => openAssets(c.id)}>
            {c.label}
          </Chip>
        ))}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 pt-2.5 pb-3">
        {drawn.length === 0 && (
          <p className="py-6 text-center text-[12px] text-text-3" data-testid="shell-assets-empty">
            {query.trim()
              ? `Nothing matches “${query.trim()}”.`
              : view !== 'all'
                ? EMPTY[view]
                : chip === 'lights'
                  ? 'No pack has light art yet.'
                  : 'No pack installed has this kind of art.'}
          </p>
        )}
        {shelves.map((group) => (
          <div key={group.shelf ?? ''} data-shelf={group.shelf} className={`mb-4 flex flex-col last:mb-0 ${folded ? '' : 'gap-3'}`}>
            {shelved && group.shelf ? <ShelfCaption title={group.shelf} /> : null}
            {group.sections.map((s) => (
              <section key={s.key} className={`flex flex-col ${folded ? 'first-of-type:mt-1' : 'gap-1.5'}`} data-pack={s.packId} data-heading={s.title}>
                {folded ? (
                  <SetRow title={s.title} count={s.count} art={s.art} open={s.open} onToggle={() => toggleRow(s.key)} />
                ) : narrowed ? (
                  <Caption>{s.title}</Caption>
                ) : (
                  <FoldHeading title={s.title} open={s.open} onToggle={() => setHeadingFolded(s.foldId, s.open)} />
                )}
                {s.cells.length > 0 ? (
                  <div className={`grid grid-flow-row-dense grid-cols-4 justify-between gap-y-2 ${folded ? 'pt-1.5 pb-3' : ''}`}>{s.cells.flatMap((c) => cell(c, s.title))}</div>
                ) : null}
                {s.cut ? moreTiles : null}
              </section>
            ))}
          </div>
        ))}
        {more && !drawn.some((s) => s.cut) ? moreTiles : null}
      </div>
    </FloatBox>
  );
}

export function AssetPanel() {
  const chip = useShell((s) => s.assets);
  if (!chip) return null;
  // A new chip starts the search afresh.
  return <AssetPanelBody key={chip} chip={chip} />;
}
