// Draws flights of stairs: one mesh a flight over its kit's step picture (stairLayout.ts), a second
// over the landing piece where it has landings, two more over the railing's bar and post where it
// has railings, and ink where there is no art. Fast the way the
// walls are: the layout is kept by what it is made from, the geometry by its layout, the slots a
// layer draws into are pooled by the flight's place on the layer and kept between rebuilds, and art
// that lands late is put on the slot in place with nothing laid or drawn again.

import { Container, Graphics, Mesh, MeshGeometry, Shader, Texture } from 'pixi.js';
import type { Flight } from '../../shared/flights';
import { getCatalogEntry, GRID_CELL_PX } from '../../assets/packCatalog';
import { railKitFor, stairPasses, stepPiece, type StairKit } from '../../assets/stairKits';
import { resolveTexture } from '../../assets/textureLoader';
import { swapWhenLanded } from '../lateArt';
import { layStairs, type LandingArt, type RailArt, type StairLayout, type StairMeshData, type StepArt } from './stairLayout';

const INK = 0x2b2420;
/** An ink step's outline, cells wide. */
const INK_LINE = 0.04;

/** What is counted of the work drawing stairs does: layouts and meshes worked out afresh. Tests read it. */
export const stairWork = { layouts: 0, meshes: 0 };

/** A kit's railing as stairLayout reads it: its bar and post, and their entries. */
export interface RailPieces {
  bar: RailArt;
  post: RailArt;
  barId: string;
  postId: string;
}

/**
 * The art a kit lays a flight with: its step picture, its landing piece and, where the flight has
 * railings, the railing they take (`railKitFor`: the picked style's, the kit's own, or the packs'
 * first), as stairLayout reads them. Null with no kit, or one laid whole.
 */
export function stairArtOf(kit: StairKit | null, rails?: Flight['rails']): { art: StepArt; artId: string; landing: LandingArt | null; landingId: string | null; rail: RailPieces | null } | null {
  const piece = kit ? stepPiece(kit) : null;
  const entry = piece ? getCatalogEntry(piece.entryId) : undefined;
  if (!kit || !piece || !entry) return null;
  const tileOf = (e: { naturalWidth: number; naturalHeight: number }): [number, number] => [e.naturalWidth / GRID_CELL_PX, e.naturalHeight / GRID_CELL_PX];
  const landingEntry = kit.landing ? getCatalogEntry(kit.landing.entryId) : undefined;
  const railKit = rails ? railKitFor(kit, rails.style) : null;
  const barEntry = railKit ? getCatalogEntry(railKit.rail.entryId) : undefined;
  const postEntry = railKit ? getCatalogEntry(railKit.post.entryId) : undefined;
  return {
    rail:
      railKit && barEntry && postEntry
        ? { bar: { tile: tileOf(barEntry), painted: railKit.rail.painted }, post: { tile: tileOf(postEntry), painted: railKit.post.painted }, barId: barEntry.id, postId: postEntry.id }
        : null,
    art: {
      tile: tileOf(entry),
      painted: piece.painted,
      steps: piece.steps,
      lip: piece.lip ?? 0,
      ...(piece.line !== undefined && piece.shadow && { line: piece.line, shadow: piece.shadow, shadowStep: 1 / GRID_CELL_PX }),
      passes: stairPasses(kit),
    },
    artId: entry.id,
    landing: landingEntry && kit.landing ? { tile: tileOf(landingEntry), painted: kit.landing.painted } : null,
    landingId: landingEntry?.id ?? null,
  };
}

// ─── Kept layouts and geometry ─────────────────────────────

const KEPT_LAYOUTS = 512;
const keptLayouts = new Map<string, StairLayout>();
const KEPT_GEOMETRY = 1024;
const keptGeometry = new Map<string, MeshGeometry>();

const round = (v: number): number => Math.round(v * 1e5) / 1e5;

/** What a flight's layout is made from, rounded far below a pixel; the railings (sides, width, style) and the art they take only where it has them; the part it shows. */
function layoutKey(f: Flight, art: StepArt | null, landing: LandingArt | null, rail: RailPieces | null): string {
  return JSON.stringify([
    f.line.map((p) => [round(p[0]), round(p[1])]),
    round(f.width),
    round(f.step),
    f.curve,
    f.landings.length,
    f.far,
    f.toLevel,
    round(f.shade),
    round(f.shadeLength),
    f.stepShadow === undefined ? null : round(f.stepShadow),
    // Steps set by hand, or a spiral's wedges, move the treads though not the line's points.
    f.treads.map((t) => t.corners.map((c) => [round(c[0]), round(c[1])])),
    art,
    landing,
    f.blend === undefined ? null : round(f.blend),
    f.rails ?? null,
    f.rails && rail ? [rail.bar, rail.post] : null,
    // The part it shows: two flights on one line, cut apart, are two layouts.
    f.shown ? [round(f.shown.from), round(f.shown.to)] : null,
  ]);
}

/** `layStairs`, kept while what it is made from is the same. */
function keptLayout(key: string, f: Flight, art: StepArt | null, landing: LandingArt | null, rail: RailPieces | null): StairLayout {
  const hit = keptLayouts.get(key);
  if (hit) {
    keptLayouts.delete(key);
    keptLayouts.set(key, hit);
    return hit;
  }
  stairWork.layouts++;
  const value = layStairs(f, art, landing, rail);
  if (keptLayouts.size >= KEPT_LAYOUTS) keptLayouts.delete(keptLayouts.keys().next().value!);
  keptLayouts.set(key, value);
  return value;
}

/** A mesh's geometry, kept by its layout's key. */
function geometryOf(key: string, data: StairMeshData): MeshGeometry {
  const hit = keptGeometry.get(key);
  if (hit) {
    keptGeometry.delete(key);
    keptGeometry.set(key, hit);
    return hit;
  }
  stairWork.meshes++;
  const geometry = new MeshGeometry({
    positions: new Float32Array(data.positions),
    uvs: new Float32Array(data.uvs),
    indices: new Uint32Array(data.indices),
  });
  geometry.addAttribute('aShade', { buffer: new Float32Array(data.shades), format: 'float32x4' });
  if (keptGeometry.size >= KEPT_GEOMETRY) keptGeometry.delete(keptGeometry.keys().next().value!);
  keptGeometry.set(key, geometry);
  return geometry;
}

// ─── The shader ────────────────────────────────────────────

/** A step's art at its uv (shares of the tile, mapped into the texture's frame), shaded; or ink where the vertex says so. */
const VERTEX = `
  in vec2 aPosition;
  in vec2 aUV;
  in vec4 aShade;
  out vec2 vUV;
  out vec4 vShade;
  uniform mat3 uProjectionMatrix;
  uniform mat3 uWorldTransformMatrix;
  uniform mat3 uTransformMatrix;
  uniform vec4 uFrame;
  void main() {
    mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
    gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
    vUV = uFrame.xy + aUV * uFrame.zw;
    vShade = aShade;
  }
`;
// Art as painted, brightened (or darkened) by y; or ink: black or white (y) at an alpha (z) where
// the vertex is ink (w). Either faded in by x. The shade, the step shadows and the ramp are ink laid
// over the art, so they darken (or lighten) the art and whatever shows through it alike; a rising
// opaque kit's art, and a railing's, is brightened or darkened itself, so its lines stay dark.
const FRAGMENT = `
  in vec2 vUV;
  in vec4 vShade;
  out vec4 finalColor;
  uniform sampler2D uTexture;
  uniform vec4 uColor;
  uniform vec4 uWorldColorAlpha;
  void main() {
    vec4 art = texture(uTexture, vUV);
    art.rgb = min(art.rgb * max(0.0, 1.0 + vShade.y), vec3(art.a));
    vec4 ink = vec4(vec3(vShade.y * vShade.z), vShade.z);
    finalColor = mix(art, ink, vShade.w) * vShade.x * uColor * uWorldColorAlpha;
  }
`;

/** A flight's mesh: its own shader over its art. */
type StairMesh = Mesh<MeshGeometry, Shader>;

const shaders = new WeakMap<Texture, Shader>();

/** The shader that draws over `texture`, one for every mesh that does. */
function shaderFor(texture: Texture): Shader {
  let shader = shaders.get(texture);
  if (shader) return shader;
  const f = texture.frame;
  const sw = texture.source.width || 1;
  const sh = texture.source.height || 1;
  shader = Shader.from({
    gl: { vertex: VERTEX, fragment: FRAGMENT },
    resources: {
      uTexture: texture.source,
      stairUniforms: { uFrame: { value: new Float32Array([f.x / sw, f.y / sh, f.width / sw, f.height / sh]), type: 'vec4<f32>' } },
    },
  });
  shaders.set(texture, shader);
  return shader;
}

// ─── Slots ─────────────────────────────────────────────────

/** What a slot shows: its geometry and art, so a slot asked for the same again does nothing. */
interface SlotState {
  layout: StairLayout;
  steps: MeshGeometry | null;
  landings: MeshGeometry | null;
  rails: MeshGeometry | null;
  posts: MeshGeometry | null;
  artId: string | null;
  landingId: string | null;
  railIds: string | null;
}

/** A slot's meshes, bottom first: the landing piece under the steps (which carry its side lines), the railings' bars over them, their posts on top. */
const MESH_ORDER = ['stair-landings', 'stair-steps', 'stair-rails', 'stair-posts'];

const slotStates = new WeakMap<Container, SlotState>();
/** What each mesh waits on, so a mesh given other art before the old lands is not handed it. */
const waitingOn = new WeakMap<StairMesh, symbol>();

/** Puts the art `textureId` names on `mesh`, now or when it lands; hidden till then. */
function showArt(mesh: StairMesh, textureId: string | null): void {
  const token = Symbol(textureId ?? 'white');
  waitingOn.set(mesh, token);
  if (!textureId) {
    mesh.shader = shaderFor(Texture.WHITE);
    mesh.visible = true;
    return;
  }
  const tex = resolveTexture(textureId);
  if (tex.width > 1) {
    mesh.shader = shaderFor(tex);
    mesh.visible = true;
    return;
  }
  mesh.visible = false;
  swapWhenLanded(textureId, (t) => {
    if (mesh.destroyed || waitingOn.get(mesh) !== token) return;
    mesh.shader = shaderFor(t);
    mesh.visible = true;
  });
}

/** The mesh at `index` of `slot`, made or given `geometry`; null takes it away. */
function meshAt(slot: Container, label: string, geometry: MeshGeometry | null): StairMesh | null {
  let mesh = (slot.children.find((c) => c instanceof Mesh && c.label === label) as StairMesh | undefined) ?? null;
  if (!geometry) {
    mesh?.destroy();
    return null;
  }
  if (!mesh) {
    mesh = new Mesh<MeshGeometry, Shader>({ geometry, texture: Texture.EMPTY });
    mesh.label = label;
    // Under the first mesh that lies over it (MESH_ORDER).
    const rank = MESH_ORDER.indexOf(label);
    const over = slot.children.findIndex((c) => MESH_ORDER.indexOf(c.label) > rank);
    if (over >= 0) slot.addChildAt(mesh, over);
    else slot.addChild(mesh);
  } else if (mesh.geometry !== geometry) mesh.geometry = geometry;
  return mesh;
}

/** The ink steps of a layout drawn into `slot`'s Graphics, or that Graphics taken away with none. */
function drawInk(slot: Container, layout: StairLayout): void {
  let g = slot.children.find((c): c is Graphics => c instanceof Graphics) ?? null;
  if (layout.ink.length === 0) {
    g?.destroy();
    return;
  }
  if (!g) g = slot.addChild(new Graphics());
  g.clear();
  for (const step of layout.ink) {
    const pts = step.outline.flat();
    g.poly(pts, true).stroke({ color: INK, width: INK_LINE, alpha: 0.85 });
  }
}

/** One flight drawn into `slot`: laid out and meshed only where what it is made from changed. */
export function drawFlight(slot: Container, flight: Flight, kit: StairKit | null): void {
  const art = stairArtOf(kit, flight.rails);
  const rail = art?.rail ?? null;
  const key = layoutKey(flight, art?.art ?? null, art?.landing ?? null, rail);
  const layout = keptLayout(key, flight, art?.art ?? null, art?.landing ?? null, rail);
  const steps = layout.steps ? geometryOf(`${key}|steps`, layout.steps) : null;
  const landings = layout.landings ? geometryOf(`${key}|landings`, layout.landings) : null;
  const rails = layout.rails ? geometryOf(`${key}|rails`, layout.rails) : null;
  const posts = layout.posts ? geometryOf(`${key}|posts`, layout.posts) : null;
  const artId = art?.artId ?? null;
  const landingId = art?.landingId ?? null;
  const railIds = rail && (rails || posts) ? `${rail.barId}|${rail.postId}` : null;
  const was = slotStates.get(slot);
  if (was && was.layout === layout && was.steps === steps && was.landings === landings && was.rails === rails && was.posts === posts && was.artId === artId && was.landingId === landingId && was.railIds === railIds) return;
  drawInk(slot, layout);
  const stepMesh = meshAt(slot, 'stair-steps', steps);
  if (stepMesh) showArt(stepMesh, artId);
  const landingMesh = meshAt(slot, 'stair-landings', landings);
  if (landingMesh) showArt(landingMesh, landingId);
  // A flight with no railing makes neither of its meshes.
  const railMesh = meshAt(slot, 'stair-rails', rails);
  if (railMesh) showArt(railMesh, rail!.barId);
  const postMesh = meshAt(slot, 'stair-posts', posts);
  if (postMesh) showArt(postMesh, rail!.postId);
  slotStates.set(slot, { layout, steps, landings, rails, posts, artId, landingId, railIds });
}

/**
 * A flight drawn once into `parent`, kept nowhere: a tool's preview, which changes with every move.
 * Its geometry goes with it when it is destroyed.
 */
export function drawFlightGhost(parent: Container, flight: Flight, kit: StairKit | null): void {
  const art = stairArtOf(kit, flight.rails);
  const layout = layStairs(flight, art?.art ?? null, art?.landing ?? null, art?.rail ?? null);
  const slot = new Container();
  slot.label = 'stairs-ghost';
  drawInk(slot, layout);
  // In MESH_ORDER: the landing piece first, the steps' mesh carrying its side lines over it, then the railings.
  const meshes = [
    [layout.landings, art?.landingId ?? null],
    [layout.steps, art?.artId ?? null],
    [layout.rails, art?.rail?.barId ?? null],
    [layout.posts, art?.rail?.postId ?? null],
  ] as const;
  for (const [data, id] of meshes) {
    if (!data) continue;
    const geometry = new MeshGeometry({ positions: new Float32Array(data.positions), uvs: new Float32Array(data.uvs), indices: new Uint32Array(data.indices) });
    geometry.addAttribute('aShade', { buffer: new Float32Array(data.shades), format: 'float32x4' });
    const mesh = new Mesh<MeshGeometry, Shader>({ geometry, texture: Texture.EMPTY });
    mesh.once('destroyed', () => geometry.destroy());
    slot.addChild(mesh);
    showArt(mesh, id);
  }
  parent.addChild(slot);
}

/** A layer's pooled slots, by the flight's place on the layer. */
const pools = new Map<string, Container[]>();

/** The flights a layer draws this rebuild, taking pooled slots in order. */
export interface StairPass {
  layerId: string;
  next: number;
}

/**
 * Starts a layer's stairs for a rebuild: its slots are taken off whatever they hang in, so the
 * sublayer can be cleared without them, and handed out again in order (`drawPooled`).
 */
export function beginStairs(layerId: string): StairPass {
  for (const slot of pools.get(layerId) ?? []) slot.removeFromParent();
  return { layerId, next: 0 };
}

/** The flight drawn into the layer's next pooled slot, added to `parent`. */
export function drawPooled(pass: StairPass, parent: Container, flight: Flight, kit: StairKit | null): void {
  let pool = pools.get(pass.layerId);
  if (!pool) pools.set(pass.layerId, (pool = []));
  let slot = pool[pass.next];
  if (!slot || slot.destroyed) {
    slot = new Container();
    slot.label = 'plateau-stairs';
    pool[pass.next] = slot;
  }
  pass.next++;
  drawFlight(slot, flight, kit);
  parent.addChild(slot);
}

/** Ends a layer's stairs for a rebuild: the slots it did not use are destroyed. */
export function endStairs(pass: StairPass): void {
  const pool = pools.get(pass.layerId);
  if (!pool) return;
  for (const slot of pool.splice(pass.next)) if (!slot.destroyed) slot.destroy({ children: true });
  if (pool.length === 0) pools.delete(pass.layerId);
}
