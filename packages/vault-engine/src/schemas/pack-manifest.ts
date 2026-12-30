import { z } from 'zod';

const SemverSchema = z.string().regex(/^\d+\.\d+\.\d+$/, 'Must be semver (N.N.N)');

// 'door' postdates this schema — doors shipped as a first-class asset type and the
// bundled pack has carried six of them since, so validation rejected the very pack
// the app ships. The schema was the stale side, not the pack. 'water' covers the
// surface and bank textures the water tool samples.
const AssetTypeEnum = z.enum([
  'floor', 'wall', 'pattern', 'edge', 'object',
  'scatter', 'path', 'portal', 'light-mask', 'door', 'water',
]);

// The light presets a light prop can name (core's `LightPresetId`).
const LightPresetEnum = z.enum(['torch', 'lantern', 'candle', 'brazier', 'magical', 'darkness']);
export type LightPresetId = z.infer<typeof LightPresetEnum>;

const FrameSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});

const PointSchema = z.tuple([z.number(), z.number()]);

const BandSchema = z.object({
  /** The two butt joints, in cells from the tile's centre (x right, y down). */
  joints: z.tuple([PointSchema, PointSchema]),
  /** Signed turn across the piece in degrees, positive clockwise on screen. */
  turnDeg: z.number(),
  /** An open run's tip. Never laid inside a run. */
  end: z.boolean().optional(),
  /** A round lump of the kit's rock, laid over a joint that bends. Never laid inside a run. */
  connector: z.boolean().optional(),
  /** A connector's solid body: its radius in cells. */
  radius: z.number().positive().finite().optional(),
  /** How wide the kit's rock is across, in cells, as measured across its straights. */
  rockWidth: z.number().positive().finite().optional(),
  /** How far the wall's shadow reaches onto the floor past the rock, in cells. */
  shadowReach: z.number().positive().finite().optional(),
  /** How dark the wall's shadow is against the rock, 0 to 1. */
  shadowStrength: z.number().min(0).max(1).optional(),
  /** The pieces' art carries a shadow of its own on the floor side. */
  shadowBaked: z.boolean().optional(),
  /** The middle of the rock's solid body, joint 0 end to joint 1 end, in the joints' frame. */
  spine: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(2).max(64).optional(),
  /** The middle of the fully solid rock across the piece, sampled along it, joint 0 end to joint 1 end, in cells from the tile's centre. */
  middle: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(2).max(64).optional(),
  /** A straight whose rock steps sideways between its ends: laid only where an outline jogs as far. Never inside a run. */
  step: z.boolean().optional(),
  /** A dead end (an end turning 180 degrees): how far past its joints' chord the floor line round its cap lies, in cells. */
  reach: z.number().finite().optional(),
  /** A piece with an opening through its face, laid across a doorway in the run. Never inside a run. */
  entrance: z.boolean().optional(),
  /** An entrance dark inside, for an opening onto unlit ground. */
  shadow: z.boolean().optional(),
  /** An entrance's hollow along its low side, as shares of the way from joint 0 to joint 1. Absent = its middle third. */
  mouth: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).optional(),
  /** Rock turning into a cut-stone wall: laid where the two meet, in line (`straight`) or at a right angle (`corner`). Never inside a run. */
  transition: z.enum(['straight', 'corner']).optional(),
  /** Which of a transition's joints lies on the wall's centre line. */
  wallJoint: z.union([z.literal(0), z.literal(1)]).optional(),
  /** The wall sets a transition fits. A transition with no list, or a wall set not on it, is not laid. */
  walls: z.array(z.string().min(1)).max(64).optional(),
  /** The side the art's face looks at: a cliff's at its void side (default), a cave wall's at its floor side. */
  faces: z.enum(['void', 'floor']).optional(),
});

/**
 * A prop's footprint for blocking: a disc about its centre, radius in cells, or its painted
 * outline, one ring of at most 12 points in cells from the entry's centre (x right, y down, at
 * scale 1 and no rotation). `vault-cli footprints` traces the outline from the art.
 */
const FootprintSchema = z
  .object({
    radius: z.number().positive().finite().optional(),
    poly: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(3).max(12).optional(),
  })
  .refine((f) => f.radius !== undefined || f.poly !== undefined, 'A footprint needs a radius or a poly');

/**
 * A door kit piece: a whole leaf, painted along the tile's width with its hinge at the right,
 * or a frame whose two posts close the opening's edges. A kit is every piece sharing `kit`; it
 * is the default door of each wall set in `walls`.
 */
const DoorSchema = z.object({
  kit: z.string().min(1),
  /** The kit's name, as the door card shows it. */
  label: z.string(),
  part: z.enum(['leaf', 'frame', 'frame-double']),
  walls: z.array(z.string().min(1)).optional(),
  /** A frame's posts: their inner and outer faces, cells out from the tile's centre along its width. */
  post: z.tuple([z.number().finite(), z.number().finite()]).optional(),
  /** How deep the piece's paint is across the wall, cells: a frame's posts, a leaf's thickness. */
  depth: z.number().finite().positive().optional(),
});

/**
 * A straight flight of steps, painted with its high end at the top of the tile. A kit is every
 * piece sharing `kit`.
 */
const StairsSchema = z.object({
  kit: z.string().min(1),
  /** The kit's name, as its tile shows it. */
  label: z.string(),
  /** Cells across the flight. */
  wide: z.number().positive().finite(),
  /** Cells down the flight its steps run, from the tile's top edge. */
  run: z.number().positive().finite(),
  /** The steps as painted, cells from the tile's top-left: x0, y0, x1, y1. */
  painted: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
  /** The pack's own default stair kit. */
  default: z.boolean().optional(),
  /** A stone kit's colour, matched against a cliff kit's name. */
  colour: z.string().optional(),
  /** The art is opaque: drawn once, as a stone kit is, though the kit is no stone kit. */
  opaque: z.boolean().optional(),
  /** How many identical steps its painted area holds, top to bottom. */
  steps: z.number().int().positive().optional(),
  /** How deep a step's front line and its shadow are, cells as painted. */
  lip: z.number().nonnegative().finite().optional(),
  /** Where the first painted step's front line ends, cells from the painted top. */
  line: z.number().nonnegative().finite().optional(),
  /** The painted shadow under the front line, averaged across the step: darkness 0 to 1 a painted row from the line outward. */
  shadow: z.array(z.number().min(0).max(1)).min(2).max(200).optional(),
  /** Not a flight of steps: a flat piece laid on a flight's landings, or its railing's bar or post. */
  part: z.enum(['landing', 'rail', 'post']).optional(),
});

const ManifestEntrySchema = z.object({
  type: AssetTypeEnum,
  material: z.string().min(1),
  gridSize: z.string().regex(/^[1-9]\d*x[1-9]\d*$/),
  pieceType: z.string().min(1),
  variant: z.string().min(1),
  atlas: z.string().optional(),
  frame: FrameSchema.optional(),
  // Opaque-content bounds within the entry's own cell (walls ship transparent
  // padding around a band of paint); the renderer trims to this at load time.
  contentRect: FrameSchema.optional(),
  // Forge-set provenance (set integration writes this; hand-authored packs don't have it).
  set: z.string().min(1).optional(),
  tags: z.array(z.string()),
  // A band kit piece's own measurements, so a set can carry its kit (see core's caveWallKit).
  band: BandSchema.optional(),
  // A prop that blocks on a round footprint or its painted outline rather than its square frame.
  footprint: FootprintSchema.optional(),
  // Variant family within its set (vault-cli `families` writes it on object entries).
  // Last so a re-parse keeps the key order and the manifest hash stable.
  family: z.string().min(1).optional(),
  // A light prop (vault-cli `lights` writes it from the table in build/lights.ts): the preset
  // its light takes and, when its picture follows the light, the entry keys of each state's
  // picture. After `family` for the same reason.
  light: z
    .object({
      preset: LightPresetEnum,
      states: z
        .object({ off: z.string().min(1).optional(), embers: z.string().min(1).optional(), on: z.string().min(1).optional() })
        .optional(),
    })
    .optional(),
  // One piece of a door kit the pack declares (core's `DoorMeasure`).
  door: DoorSchema.optional(),
  // One straight piece of a stair kit the pack declares (core's `StairsMeasure`).
  stairs: StairsSchema.optional(),
  // The design a prop is within its set, shared by its colours and variants, and its colour in words.
  design: z.string().min(1).optional(),
  colour: z.string().min(1).optional(),
})
  // Keys the schema does not name are kept: a tool that rewrites a pack must never
  // delete what the pack carries.
  .passthrough();

const FileRefSchema = z.object({
  checksum: z.string().startsWith('sha256:'),
  size: z.number().int().positive(),
});

export const PackManifestSchema = z.object({
  name: z.string().min(1).max(64),
  version: SemverSchema,
  description: z.string().max(500),
  theme: z.array(z.string().min(1)),
  entries: z.record(z.string(), ManifestEntrySchema),
  atlases: z.record(z.string(), FileRefSchema),
  files: z.record(z.string(), FileRefSchema),
  checksums: z.record(z.string(), z.string().startsWith('sha256:')).optional(),
  bundleSize: z.number().int().nonnegative(),
  // Set ids a pack has renamed, old to new: maps saved with the old id draw with the new set.
  setAliases: z.record(z.string(), z.string()).optional(),
});

export type PackManifest = z.infer<typeof PackManifestSchema>;
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;
