# Bundled packs

`gg-demo` and `gg-forge` install on first boot from `index.json`. Rebuild them with the vault CLI (`integrate`, then `index`), never by hand: file names and the manifest name are content hashes.

Variant families: object entries carry `family` (the material with its digit and single-letter tokens removed, so `storage_barrel_1_dark` becomes `storage_barrel_dark`). `integrate` writes it on the object entries it mints. To rewrite a shipped manifest without touching its images, run `families` with the next version, then `index` (paths are relative to `packages/vault-cli`, where the script runs):

```
pnpm --filter @dnd/vault-cli cli families -p ../../canvas/public/packs/gg-demo --pack-version 0.1.2
pnpm --filter @dnd/vault-cli cli index -d ../../canvas/public/packs
```

Painted outlines: every prop entry without a round footprint carries `footprint.poly`, the outline it blocks light, sight and movement along once Blocks light and sight is on, traced from its picture. To trace a pack's props again after its art changes, run `footprints` with the next version, then `index`:

```
pnpm --filter @dnd/vault-cli cli footprints -p ../../canvas/public/packs/gg-demo --pack-version 0.1.5
pnpm --filter @dnd/vault-cli cli index -d ../../canvas/public/packs
```

It writes nothing if a prop's picture is missing from the folder.

The version bump is what makes returning browsers reinstall the pack. `gg-forge` has no families: its object entries are the cave band kit, not props.
