import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import {
  Chip,
  FloatBox,
  IconKeyButton,
  PanelHeader,
  SecondaryButton,
  Tile,
  Input,
} from '@dnd/ui';
import { useStore } from '@/store/store';
import { undoManager } from '@/store/undoManager';
import { createSwapPropCommand } from '@dnd/core/src/store/propEdits';
import { PackThumbnailCanvas } from '@/editor/PackThumbnailCanvas';
import { pickAssetForTool, setHeading } from '@/editor/models/assetStrip';
import { nameUnder, shownMember, type StyleCell } from '@/editor/models/styleGroups';
import { FoldHeading, StyleColours, StyleTile, WRAP_NAMES } from '@/editor/StyleSwatches';
import { lastStyleColour, rememberStyleColour, setHeadingFolded, useFoldedHeadings } from '@/editor/viewPrefs';
import { LightPropBadge } from '@/editor/families/objects/LightPropBadge';
import { useShell } from '@/editor/shell/shellStore';
import { ASSET_CHIPS, assetSections, assetTiles, usedIds, type AssetChip, type AssetSection, type AssetTile } from './assetModel';

/** Tiles drawn before "Show more": every tile draws its own thumbnail. */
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

/**
 * The asset library, on demand at the right: right 12, top 68, 320 wide, its bottom 12
 * above the dock so it never covers it. Search, a chip per kind of art, Used, then the tiles
 * in four columns under folding headings (floors and props by set, walls by kind), a style's
 * colours on one tile that opens them in a row. A pick applies as the old browser's did: a texture to the
 * look of what the tool or the selection targets, a prop to the stamp.
 */
function AssetPanelBody({ chip }: { chip: AssetChip }) {
  const packs = useStore(useShallow((s) => s.packs.installedPacks));
  const layers = useStore((s) => s.layers);
  const [query, setQuery] = useState('');
  const [used, setUsed] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  // The last asset picked here, ringed with its style; and the style whose colours are open.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [openStyle, setOpenStyle] = useState<string | null>(null);
  const folds = useFoldedHeadings();
  const openAssets = useShell((s) => s.openAssets);
  const close = useShell((s) => s.closeAssets);

  // The catalogue changes when packs install; the pack list is the signal.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const every = useMemo(() => assetTiles(chip, ''), [chip, packs]);
  const found = useMemo(() => (query.trim() ? assetTiles(chip, query) : every), [chip, query, every]);
  const onMap = useMemo(() => usedIds(layers), [layers]);
  const tiles = useMemo(() => (used ? found.filter((t) => onMap.has(t.id)) : found), [used, found, onMap]);
  const sections = useMemo(() => assetSections(chip, tiles, every), [chip, tiles, every]);
  const packName = (id: string) => packs.find((p) => p.packId === id)?.name ?? id;
  // A search or Used narrows the colours a style's tile shows to those it finds.
  const narrowed = !!query.trim() || used;
  const wanted = useMemo(() => {
    const keys = new Set(tiles.map((t) => t.key));
    return (t: AssetTile) => keys.has(t.key);
  }, [tiles]);
  const choose = (id: string) => {
    setPicked(id);
    pick(id);
  };

  // Every place drawn counts toward the page, so a folded heading costs nothing; a search opens
  // every heading it finds in. The page ends inside a heading's tiles or before the next heading,
  // never at an open heading with nothing under it: what is left waits for Show more.
  let budget = limit;
  let more = false;
  const drawn: (AssetSection & { title: string; foldId: string; open: boolean })[] = [];
  for (const s of sections) {
    if (budget <= 0) {
      more = true;
      break;
    }
    // A pack's id as words: gg-forge reads Gg forge, shown in capitals.
    const title = s.heading ?? setHeading(packName(s.packId));
    const foldId = `assets:${chip}:${title}`;
    const open = narrowed || !folds.has(foldId);
    const cells = open ? s.cells.slice(0, budget) : [];
    if (cells.length < (open ? s.cells.length : 0)) more = true;
    budget -= cells.length;
    drawn.push({ ...s, title, foldId, open, cells });
  }

  const cell = (c: StyleCell<AssetTile>, heading: string) => {
    if (c.kind === 'one') {
      const t = c.item;
      return [
        <Tile key={t.key} name={nameUnder(t.name, heading)} title={t.name} className={WRAP_NAMES} data-asset={t.id} onClick={() => choose(t.id)}>
          <PackThumbnailCanvas textureId={t.id} />
          {chip === 'props' ? <LightPropBadge assetId={t.id} /> : null}
        </Tile>,
      ];
    }
    const shown = shownMember(c.members, (t) => t.id, picked, lastStyleColour(c.key), narrowed ? wanted : undefined);
    const expanded = openStyle === c.key;
    const on = picked !== undefined && c.members.some((m) => m.item.id === picked);
    return [
      <StyleTile
        key={c.key}
        styleKey={c.key}
        style={c.style}
        name={nameUnder(c.style, heading)}
        art={shown.item.id}
        count={c.members.length}
        active={on}
        expanded={expanded}
        onClick={() => {
          setOpenStyle(expanded && on ? null : c.key);
          rememberStyleColour(c.key, shown.colour);
          choose(shown.item.id);
        }}
      />,
      expanded ? (
        <StyleColours
          key={`${c.key}:colours`}
          style={c.style}
          colours={c.members.map((m) => ({ value: m.item.id, colour: m.colour, art: m.item.id }))}
          // The row marks the colour the tile shows, so the two agree while a search shows another
          // colour than the one picked; nothing is picked by it.
          value={on || narrowed ? shown.item.id : undefined}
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
          {tiles.length}
        </span>
        <IconKeyButton size={26} icon={X} label="Close assets" onClick={close} />
      </PanelHeader>
      <div className="flex flex-col gap-2 border-b border-line px-3 py-2.5">
        <div className="flex items-center gap-1.5">
        <label className="relative block min-w-0 flex-1">
          <Search aria-hidden strokeWidth={1.75} className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-text-3" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
            placeholder="Search"
            aria-label="Search assets"
            className="pl-7"
          />
        </label>
          <Chip pressed={used} onPressedChange={setUsed}>
            Used
          </Chip>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Kind">
          {ASSET_CHIPS.map((c) => (
            <Chip key={c.id} pressed={c.id === chip} onPressedChange={() => openAssets(c.id)}>
              {c.label}
            </Chip>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-2.5 pb-3">
        {drawn.length === 0 && (
          <p className="py-6 text-center text-[12px] text-text-3" data-testid="shell-assets-empty">
            {query.trim()
              ? `Nothing matches “${query.trim()}”.`
              : used
                ? 'Nothing of this kind is on the map yet.'
                : chip === 'lights'
                  ? 'No pack has light art yet.'
                  : 'No pack installed has this kind of art.'}
          </p>
        )}
        {drawn.map((s) => (
          <section key={s.key} className="mb-3 flex flex-col gap-1.5 last:mb-0" data-pack={s.packId} data-heading={s.title}>
            <FoldHeading title={s.title} open={s.open} onToggle={() => setHeadingFolded(s.foldId, s.open)} />
            {s.open && s.cells.length > 0 ? (
              <div className="grid grid-flow-row-dense grid-cols-4 justify-between gap-y-2">{s.cells.flatMap((c) => cell(c, s.title))}</div>
            ) : null}
          </section>
        ))}
        {more && (
          <SecondaryButton className="mt-2 w-full justify-center" onClick={() => setLimit((n) => n + PAGE)}>
            Show more
          </SecondaryButton>
        )}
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
