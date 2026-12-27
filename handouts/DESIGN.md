---
name: Handouts
description: A drafting-board studio for typing tabletop handouts onto tinted vellum.
colors:
  # Studio colours are the @dnd/ui tokens (packages/ui/src/theme/tokens.css), light values shown.
  # Each has a dark value under the `dark` class; nothing here is defined twice.
  ink: "#1b1b1b"
  on-ink: "#ffffff"
  ink-hover: "#383838"
  text: "#1b1b1b"
  text-2: "#4d4d4d"
  text-3: "#6b6b6b"
  bg: "#f2f2f2"
  dot: "#c6c6c6"
  panel: "#ffffff"
  panel-2: "#f7f7f7"
  panel-3: "#ebebeb"
  line: "#e0e0e0"
  line-strong: "#c2c2c2"
  focus: "rgb(27 27 27 / 0.14)"
  danger: "#b3261e"
  # Card-owned colours. They never change with the theme.
  oxblood-ink: "#7d1f2a"
  umber-ink: "#2a1d14"
  tint-bone: "#e9d9b8"
  tint-ash: "#d9d2c7"
  tint-moss: "#cfd6b8"
  tint-rose: "#e8c9c0"
  tint-tide: "#c5cfd8"
  tint-smoke: "#b8a58a"
  singe: "#6b3812"
  char: "#2b1206"
typography:
  studio-display:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "clamp(40px, 6vw, 64px)"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.03em"
  studio-title:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.4
  studio-body:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
  studio-label:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "10px"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "0.04em"
  studio-measure:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.3
    fontFeature: "tnum"
  sheet-title:
    fontFamily: "Cinzel Decorative, Alegreya, serif"
    fontSize: "calc(var(--fs) * 1.85)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "0"
  sheet-heading:
    fontFamily: "Cinzel Decorative, Alegreya, serif"
    fontSize: "calc(var(--fs) * 1.25)"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "0.01em"
  sheet-body:
    fontFamily: "Alegreya, serif"
    fontSize: "var(--fs)"
    fontWeight: 400
    lineHeight: 1.32
    fontFeature: "lnum"
  lettering-brush:
    fontFamily: "Mayonice, cursive"
    fontSize: "1.42em"
    fontWeight: 400
    lineHeight: 1.32
  lettering-typewriter:
    fontFamily: "Special Elite, monospace"
    fontSize: "1.04em"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  key: "4px"
  control: "6px"
  float: "8px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "6px"
  md: "12px"
  panel: "14px"
  gutter: "16px"
  dot-grid: "20px"
components:
  # The studio's controls are @dnd/ui components; sizes are theirs.
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "28px"
  button-primary-hover:
    backgroundColor: "{colors.ink-hover}"
  button-outline:
    textColor: "{colors.text-2}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "28px"
  button-outline-hover:
    backgroundColor: "{colors.panel-2}"
  button-icon:
    textColor: "{colors.text-2}"
    rounded: "{rounded.control}"
    size: "28px"
  input-search:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "28px"
  chip-type:
    textColor: "{colors.text-2}"
    typography: "{typography.studio-measure}"
    rounded: "{rounded.key}"
    padding: "4px 6px"
  panel-float:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.float}"
  segmented-selected:
    backgroundColor: "{colors.panel-3}"
    textColor: "{colors.text}"
    height: "22px"
---

# Design System: Handouts

## Overview

**Creative North Star: "The Drafting Board"**

Handouts is two worlds held strictly apart. The studio is a drafting board in greys, built on `@dnd/ui`, the design system goodgobl.in's Canvas and Table share: its tokens, its fonts (IBM Plex Sans for words, Plex Mono for measures), its Base UI controls and its light and dark themes. It carries no accent colour. Ink marks the primary action and the current selection, and nothing else in the chrome has a hue.

Every colour on screen belongs to the handout. The sheet is a single scanned vellum, tinted per card, with heading and body ink chosen per card, Cinzel Decorative titles, Alegreya text, and pictures burnt into the paper. The board stays neutral so the handout is the only warm, coloured thing in view, and so a tint or ink choice reads truthfully against a grey that never competes. In dark mode the board, panels and text turn dark; the paper does not.

The studio is dense and quiet, closer to a design tool than a website: 13px body text, 28px controls, hairline section breaks, measures in mono. The sheet is the opposite. It is generous, inked, and physical, and the editing chrome that touches it is scoped so it never leaks into a print or PNG.

**Key Characteristics:**
- Dotted board (20px dot grid) under panels that float with the shared hairline, 8px radius and float shadow.
- Ink is the only emphasis in the studio: primary action, selection ring, switch-on, drop indicator. It is near-black in light and near-white in dark.
- Plex Sans for UI words, Plex Mono strictly for measures (sizes, counts, hex values, timestamps, shortcuts).
- One vellum scan per sheet, multiplied with a per-card tint; per-card heading and body ink.
- Four final card faces: Cinzel Decorative titles, Alegreya text, Mayonice or Special Elite as per-card lettering.

## Colors

A colourless studio around a coloured artefact: the shared neutral tokens for the tool, oxblood, umber and six paper tints for the handout.

### Studio (shared tokens)
- **Ink** (`--ink`, with `--on-ink` and `--ink-hover`): The studio's only emphasis. Primary buttons ("Export PNG", "New handout"), the 1px inset ring on the current library item and section, the switch when on, drag-drop indicators.
- **Board** (`--bg`) with **Dot** (`--dot`): The ground, a 1px radial dot every 20px.
- **Panel** (`--panel`, `--panel-2`, `--panel-3`): Floating surfaces, then hover washes, then pressed cells and the status strip.
- **Lines** (`--line`, `--line-strong`): Panel borders and dividers use `line`; the type chip, the home page bars and the dashed Blank tile use `line-strong`.
- **Text** (`--text`, `--text-2`, `--text-3`): Words, secondary control text, supporting text and measures.
- **Focus** (`--focus`): The 2px focus outline, the system's own.
- **Danger** (`--danger`): Destructive actions (Delete handout, remove section, the "No tint" slash) and status warnings only. Never decoration.

`color-scheme` follows the theme, so native scrollbars and form parts turn dark with the rest.

### Handout palette (card-owned, not studio tokens)
- **Oxblood Ink** (oxblood-ink): Default heading ink: titles, section headings, dividers, stat labels, table rules (via `color-mix` of the heading ink).
- **Umber Ink** (umber-ink): Default body ink.
- **Paper tints**: Bone, Ash, Moss, Rose, Tide, Smoke (tint-bone through tint-smoke), offered as presets beside a colour picker; tint strength 0–100, default 40.
- **Singe** and **Char**: Fixed colours inside the burnt-picture filter, the scorched halo and the dark burnt edge.

### Named Rules
**The No Accent Rule.** The studio has no accent colour. Emphasis is ink on panel; hue is reserved for the handout. If a control needs to stand out, make it ink, not coloured.

**The Card Owns Colour Rule.** Paper tint, heading ink and body ink are per-card data, set in the inspector and stored on the card. Sheet styles read them as `--head` and `--body`; no sheet rule hardcodes an ink.

**The Paper Stays Paper Rule.** Cards, card thumbnails, the template drawings on the home page and exports look the same in both themes. Marks drawn straight on the paper while editing (hover wash, the ring on the field being typed in, the selected section's outline) keep the light ink, because the paper behind them never darkens. Controls that float over the paper (the section toolbar, row tools, "Add a picture") are studio panels and follow the theme.

## Typography

**Studio Font:** IBM Plex Sans (with system-ui), from `@dnd/ui/theme/fonts.css`
**Measure Font:** IBM Plex Mono (with ui-monospace), from the same file
**Card Fonts (final):** Cinzel Decorative titles, Alegreya text, Mayonice and Special Elite as per-card lettering.

**Character:** The studio speaks in a plain engineering sans and a mono for numbers; the card speaks in an inked decorative capital face over a warm humanist book serif. The two never mix: no Plex on a sheet, no card face in the chrome except as a live preview of a lettering choice.

### Hierarchy
- **Studio Display** (400, clamp 40–64px, lh 1, -0.03em): The home page title only, with an italic phrase in the same face.
- **Studio Title** (600, 14px / 13px): The handout name in the title tag, home section bars. Panel heads use the shared panel header.
- **Studio Body** (400, 13px, lh 1.4): Panel text and list rows. Shared controls keep their own 11–12px.
- **Studio Label** (500, 10px, 0.04em, uppercase): Inspector and dock group names (Paper · vellum, Ink, Lettering, Text, Facts, Picture), the shared caption. These are the section headings of the panel, not decoration above another heading.
- **Studio Measure** (Plex Mono 400, 11px, tabular): Card sizes, side counts, hex values, save time, sheet captions above the board.
- **Sheet Title** (Cinzel Decorative 700, 1.85 × --fs, lh 1.15): Card names; 3.2 × --fs for the notice's lead title.
- **Sheet Heading** (Cinzel Decorative 700, 1.25 × --fs, lh 1.25): Section headings on the card.
- **Sheet Body** (Alegreya 400, --fs, lh 1.32, lining numerals): All card text, italics for subtitles, quotes and entry names, 700 for strong.
- **Lettering** (Mayonice at 1.42em, lh 1.32, or Special Elite at 1.04em, lh 1.45): Replaces the body hand per card. Titles, stats and seals keep their faces. Bold in these hands becomes an underline.

### Named Rules
**The Cinzel As Typed Rule.** Titles are set in Cinzel Decorative exactly as the user types them, never text-transformed. Its lowercase letters are small capitals, so mixed case is the design. It runs wider than the old title face, so titles sit a size smaller with more leading, which keeps every example card on the same paper size.

**The Font Files Rule.** Plex comes from `@dnd/ui`'s fonts file; I import only its 400 italic myself, for the home title. Cinzel Decorative (700), Special Elite and Alegreya come from Fontsource, imported in `main.tsx`. Mayonice ships as its original TTF in `src/fonts`.

**The Mono Is For Measures Rule.** Plex Mono is used for numbers and measures (sizes, counts, hex, time, shortcuts) and nothing else.

**The --fs Rule.** Every type size inside a sheet derives from `--fs` (`--base` per card type × `--scale` × `--text-size`), as a multiple of `--fs` or in `em`. That is how `--scale` shrinks a long card evenly, and how the card's Text size (set inline beside the ink, 1 when automatic) grows or shrinks all of it. Card bases: item 11.5px, spell 13px, location/person/blank 14px, monster, letter and notice 15px.

**The No Font Shorthand Rule.** Never write the `font` shorthand with `var()` in `sheet.css`. PNG export carries that file as text into an SVG and browsers drop that combination there. Use `font-family`, `font-size` and `line-height` separately. (The shorthand is fine in `styles.css`.)

## Layout

The editor is a full-viewport grid on the board: title tag top left, undo, redo, the theme switch and Print/Export top right, library (252px) left, inspector (292px) right, the canvas between them with front and back sheets side by side (28px apart), the section dock floating under the sheets, and a 30px status strip across the bottom. Outer padding and column gaps are 16px; row gaps are 12px. Panels pad 14px; lists and rows step in 6px and 10px.

Captions above each sheet ("Front · players", "4 × 6 in") are Plex Mono in `text-3`, drawn from data attributes, so they sit on the board, not on the paper. On a two-sided card the label of the side new sections go to reads in `text`.

Below 1000px the grid collapses to one column: title, actions, canvas, dock (sized to fit, as below), inspector, library (max 340px), status. Below 700px a two-sided card stacks front over back.

The home page is a 1100px column: display title, one-line lede, then hairline-topped bars over auto-fill grids of 176px-minimum cards, 12px gaps. The theme switch and Open file sit top right.

## Elevation & Depth

Flat panels lifted just off the board. Floating surfaces use the shared float shadow; sheets use drop-shadows so the paper's own silhouette casts them. There are no hard or offset shadows.

### Shadow Vocabulary
- **Float** (`--e-shadow`): Every studio panel: title tag, actions, library, inspector, dock, the section toolbar, row tools and the "Add a picture" chip.
- **Sheet on board** (`filter: drop-shadow(0 1px 1px #0000002e) drop-shadow(0 8px 14px #0000001f)`): The card on the canvas. Removed in print.
- **Card hover** (`--shadow`): Home cards on hover, paired with an ink border.

### Named Rules
**The Paper Casts Rule.** Sheets and thumbnails cast shadow with `drop-shadow`, never `box-shadow`, so the shadow follows the paper.

## Shapes

The shared radii: 4px (`key`) for keycaps and the type chip, 6px (`control`) for buttons, inputs, rows, swatches and segmented controls, 8px (`float`) for panels, cards and the toolbar. Switches and toasts are full pills. Sheets are square-cornered paper. On the card, dividers are clip-path blades (tapering wedge, diamond when centred), arch pictures have a rounded top (50% / 42%) and round ones are circles.

## Components

Every studio control is a `@dnd/ui` component unless the system has none that fits. The local ones are drawn on the shared tokens.

### Buttons
- **Primary:** `PrimaryButton`, 28px, ink. One per area at most (Export PNG, New handout).
- **Outline:** `Button` variant `outline`, 28px (Print or PDF, Open file, Save file, Save all, Back to …). Open file is a label over a file input wearing `buttonVariants({ variant: 'outline' })`.
- **Danger:** `Button` variant `destructive` (Delete handout).
- **Icon:** `IconKeyButton`, 28px with a 16px lucide icon from `@dnd/ui/icons`, 26px for row and section removers. Every icon-only control has a shared `Tooltip` naming it, on hover and on keyboard focus.
- **Theme switch:** an icon button, Moon in light ("Dark mode"), Sun in dark ("Light mode"), in the editor's output group and on the home page. The choice is the shared `gg-theme` setting, light by default.

### Chips
- **Type chip:** local. Plex Mono 10px uppercase in a `line-strong` 4px box beside the title. It is a label; the shared `Chip` is a toggle.

### Floating panels
- `FloatBox` or the same classes on `header`, `nav` and `aside`. Heads are `PanelHeader`; sections inside separate with hairlines, no nested cards. Long lists scroll in `ScrollArea`.

### Inputs / Fields
- **Search:** the shared `Input` with a search icon inside.
- **Colours:** the shared `ColourPicker` (swatch, picker and hex field) in a `SettingRow`, with the hex beside it in mono.
- **Strength:** `SliderRow`, value in mono.
- **Text size:** `SliderRow` under the lettering, 70 to 140% in steps of 5, reading "Auto" until moved, with a "Back to automatic" link like the ink's.
- **Picture size:** `SliderRow` at the top of the inspector while a picture is selected, 30 to 150% in steps of 5, reading "Auto" until moved, with a "Reset" link.
- **Back side:** `SwitchRow`.

### Selection
- **Rows (library, sections):** local, because they carry thumbnails and drag handles. Hover `panel-2`; current = `panel-2` plus a 1px inset ink ring. Picked section rows all wear the current look.
- **Side headers:** FRONT and BACK in the Sections list are buttons; the side new sections go to wears the current-row look.
- **Several sections:** Shift-click picks a run, Ctrl or Cmd-click one more. Two or more picked show a `panel-2` bar above the list: the count in mono, ghost buttons (Move to back, Move to front, Remove) and a clear button. The drop line is a 2px ink edge on the side of the row the pointer is in.
- **Swatches:** the shared `Swatch`, filled with the vellum and the tint multiplied on; selected gets a panel gap and an ink ring. "No tint" shows a danger slash.
- **Segmented:** `Seg` for Lettering (each option previews its own face) and for Fit / Actual size.

### Section dock
- `DockColumn` per group (Text, Facts, Picture) and a `Tile` per section, each holding a 1.3-stroke drawing of what the section puts on the page.
- It never scrolls sideways: it takes the first of three sizes that fits its width. Full (56px tiles, about 850px), compact (48px tiles, tighter columns, about 700px), then tabs: a `Seg` of the three groups in the caption row and only the chosen group's tiles.

### Status strip
- `StatusChip` for the size and the hints, `KeyHint` for ⌘B and ⌘I, `Seg` for zoom.

### Toasts
- The shared toast (sonner with `@dnd/ui/toast`'s look). "Deleted …" carries an Undo action.

### Editing on the sheet (signature)
- All editing affordances are scoped to the canvas, never reaching thumbnails, PNGs or print. Hover washes text in 6% light ink; the field being typed in gets a translucent white ground and an ink ring; a selected section gets a 1.5px outline at 5px offset and a toolbar above it (shared icon buttons, toggles and separators) that counter-scales with zoom; other picked sections get a 1px dashed outline in the same ink. Empty fields show their label in italic at 62% opacity.

### The sheet (signature)
- **Styles:** all of it in `src/sheet.css`, scoped under `.sheet`, needing nothing outside it. It pins what a reset or Tailwind's base would change (box sizing, margins, list bullets, heading sizes, image display, font, colour), so the card looks the same on the board, in a thumbnail, in print and in a PNG.
- **Paper:** one vellum scan (tall, square or wide by aspect, mirrored on the back), tinted by an SVG filter that floods the card tint and multiplies it onto the scan.
- **Ink:** `--head` and `--body` from the card.
- **Burnt picture:** images are toned sepia, multiplied onto the paper, and passed through an SVG filter (fractal-noise displaced edge, Singe halo outside, Char band inside). The filter lives inside the sheet so PNG export, which copies only the sheet, keeps it. The arch, wide and round frames are burnt; plain has a hairline in heading ink, and no frame and full width have no edge.
- **Furniture:** blade dividers, a six-cell ability-score band in heading-ink hairlines, wax seal with a Cinzel Decorative sigil rotated -8°.

## Do's and Don'ts

### Do:
- **Do** take every studio colour, shadow and radius from the `@dnd/ui` tokens, so both themes follow.
- **Do** use a `@dnd/ui` component for a control whenever one fits; restyle a local one with the tokens when none does.
- **Do** give every icon-only control a shared tooltip.
- **Do** set measures (sizes, counts, hex, time) in IBM Plex Mono and everything else in IBM Plex Sans.
- **Do** size every sheet type from `--fs` (base × `--scale`) or `em`.
- **Do** write sheet fonts as separate `font-family` / `font-size` / `line-height` properties.
- **Do** take paper tint, heading ink and body ink from the card; render paper from the single vellum scan tinted by the SVG multiply filter.
- **Do** keep SVG filters (tint, burnt picture) inside the sheet element so PNG export carries them.
- **Do** put anything that draws the card in `sheet.css` and anything around it in `styles.css`.
- **Do** scope any new editing control to `.canvas` and hide it in the print block.

### Don't:
- **Don't** introduce an accent colour in the studio, or a second set of colour variables beside the tokens.
- **Don't** let the theme reach the card, its thumbnails or its exports.
- **Don't** add paper scans per card type or per colour; one vellum, tinted.
- **Don't** swap the four card faces; they are a user decision.
- **Don't** text-transform Cinzel Decorative titles; mixed case is the design.
- **Don't** use Plex on a sheet or card faces in the studio chrome (the lettering previews excepted).
- **Don't** use the `font` shorthand with `var()` in `sheet.css`.
- **Don't** use `box-shadow` for paper; paper casts with `drop-shadow`.
- **Don't** use danger for anything but destructive actions and warnings.
