# Handouts: architecture

A browser-only tool for tabletop handouts. No server, no accounts, no router: one page, React state, IndexedDB for storage.

## HLD

```
┌──────────────────────────── Browser ─────────────────────────────┐
│                                                                   │
│  App.tsx (state owner)                                            │
│   ├─ Home.tsx ........ library grid + 9 "start a handout" tiles   │
│   └─ Edit view                                                    │
│       ├─ Panel.tsx ... sections list (drag reorder), paper/ink    │
│       ├─ Sheet.tsx ... the card itself (front/back, auto-fit)     │
│       │    └─ Edit.tsx  inline click-to-edit text, markdown       │
│       └─ Dock ........ "add section" bar                          │
│                                                                   │
│  cards.ts ... pure domain model: types, templates, mutations,     │
│               untrusted-input validation, v1 converter, 5e maths  │
│                                                                   │
│  sheet.css .. the card's look, self-contained (screen, print, PNG) │
│  styles.css . the studio: layout on @dnd/ui tokens, light + dark  │
│                                                                   │
│  Storage: IndexedDB key "cards" (idb-keyval)                       │
│  I/O:     Save file / Open file (JSON) · Print→PDF · PNG export   │
└───────────────────────────────────────────────────────────────────┘
```

Stack: React 19, Vite 7, TypeScript 5.9, Tailwind 3, vitest. Runtime deps: `@dnd/ui` (the workspace design system: tokens, Base UI controls, lucide icons, toast), `sonner`, `idb-keyval`, `marked` + `dompurify`, `html-to-image`, Fontsource fonts.

## Studio and card styles

The studio and the card are styled apart, so the theme and Tailwind never reach a handout.

- **Studio.** `main.tsx` calls `initTheme()` before the first render and wraps the app in the shared `TooltipProvider` and a sonner `Toaster`. `styles.css` imports the shared fonts, tokens, animations, colour-picker and toast CSS, then Tailwind's base, utilities and variants, then the layout and the few local controls, all on the tokens. The `dark` class on `<html>` (the shared `gg-theme` setting) switches every studio surface. `tailwind.config.ts` uses the `@dnd/ui` preset and scans `../packages/ui/src` too. `controls.tsx` holds the tooltip wrapper and the theme switch.
- **Card.** `sheet.css`, imported after `styles.css`, holds every rule that draws a sheet, each under `.sheet`. It pins what a reset or Tailwind's base would change (box sizing, margins, list bullets, heading sizes, image display, font, colour), with `:where()` so the pins stay weaker than the card's own rules. It uses no studio variable and sets `color-scheme: light`, so paper stays paper in dark mode. Hiding empty fields and editing controls is done here too, weakly; the studio's `.canvas` rules show them again while editing.

## Data model (`src/cards.ts`)

```
Card { id, type: CardType, twoSided, tint, tintStrength, head, body, lettering,
       textSize, sides: [front: Section[], back: Section[]] }
Section { id, kind: Kind, align?, text: Record<field,string>, hints, rows: Row[] }
```

- `CardType` (9): item, location, person, personStat, monster, spell, letter, notice, blank. Each is only a template (`TEMPLATES`) of starting sections.
- `Kind` (9): title, text, details, entries, vitals, scores, image, divider, signoff. `FIELDS` lists each kind's text fields, with enum values where a field is constrained.
- The back side is kept while `twoSided` is off.
- `textSize` is a percentage, 70 to 140 in steps of 5, or 0 for automatic. Cards saved without it load as automatic.
- Mutations are pure `Card → Card` functions: `insertSection` (after a section, else at the end of a given side), `moveSection`, `moveSections` (several as one block in card order, to an index counted in the target side as it is now), `changeSection`, `removeSection`, `removeSections`.
- Rules helpers: `modifier(score)`, `challenge(cr)` (XP + proficiency bonus).

## LLD: key flows

**Load.** `get('cards')` → `toCards(stored ?? examples.json)`. If IndexedDB can't be read, examples load, saving stays off (`canSave` ref) so nothing gets overwritten, and a notice asks for Save file.

**Edit → persist.** Every change goes through `history.commit(nextCards)` → `setCards`. A 300 ms debounced effect writes the whole array to IndexedDB and shows a "saved" time.

**Undo/redo** (`useHistory`). Keeps whole snapshots, up to 100. `shape()` hashes everything except the words: if only text changed and the last commit was under 1 s ago, it joins the same undo step. Cmd/Ctrl+Z goes to the app unless a text field is focused.

**Inline editing** (`Edit.tsx`). `EditingContext` passes `card`/`update`/selection down to the sheet. Text renders as markdown via `marked`, sanitised by DOMPurify with a fixed tag allowlist.

**Selection and the side added to** (`App.tsx`). `selected` is the section the toolbar is on; `picked` is every picked section, it included. Both are filtered against the card at render, so ids gone after undo or remove drop out. `side` is the side new sections go to: the selected section's side, else the last one chosen by clicking a sheet outside its sections, a FRONT/BACK header in the Sections list, or switching Back side on while the back is empty. Opening a card or switching Back side off goes back to the front. The dock passes it to `insertSection` and `placeStatBlock`, which use it only when nothing is selected.

**Sections list** (`Panel.tsx`). A plain click selects one row, Shift-click the run from the selected row in list order across both sides, Ctrl or Cmd-click one more or one fewer. Dragging a picked row moves every picked section, an unpicked row only itself. The drop goes before a row in its upper half and after it in its lower half; the rest of a side's list (the room under its last row, an empty side's message) drops at its end. Each drop is one `moveSections` and one undo step. Two or more picked show a bar with Move to back, Move to front (both append in card order), Remove and clear (also Escape).

**Auto-fit** (`CardSheets` in `Sheet.tsx`). `LAYOUTS[type]` is a ladder of (width, height, font scale, columns). A layout effect tries each one until every side fits, then sets both sides to the same whole-pixel height so print never spills onto a second page. With a text size set (`--text-size` inline on the sheet, read by `--fs`), the ladder is each distinct paper size once at scale 1, smallest first, so the size asked for is the size printed and a larger one moves to larger paper. Fonts finishing loading, focus and blur trigger a refit. The size goes up through `onSize`, and only when it changes.

**Stat block from the SRD.** `tools/make-srd.mjs`, run by hand, fetches the 5e-srd-api monster files for SRD 5.1 and 5.2 at a pinned commit and writes `src/srd/srd-5.1.json` and `src/srd/srd-5.2.json`: per monster only the name, rating, type line, vitals, scores, detail rows and entry rows, already worded as the card prints them (usage limits in the entry names, ratings as "1/4", the rules' labels such as *Hit:* in italics, the legendary actions intro line, 5.2 spell lists put back under Spellcasting with "(level N version)" from the spell file). The files are committed, so the build needs no network. In the dock, `StatBlockPicker.tsx` opens a Popover with a search field (combobox over a listbox), a 5.1/5.2 switch remembered in localStorage, and the list. Each version's file loads with a dynamic `import()` the first time it's shown, so each is its own lazy chunk; a failed load is a toast. Picking calls `statBlockSections` (`src/srd/srd.ts`), which makes ordinary sections laid out like the example monsters, then App's `addStatBlock` runs `placeStatBlock` (`cards.ts`) in one `history.commit` and selects the new title. `placeStatBlock`, with a section selected, replaces a shown side that is an untouched stat block template (`isUntouchedStatBlock`, the selected section's side first), else inserts after the selected section; with none selected it replaces the side being added to if that side is an untouched template, else appends to it; and it gives an empty title on the other side the monster's name.

**Paper.** One vellum scan in three aspect ratios (`paperUrl(ratio)`). Tint is an SVG `feFlood` + multiply filter per sheet.

**Export.**
- Print/PDF: on `beforeprint`, inject `@page { size: Wpx Hpx; margin: 0 }` from the largest sheet. The print block hides the studio and sets `color-scheme: light`, so a dark studio still prints the card on a plain page.
- PNG: `sheetToPng` clones the sheet into an SVG `foreignObject` with one `<style>`: the fonts the sheet uses (html-to-image's `getFontEmbedCSS`, embedded as data) plus `sheet.css` imported as text (`?inline`). No studio rule travels, so the export is the same in light and dark. pixelRatio 3 ≈ 288 dpi, one file per side.
- Save file: JSON download of the cards. Open file: `JSON.parse` → `toCards` → new ids, so an opened file never replaces an existing handout.

**Trust boundary.** `toCard`/`toSection` treat storage and files as untrusted. They whitelist types and kinds, check hex colours, accept only `data:image/(png|jpeg|webp);base64` images, clamp numbers and fill defaults. First-version cards (`statblock`/`npc`/`letter`) go through `fromOld`.

## Files

| File | Lines | Role |
|---|---|---|
| `cards.ts` | 322 | Domain model, templates, validation, migration, where a stat block lands |
| `Sheet.tsx` | 382 | Card rendering, section views and toolbar, auto-fit |
| `App.tsx` | 311 | State, history, persistence, print/PNG/file I/O |
| `Panel.tsx` | 195 | Side panel + Dock (sizes itself to fit) |
| `Edit.tsx` | 100 | Inline editor + markdown |
| `Home.tsx` | 69 | Library and new-handout picker |
| `controls.tsx` | 24 | Tooltip wrapper, theme switch, shared class strings |
| `png.ts`, `image.ts` | 58 | PNG export, image upload to data URL |
| `sheet.css` | 116 | The card's styles, self-contained |
| `styles.css` | 216 | Studio layout and local controls on the shared tokens |
| `cards.test.ts` | 175 | vitest: rules maths, mutations, file check, where a stat block lands |
| `StatBlockPicker.tsx` | 98 | The dock's Stat block tile and its monster picker |
| `srd/srd.ts` | 45 | SRD monster type, lazy loaders per version, monster to sections |
| `srd/srd-5.1.json`, `srd/srd-5.2.json` | 334, 341 monsters | Made by `tools/make-srd.mjs`; each is a lazy chunk |
| `srd/srd.test.ts` | 80 | vitest: the SRD mapping against the example monsters, ratings, usage limits |
| `tools/make-papers.py` | 108 | Offline: makes the three vellum crops |
| `tools/make-srd.mjs` | 121 | By hand: makes the two SRD monster files from 5e-srd-api at a pinned commit |
