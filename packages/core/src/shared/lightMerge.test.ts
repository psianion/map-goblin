import { describe, expect, it } from 'vitest';
import { LIGHT_MERGE, MERGE_P, joinLight, mergeLights, mergeWeight, softTop } from './lightMerge';
import { falloffAt, gradedLight, headroom, rgb } from '../engine/lighting/LightingRenderer';

const CAVE = '#262626';
const DUSK = '#c99f8d';

interface Lamp {
  color: string;
  intensity: number;
  bright: number;
  dim: number;
}
const TORCH: Lamp = { color: '#ffb561', intensity: 0.9, bright: 4, dim: 8 };
const CARRIED: Lamp = { color: '#ffbb66', intensity: 1, bright: 4, dim: 8 };
const BRAZIER: Lamp = { color: '#ff8e3c', intensity: 1, bright: 5, dim: 10 };
const MAGICAL: Lamp = { color: '#9ec8ff', intensity: 0.8, bright: 6, dim: 6 };
const RED: Lamp = { color: '#ff5a4d', intensity: 0.9, bright: 3, dim: 7 };
const BLUE: Lamp = { color: '#5a8cff', intensity: 0.9, bright: 3, dim: 7 };

const unit = (c: readonly number[]): [number, number, number] => [c[0]! / 255, c[1]! / 255, c[2]! / 255];

/** A lamp standing in `grade`, `d` squares away, as the merge takes it. */
function at(lamp: Lamp, d: number, grade = CAVE): { a: number; c: [number, number, number] } {
  const share = d <= lamp.bright ? 1 : falloffAt('quadratic', (d - lamp.bright) / (lamp.dim - lamp.bright));
  return { a: lamp.intensity * headroom(grade) * share, c: unit(gradedLight(lamp.color, grade)) };
}

/** The final buffer, out of 255, for these lights over `ground`. */
const buffer = (lights: ReturnType<typeof at>[], ground = CAVE): number[] =>
  softTop(mergeLights(lights), unit(rgb(ground))).map((v) => v * 255);

function expectNear(got: number[], want: number[]): void {
  want.forEach((w, i) => expect(Math.abs(got[i]! - w), `channel ${i}: ${got[i]} against ${w}`).toBeLessThanOrEqual(1));
}

describe('the merge rule', () => {
  const grey: [number, number, number] = [0.5, 0.5, 0.5];
  const one = mergeLights([{ a: 0.4, c: grey }])[0];

  it('leaves one light as it is, and nothing as nothing', () => {
    expect(one).toBeCloseTo(0.2, 9);
    expect(mergeLights([])).toEqual([0, 0, 0]);
    expect(mergeLights([{ a: 0, c: grey }])).toEqual([0, 0, 0]);
    expect(mergeWeight(1)).toBe(1);
  });

  it('gives two equal lights one and a half times one, three about 1.90, four 2.25', () => {
    const n = (k: number): number => mergeLights(Array.from({ length: k }, () => ({ a: 0.4, c: grey })))[0] / one;
    expect(MERGE_P).toBeCloseTo(1.70951, 5);
    expect(n(2)).toBeCloseTo(LIGHT_MERGE, 9);
    expect(n(3)).toBeCloseTo(1.9, 1);
    expect(n(4)).toBeCloseTo(2.25, 9);
  });

  it('joins two buffers of one colour by the same rule, and leaves a buffer alone beside an empty one', () => {
    const both = mergeLights([{ a: 0.4, c: grey }, { a: 0.7, c: grey }]);
    const joined = joinLight(mergeLights([{ a: 0.4, c: grey }]), mergeLights([{ a: 0.7, c: grey }]));
    joined.forEach((v, i) => expect(v).toBeCloseTo(both[i]!, 9));
    joinLight([0.3, 0.2, 0.1], [0, 0, 0]).forEach((v, i) => expect(v).toBeCloseTo([0.3, 0.2, 0.1][i]!, 9));
  });

  it('never passes full, and leaves unlit ground alone', () => {
    const stack = buffer(Array.from({ length: 40 }, () => at(CARRIED, 0)));
    for (const v of stack) expect(v).toBeLessThanOrEqual(255);
    // Still a warm light, not white.
    expect(stack[0]! - stack[2]!).toBeGreaterThan(80);
    expect(softTop([0, 0, 0], [0.2, 0.3, 0.4])).toEqual([0.2, 0.3, 0.4]);
  });
});

describe('check values, out of 255', () => {
  const cases: [string, number[], number[]][] = [
    ['one torch', buffer([at(TORCH, 0)]), [175, 135, 90]],
    ['two torches, 4 squares from each', buffer([at(TORCH, 4), at(TORCH, 4)]), [234, 177, 113]],
    ['four carried torches, 1 square from each', buffer(Array.from({ length: 4 }, () => at(CARRIED, 1))), [254, 196, 125]],
    ['a brazier and a magical light, 2 squares from each', buffer([at(BRAZIER, 2), at(MAGICAL, 2)]), [213, 172, 151]],
    ['red and blue, 2 squares from each', buffer([at(RED, 2), at(BLUE, 2)]), [177, 130, 172]],
    ['a cave torch’s light on dusk ground', buffer([at(TORCH, 0)], DUSK), [255, 197, 162]],
    ['noon, any lights', buffer([at(TORCH, 0, '#ffffff'), at(BRAZIER, 0, '#ffffff')], '#ffffff'), [255, 255, 255]],
  ];
  for (const [what, got, want] of cases) it(what, () => expectNear(got, want));

  const alone: [string, number[]][] = [
    ['#7d7d7d', [221, 193, 162]],
    ['#67564f', [211, 161, 119]],
    ['#c99f8d', [246, 189, 157]],
    ['#151924', [155, 121, 89]],
  ];
  for (const [grade, want] of alone) {
    it(`one torch in its own grade ${grade} is the plain sum`, () => {
      const got = buffer([at(TORCH, 0, grade)], grade);
      expectNear(got, want);
      const tint = gradedLight(TORCH.color, grade);
      expectNear(got, rgb(grade).map((g, i) => g + tint[i]! * TORCH.intensity * headroom(grade)));
    });
  }
});
