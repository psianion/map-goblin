import { describe, it, expect } from 'vitest';
import { PackManifestSchema } from './pack-manifest.js';

const VALID_MANIFEST = {
  name: 'dungeon-classic',
  version: '1.2.0',
  description: 'Foundation stone dungeon pack',
  theme: ['dungeon', 'stone'],
  entries: {
    'stone-cobble_1x1_floor_A': {
      type: 'floor',
      material: 'stone-cobble',
      gridSize: '1x1',
      pieceType: 'floor',
      variant: 'A',
      atlas: 'atlas-floors-a3b2c1.webp',
      frame: { x: 0, y: 0, w: 200, h: 200 },
      tags: ['stone', 'cobble'],
    },
  },
  atlases: {
    'atlas-floors-a3b2c1.webp': { checksum: 'sha256:abc123', size: 1048576 },
    'atlas-floors-a3b2c1.json': { checksum: 'sha256:def456', size: 4096 },
  },
  files: {
    'iron-chandelier_2x2_light_1.webp': { checksum: 'sha256:mno345', size: 24576 },
  },
  bundleSize: 2847192,
};

describe('PackManifestSchema', () => {
  it('accepts valid manifest', () => {
    expect(PackManifestSchema.safeParse(VALID_MANIFEST).success).toBe(true);
  });

  it('rejects invalid semver', () => {
    expect(PackManifestSchema.safeParse({ ...VALID_MANIFEST, version: 'bad' }).success).toBe(false);
  });

  it('rejects missing entries', () => {
    const { entries: _, ...rest } = VALID_MANIFEST;
    expect(PackManifestSchema.safeParse(rest).success).toBe(false);
  });

  it('keeps the family key on an entry', () => {
    const withFamily = {
      ...VALID_MANIFEST,
      entries: { crate_1_1x1_object_A: { ...Object.values(VALID_MANIFEST.entries)[0], type: 'object', family: 'crate' } },
    };
    const parsed = PackManifestSchema.parse(withFamily);
    expect(parsed.entries['crate_1_1x1_object_A']!.family).toBe('crate');
  });

  it('keeps the design and colour of an entry', () => {
    const base = Object.values(VALID_MANIFEST.entries)[0];
    const parsed = PackManifestSchema.parse({
      ...VALID_MANIFEST,
      entries: { door_oak: { ...base, type: 'object', design: 'door_leaf', colour: 'Ashen' } },
    });
    expect(parsed.entries['door_oak']).toMatchObject({ design: 'door_leaf', colour: 'Ashen' });
  });

  it('keeps door and stairs kit pieces, and keys the schema does not name', () => {
    const base = Object.values(VALID_MANIFEST.entries)[0];
    const leaf = { kit: 'oak', label: 'Oak', part: 'leaf', walls: ['GG_Fieldstone', 'GG_Brick'] };
    const frame = { kit: 'oak', label: 'Oak', part: 'frame', post: [0.4, 0.55], depth: 0.4 };
    const stairs = { kit: 'stone', label: 'Stone', wide: 1, run: 2, painted: [0.1, 0, 0.9, 2], default: true };
    const parsed = PackManifestSchema.parse({
      ...VALID_MANIFEST,
      entries: {
        oak_leaf: { ...base, type: 'door', door: leaf },
        oak_frame: { ...base, type: 'door', door: frame },
        stone_stairs: { ...base, type: 'object', stairs },
        odd: { ...base, futureKey: { any: 'thing' } },
      },
    });
    expect(parsed.entries['oak_leaf']!.door).toEqual(leaf);
    expect(parsed.entries['oak_frame']!.door).toEqual(frame);
    expect(parsed.entries['stone_stairs']!.stairs).toEqual(stairs);
    expect(parsed.entries['odd']).toHaveProperty('futureKey', { any: 'thing' });
  });

  it('rejects entry with invalid type', () => {
    const bad = {
      ...VALID_MANIFEST,
      entries: { bad: { ...Object.values(VALID_MANIFEST.entries)[0], type: 'invalid' } },
    };
    expect(PackManifestSchema.safeParse(bad).success).toBe(false);
  });
});
