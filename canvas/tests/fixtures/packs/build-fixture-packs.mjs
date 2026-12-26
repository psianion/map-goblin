// Builds the pack files the Packs sheet's tests install. Run from canvas/:
//   node tests/fixtures/packs/build-fixture-packs.mjs
// Writes, beside this script:
//   fixture-crates.zip    a valid pack: "Fixture Crates" 1.0.0, two loose PNG props
//   no-manifest.zip       the same art with no manifest.json
//   bad-bundled-id.zip    a valid pack whose name ("gg-forge") is a bundled pack's id
//   test-props/           a built pack folder of flat-colour placeholder props, for every test that
//                         needs a prop to stamp and for the props on the test maps. The vault CLI
//                         then traces their outlines (the last line this script prints).
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync, zlibSync } from 'fflate'

const here = (name) => fileURLToPath(new URL(name, import.meta.url))

// ── A minimal RGBA PNG ───────────────────────────────────────────────
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(bytes) {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(strToU8(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}
/** A w×h PNG: a filled box (an ellipse when `round`) with a darker 4 px border and a cross, so it reads on a map. */
function png(w, h, fill, edge, round = false) {
  const rows = new Uint8Array(h * (1 + w * 4))
  for (let y = 0; y < h; y++) {
    rows[y * (1 + w * 4)] = 0 // filter: none
    for (let x = 0; x < w; x++) {
      const border = x < 4 || y < 4 || x >= w - 4 || y >= h - 4
      const cross = Math.abs(x * h - y * w) < w * 2 || Math.abs((w - 1 - x) * h - y * w) < w * 2
      const [r, g, b] = border || cross ? edge : fill
      const inside = !round || ((2 * x + 1) / w - 1) ** 2 + ((2 * y + 1) / h - 1) ** 2 <= 1
      rows.set(inside ? [r, g, b, 255] : [0, 0, 0, 0], y * (1 + w * 4) + 1 + x * 4)
    }
  }
  const ihdr = new Uint8Array(13)
  const v = new DataView(ihdr.buffer)
  v.setUint32(0, w)
  v.setUint32(4, h)
  ihdr.set([8, 6, 0, 0, 0], 8) // 8-bit RGBA
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', zlibSync(rows)), chunk('IEND', new Uint8Array())]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** A loose prop: its manifest entry key, entry and file (named the way the loader matches). */
function prop(material, gridSize, image) {
  const hex = sha(image)
  return {
    key: `${material}_${gridSize}_object_A`,
    entry: { type: 'object', material, gridSize, pieceType: 'object', variant: 'A', set: 'fixture-props', tags: ['fixture'] },
    file: `${material}_${gridSize}_A-${hex.slice(0, 8)}.png`,
    ref: { checksum: `sha256:${hex}`, size: image.length },
    image,
  }
}

function manifestFor(name, version, props) {
  return {
    name,
    description: 'Test props for the Packs sheet',
    version,
    theme: ['fantasy'],
    entries: Object.fromEntries(props.map((p) => [p.key, p.entry])),
    atlases: {},
    files: Object.fromEntries(props.map((p) => [p.file, p.ref])),
    bundleSize: props.reduce((n, p) => n + p.image.length, 0),
  }
}

function write(name, files) {
  writeFileSync(here(name), zipSync(files, { mtime: new Date('2026-10-31T00:00:00Z') }))
  console.log(`wrote ${name}`)
}

const crate = prop('fixture_crate', '1x1', png(64, 64, [176, 124, 72], [92, 60, 30]))
const bench = prop('fixture_bench', '2x1', png(128, 64, [120, 140, 150], [50, 60, 70]))
const art = Object.fromEntries([crate, bench].map((p) => [p.file, p.image]))

write('fixture-crates.zip', { 'manifest.json': strToU8(JSON.stringify(manifestFor('Fixture Crates', '1.0.0', [crate, bench]), null, 2)), ...art })
write('no-manifest.zip', art)
write('bad-bundled-id.zip', {
  'manifest.json': strToU8(JSON.stringify(manifestFor('gg-forge', '9.9.9', [crate]), null, 2)),
  [crate.file]: crate.image,
})

// ── The placeholder prop pack ────────────────────────────────────────
const lamp = { off: 'lamp_a_1x1_object_A', embers: 'lamp_b_1x1_object_A', on: 'lamp_c_1x1_object_A' }
const candle = { off: 'candle_unlit_1x1_object_A', on: 'candle_lit_1x1_object_A' }
// material, grid size, picture size (200 px a square), set, family, fill, then what else it needs.
const PLACEHOLDERS = [
  ['box_1', '1x1', 177, 169, 'test-boxes', 'box', [176, 124, 72]],
  ['box_2', '1x1', 171, 120, 'test-boxes', 'box', [150, 104, 60]],
  ['case', '1x1', 137, 103, 'test-boxes', 'case', [120, 140, 150]],
  ['slab', '1x2', 147, 303, 'test-boxes', 'slab', [140, 110, 150]],
  ['bar', '2x1', 346, 197, 'test-boxes', 'bar', [130, 90, 60]],
  ['disc_1', '1x1', 94, 91, 'test-rounds', 'disc', [170, 90, 80], { round: true }],
  ['disc_2', '1x1', 120, 146, 'test-rounds', 'disc', [90, 130, 90], { round: true }],
  ['pile_small', '3x3', 430, 413, 'test-rounds', 'pile_small', [130, 130, 130], { round: true }],
  ['pile_medium', '4x2', 750, 394, 'test-rounds', 'pile_medium', [110, 110, 110], { round: true }],
  ['disc_large', '2x2', 384, 391, 'test-large', 'disc_large', [120, 120, 130], { round: true }],
  ['disc_huge', '6x6', 1054, 1151, 'test-large', 'disc_huge', [80, 130, 80], { round: true }],
  ['sheet', '3x2', 509, 249, 'test-large', 'sheet', [200, 200, 210]],
  ['lamp_a', '1x1', 151, 160, 'test-lamps', 'lamp', [70, 70, 80], { light: { preset: 'brazier', states: lamp } }],
  ['lamp_b', '1x1', 151, 160, 'test-lamps', 'lamp', [170, 70, 40], { light: { preset: 'brazier', states: lamp } }],
  ['lamp_c', '1x1', 151, 160, 'test-lamps', 'lamp', [240, 180, 60], { light: { preset: 'brazier', states: lamp } }],
  ['candle_lit', '1x1', 200, 200, 'test-lamps', 'candle_lit', [250, 220, 120], { light: { preset: 'candle', states: candle } }],
  ['candle_unlit', '1x1', 200, 200, 'test-lamps', 'candle_unlit', [120, 110, 100], { light: { preset: 'candle', states: candle } }],
]
const placeholders = PLACEHOLDERS.map(([material, gridSize, w, h, set, family, fill, { round, light } = {}]) => {
  const p = prop(material, gridSize, png(w, h, fill, fill.map((c) => Math.round(c / 2)), round))
  Object.assign(p.entry, { frame: { x: 0, y: 0, w, h }, set, tags: ['placeholder'], family, ...(light && { light }) })
  return p
})
rmSync(here('test-props'), { recursive: true, force: true })
mkdirSync(here('test-props'))
for (const p of placeholders) writeFileSync(here(`test-props/${p.file}`), p.image)
const manifest = JSON.stringify(manifestFor('test-props', '1.0.0', placeholders), null, 2)
writeFileSync(here(`test-props/pack-${sha(manifest).slice(0, 8)}.json`), manifest)
console.log('wrote test-props; now run: pnpm --filter @dnd/vault-cli cli footprints -p ../../canvas/tests/fixtures/packs/test-props --pack-version 1.0.0')
