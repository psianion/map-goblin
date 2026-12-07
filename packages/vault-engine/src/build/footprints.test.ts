import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { MAX_OUTLINE_POINTS, OUTLINE_TOLERANCE_CELLS, outlineInCells, propEntryKeys, traceFootprints, traceOutline, withFootprints, type RgbaImage } from './footprints.js';
import { PackManifestSchema, type ManifestEntry, type PackManifest } from '../schemas/pack-manifest.js';

type Point = [number, number];

/** A picture painted pixel by pixel: `alpha(x, y)` for each pixel's centre. */
function paint(width: number, height: number, alpha: (x: number, y: number) => number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = 120;
      data[i + 1] = 90;
      data[i + 2] = 60;
      data[i + 3] = alpha(x + 0.5, y + 0.5);
    }
  }
  return { data, width, height };
}

function insideOrOn(ring: Point[], [px, py]: Point): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j]!;
    const [bx, by] = ring[i]!;
    const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    if (Math.abs(cross) < 1e-6 && Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(ay, by) <= py && py <= Math.max(ay, by)) return true;
    if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function area(ring: Point[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  return Math.abs(a) / 2;
}

/** Every corner of every pixel of `image` at least half opaque that `keep` holds lies in the ring. */
function coversPaint(ring: Point[], image: RgbaImage, keep: (x: number, y: number) => boolean = () => true): boolean {
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3]! < 128 || !keep(x, y)) continue;
      for (const c of [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]] as Point[]) if (!insideOrOn(ring, c)) return false;
    }
  }
  return true;
}

const opaque = (on: boolean) => (on ? 255 : 0);

describe('traceOutline', () => {
  it('rings a round pillar close round its paint, not its soft edge or a stray speck', () => {
    const pillar = paint(200, 200, (x, y) => {
      const r = Math.hypot(x - 100, y - 100);
      if (r <= 70) return 255;
      if (r <= 85) return 60; // a soft shadow, under half
      if (x < 6 && y < 6) return 255; // a speck in the corner
      return 0;
    });
    const ring = traceOutline(pillar)!;
    expect(ring.length).toBeGreaterThanOrEqual(3);
    expect(ring.length).toBeLessThanOrEqual(MAX_OUTLINE_POINTS);
    expect(coversPaint(ring, pillar, (x, y) => Math.hypot(x + 0.5 - 100, y + 0.5 - 100) <= 70)).toBe(true);
    // Close round the disc: no further out than the tolerance (12 px at 200 px a cell), nowhere near the speck.
    const tolerance = OUTLINE_TOLERANCE_CELLS * 200;
    for (const [x, y] of ring) expect(Math.hypot(x - 100, y - 100)).toBeLessThan(70 + tolerance + 1);
    expect(area(ring)).toBeLessThan(Math.PI * (70 + tolerance) ** 2);
  });

  it('gives a rounder pillar more points the tighter the tolerance', () => {
    const pillar = paint(200, 200, (x, y) => opaque(Math.hypot(x - 100, y - 100) <= 70));
    const loose = traceOutline(pillar)!;
    const tight = traceOutline(pillar, 2)!;
    expect(tight.length).toBeGreaterThan(loose.length);
    expect(tight.length).toBeLessThanOrEqual(MAX_OUTLINE_POINTS);
    expect(coversPaint(tight, pillar)).toBe(true);
  });

  it('gives a straight-sided crate four points', () => {
    const crate = paint(200, 200, (x, y) => opaque(x >= 30 && x < 170 && y >= 50 && y < 150));
    const ring = traceOutline(crate)!;
    expect(ring).toHaveLength(4);
    expect(coversPaint(ring, crate)).toBe(true);
    expect(area(ring)).toBeLessThan(140 * 100 * 1.1);
  });

  it('keeps an L-shaped table an L in six points: its open corner stays outside', () => {
    const table = paint(400, 400, (x, y) => opaque((x >= 40 && x < 160 && y >= 40 && y < 360) || (x >= 40 && x < 360 && y >= 240 && y < 360)));
    const ring = traceOutline(table)!;
    expect(ring).toHaveLength(6);
    expect(coversPaint(ring, table)).toBe(true);
    expect(insideOrOn(ring, [260, 140])).toBe(false);
    const painted = 120 * 320 + 200 * 120;
    expect(area(ring)).toBeLessThan(painted * 1.1);
  });

  it('keeps a thin post thin', () => {
    const post = paint(200, 200, (x, y) => opaque(x >= 94 && x < 106 && y >= 20 && y < 180));
    const ring = traceOutline(post)!;
    expect(ring.length).toBeLessThanOrEqual(MAX_OUTLINE_POINTS);
    expect(coversPaint(ring, post)).toBe(true);
    const xs = ring.map((p) => p[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(18);
  });

  it('traces a large picture on fewer samples and still covers all of its paint', () => {
    const rock = paint(900, 500, (x, y) => opaque(((x - 450) / 400) ** 2 + ((y - 250) / 200) ** 2 <= 1));
    const ring = traceOutline(rock)!;
    expect(ring.length).toBeLessThanOrEqual(MAX_OUTLINE_POINTS);
    expect(coversPaint(ring, rock)).toBe(true);
    expect(area(ring)).toBeLessThan(Math.PI * 400 * 200 * 1.2);
  });

  it('answers null for a picture with nothing opaque', () => {
    expect(traceOutline(paint(50, 50, () => 100))).toBeNull();
  });
});

const entry = (over: Partial<ManifestEntry>): ManifestEntry => ({
  type: 'object',
  material: 'crate',
  gridSize: '1x1',
  pieceType: 'object',
  variant: 'A',
  tags: [],
  ...over,
});

const manifest = (entries: Record<string, ManifestEntry>, files: PackManifest['files'] = {}): PackManifest => ({
  name: 'test-pack',
  version: '1.0.0',
  description: '',
  theme: [],
  entries,
  atlases: {},
  files,
  bundleSize: 0,
});

describe('propEntryKeys', () => {
  it('names the props: not a wall set, not a band kit, not one already round', () => {
    const m = manifest({
      crate: entry({}),
      wallStraight: entry({ type: 'wall', set: 'Stone' }),
      wallObject: entry({ set: 'Stone', material: 'post' }),
      caveStraight: entry({ set: 'Cave', material: 'wall_short', tags: ['cave'] }),
      caveIn: entry({ set: 'Cave', material: 'inside_bend', tags: ['cave'] }),
      caveOut: entry({ set: 'Cave', material: 'outside_bend', tags: ['cave'] }),
      caveRubble: entry({ set: 'Cave', material: 'rubble', tags: ['cave', 'prop'] }),
      measuredRun: entry({ set: 'Kit', material: 'run', band: { joints: [[-1, 0], [1, 0]], turnDeg: 0 } }),
      measuredExtra: entry({ set: 'Kit', material: 'boulder' }),
      pillar: entry({ material: 'pillar', footprint: { radius: 0.4 } }),
      floor: entry({ type: 'floor', material: 'flagstone' }),
    });
    expect(propEntryKeys(m).sort()).toEqual(['caveRubble', 'crate', 'measuredExtra']);
  });
});

describe('outlineInCells', () => {
  it('measures from the centre of the drawn picture, over the entry natural size', () => {
    // A 2x1 entry whose picture is drawn over 400 by 200 pixels, traced on a 100 by 50 cut.
    const cells = outlineInCells([[0, 0], [100, 0], [100, 50], [0, 50]], { width: 100, height: 50 }, entry({ gridSize: '2x1', frame: { x: 0, y: 0, w: 400, h: 200 } }));
    expect(cells).toEqual([[-1, -0.5], [1, -0.5], [1, 0.5], [-1, 0.5]]);
  });
});

describe('traceFootprints over a built pack', () => {
  it('traces the props from their files, cut to contentRect, and writes footprint.poly into a valid manifest', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'footprints-'));
    try {
      // A 1x1 crate whose paint is the middle half of its 200 px picture.
      const crate = paint(200, 200, (x, y) => opaque(x >= 50 && x < 150 && y >= 50 && y < 150));
      await writeFile(join(dir, 'crate_1x1_A-aaaa1111.webp'), await sharp(crate.data, { raw: { width: 200, height: 200, channels: 4 } }).webp({ lossless: true }).toBuffer());
      // A trimmed 1x1 whose contentRect is its whole paint: the cut fills the cell.
      await writeFile(join(dir, 'slab_1x1_A-bbbb2222.webp'), await sharp(crate.data, { raw: { width: 200, height: 200, channels: 4 } }).webp({ lossless: true }).toBuffer());
      const m = manifest(
        {
          crate_1x1_object_A: entry({ frame: { x: 0, y: 0, w: 200, h: 200 } }),
          slab_1x1_object_A: entry({ material: 'slab', frame: { x: 0, y: 0, w: 200, h: 200 }, contentRect: { x: 50, y: 50, w: 100, h: 100 } }),
          gone_1x1_object_A: entry({ material: 'gone' }),
        },
        {
          'crate_1x1_A-aaaa1111.webp': { checksum: 'sha256:aaaa1111', size: 1 },
          'slab_1x1_A-bbbb2222.webp': { checksum: 'sha256:bbbb2222', size: 1 },
        },
      );
      const report = await traceFootprints(dir, m);
      expect(report.missing).toEqual(['gone_1x1_object_A']);
      const crateRing = report.polys.get('crate_1x1_object_A')!;
      expect(crateRing).toHaveLength(4);
      for (const [x, y] of crateRing) {
        expect(Math.abs(x)).toBeGreaterThanOrEqual(0.25);
        expect(Math.abs(x)).toBeLessThan(0.25 + OUTLINE_TOLERANCE_CELLS);
        expect(Math.abs(y)).toBeGreaterThanOrEqual(0.25);
        expect(Math.abs(y)).toBeLessThan(0.25 + OUTLINE_TOLERANCE_CELLS);
      }
      // The trimmed one's paint fills its drawn cell.
      for (const [x, y] of report.polys.get('slab_1x1_object_A')!) {
        expect(Math.abs(x)).toBeGreaterThanOrEqual(0.5);
        expect(Math.abs(y)).toBeGreaterThanOrEqual(0.5);
      }
      const next = PackManifestSchema.parse(withFootprints(m, report.polys));
      expect(next.entries.crate_1x1_object_A!.footprint!.poly).toEqual(crateRing);
      expect(next.entries.gone_1x1_object_A!.footprint).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('the schema takes a radius, a poly or both, and refuses an empty footprint or a long ring', () => {
    const base = manifest({ a: entry({ footprint: { radius: 0.5 } }) });
    expect(() => PackManifestSchema.parse(base)).not.toThrow();
    expect(() => PackManifestSchema.parse(manifest({ a: entry({ footprint: { poly: [[0, 0], [1, 0], [0, 1]] } }) }))).not.toThrow();
    expect(() => PackManifestSchema.parse(manifest({ a: entry({ footprint: {} }) }))).toThrow();
    const long = Array.from({ length: 13 }, (_, i): Point => [Math.cos(i), Math.sin(i)]);
    expect(() => PackManifestSchema.parse(manifest({ a: entry({ footprint: { poly: long } }) }))).toThrow();
  });
});
