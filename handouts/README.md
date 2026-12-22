# Handouts

Make tabletop handouts by typing straight onto the card, then print them or post them.

    pnpm install
    pnpm --filter @dnd/handouts dev

- **Start a handout** from nine kinds: item card, location, person, person with stat block, monster, spell, letter, notice or blank. Each is only a starting set of sections.
- **Click any text on the card** to change it. Click a section to move it, restyle it, send it to the end of the other side or remove it. Add sections from the bar under the card: they go after the selected section, or at the end of the side you picked by clicking that sheet or its FRONT or BACK header in the Sections list.
- **Sections list:** drag to reorder. Shift-click or Ctrl/Cmd-click picks several, to drag, move to the other side or remove together.
- **Stat block** in the bar under the card picks a monster from the SRD, 5.1 (2014 rules) or 5.2 (2024 rules), and puts its whole stat block on the card as ordinary sections to change as you like. It fills an untouched stat block template, or else goes after the selected section, or at the end of the side you picked.
- **Back side:** any handout can have one. Prints and PNGs give the back its own page or file at the same size.
- **Paper** is vellum with a tint you choose. Heading and body ink, and the lettering (Book, Brush, Typewriter), are set per handout. **Text size** is automatic (long text shrinks to fit) unless you set one, from 70 to 140%; a set size stays as set and moves to larger paper when it needs to.
- **Print or PDF** sets the page to the exact card size. Use Chrome or Edge. On a real printer, print at 100%.
- **Export PNG** saves at about 288 dpi.
- **Send to table** puts the card in the Story tab of your table, hosted or not. Choose who sees each side, Players or GM only, and the name it has there. While the table is hosted, **Show to everyone now** also puts it in front of the players. After an edit the button says **Update on table**: updating replaces the card everywhere, also in the Journals of players who have it. **Remove from table** takes it away again.
- **Linking to a table:** press **Make in Handouts** in the table's Story tab, or link from the box under Send to table with Discord or the admin pass. The link is kept in this browser. The campaign and whether it is hosted show beside the card's name; press them to open the table.
- **Several at once:** Ctrl/Cmd-click or Shift-click handouts in the list, then **Send to table** above it. A book marks the ones already on the table.
- Handouts are kept in this browser. Use **Save file** for backups and sharing. Files and handouts from the first version still open.
- **Dark mode:** the moon and sun button top right switches the studio, and the choice is shared with Canvas and Table. Cards, prints and PNGs look the same either way.

## Where things are

- `src/cards.ts`: sections, the nine starting templates, the check on opened files, and the converter for first-version cards.
- `src/Sheet.tsx`: how each section looks, the section toolbar, and the sizes a handout can grow or shrink to.
- `src/App.tsx`, `src/Panel.tsx`, `src/Home.tsx`: the studio around the card, built on `@dnd/ui` (`packages/ui`), the design system Canvas and Table share.
- `src/SendBox.tsx`, `src/useTable.ts`: the box under Send to table, and everything between this browser and its tables.
- `src/table.ts`: the kept links, the calls to the game server, and what a link or a sign-in leaves in the address. `src/send.ts`: who sees each side, the picture's size, and what this browser remembers of what it sent.
- `src/png.ts`, `src/offScreen.tsx`: drawing a card as a picture, on the canvas or out of sight.
- `src/sheet.css`: everything that draws a card. It needs nothing else, which is why a PNG carries only this file and the fonts.
- `src/styles.css`: the studio's layout on the shared tokens, light and dark.
- `src/Edit.tsx`: editing text on the card.
- `src/papers`: the vellum scan in three proportions. `tools/make-papers.py` made them.
- `pnpm --filter @dnd/handouts test` checks the rules maths, the file check, and linking and sending.

## Credits

**Paper.** Vellum is a blank leaf of the Towneley Lectionary, scanned by the New York Public Library (b12455533, public
domain).

**Monsters.** The example monsters include material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards
of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed
under the Creative Commons Attribution 4.0 International License available at
https://creativecommons.org/licenses/by/4.0/legalcode. They have been reformatted for this app.

This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.

The Stat block monsters come from the machine-readable SRD files of the 5e-srd-api project (https://github.com/5e-bits/5e-srd-api, MIT License), reformatted by `tools/make-srd.mjs`.

**Fonts.** Alegreya, IBM Plex, Cinzel Decorative and Special Elite come from Fontsource (IBM Plex mostly through
`@dnd/ui`); each package in `node_modules/@fontsource*` carries its own licence. Cinzel Decorative (Natanael Gama) is under the SIL Open Font
License 1.1. Special Elite (Astigmatic) is under the Apache License 2.0. Mayonice (Khurasan) is in `src/fonts` with its
note.
