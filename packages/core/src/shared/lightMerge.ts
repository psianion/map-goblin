// How overlapping lights merge: two full lights together give LIGHT_MERGE times one, their
// colours mix by strength, and what lands on the grade is eased off inside the room the grade
// leaves, so a stack of lights keeps its colour. The shaders in `lightMergePass` are built from
// these constants. Colours and strengths are 0..1 throughout.

type Rgb = readonly [number, number, number];

/** What two equal lights give where they overlap, against one of them. */
export const LIGHT_MERGE = 1.5;
/** The power the strengths are summed in: the one that makes two equal lights LIGHT_MERGE. */
export const MERGE_P = Math.LN2 / Math.log(LIGHT_MERGE);
/** The share of the room above the grade a light fills as it is; past it, it eases toward full. */
export const SOFT_TOP_KNEE = 0.8;
/** The least room a channel counts as having, so a white grade divides by no zero. */
export const MIN_ROOM = 1e-4;

/** A light's weight in the merge, from its strength at a point. */
export function mergeWeight(a: number): number {
  return a ** MERGE_P;
}

/** The lights over one point merged: the mix of their colours by weight, at the merged strength. */
export function mergeLights(lights: readonly { a: number; c: Rgb }[]): [number, number, number] {
  let sum = 0;
  const s: [number, number, number] = [0, 0, 0];
  for (const { a, c } of lights) {
    const w = mergeWeight(a);
    sum += w;
    for (let i = 0; i < 3; i++) s[i]! += w * c[i]!;
  }
  if (sum <= 0) return [0, 0, 0];
  const k = sum ** (1 / MERGE_P - 1);
  return [s[0] * k, s[1] * k, s[2] * k];
}

/** The static and the hot buffer's light together, per channel: the same rule, for lights already merged. */
export function joinLight(ls: Rgb, lh: Rgb): [number, number, number] {
  const ch = (i: number): number => (ls[i]! ** MERGE_P + lh[i]! ** MERGE_P) ** (1 / MERGE_P);
  return [ch(0), ch(1), ch(2)];
}

/** Light `L` over grade `G`: added as it is up to the knee, then eased, all three channels scaled as one. */
export function softTop(L: Rgb, G: Rgb): [number, number, number] {
  const x = Math.max(...L.map((l, i) => l / Math.max(1 - G[i]!, MIN_ROOM)));
  const top = 1 - SOFT_TOP_KNEE;
  const f = x <= SOFT_TOP_KNEE ? x : SOFT_TOP_KNEE + top * (1 - Math.exp(-(x - SOFT_TOP_KNEE) / top));
  const k = x > 0 ? f / x : 0;
  return [G[0] + L[0] * k, G[1] + L[1] * k, G[2] + L[2] * k];
}
