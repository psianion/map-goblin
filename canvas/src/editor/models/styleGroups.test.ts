// Reading a style and its colour off a name, and showing each style once.
import { describe, expect, it } from 'vitest';
import { groupStyles, nameUnder, parseStyleName, shownMember } from './styleGroups';

describe('parseStyleName', () => {
  it('reads a wall set as its material and style, and its colour', () => {
    expect(parseStyleName('FA_Wall_Wood_Light_B')).toEqual({ key: 'wall:Wood B', style: 'Wood B', colour: 'Light' });
    expect(parseStyleName('FA_Wall_Stone_Earthy_A')).toEqual({ key: 'wall:Stone A', style: 'Stone A', colour: 'Earthy' });
    expect(parseStyleName('FA_Wall_PlasterWood_Walnut_C2')).toEqual({ key: 'wall:Plaster and wood C2', style: 'Plaster and wood C2', colour: 'Walnut' });
  });

  it('reads each cliff tier as a style of its own', () => {
    expect(parseStyleName('FA_Cliff_Stone_Earthy_A1')).toEqual({ key: 'cliff:Stone cliff A1', style: 'Stone cliff A1', colour: 'Earthy' });
    expect(parseStyleName('FA_Cliff_Stone_Slate_A4')?.style).toBe('Stone cliff A4');
  });

  it('reads a floor material, with or without a size after its colour', () => {
    expect(parseStyleName('FA_Wooden_Flooring_A_Ashen')).toEqual({ key: 'floor:Wooden flooring A', style: 'Wooden flooring A', colour: 'Ashen' });
    expect(parseStyleName('FA_Wooden_Flooring_X_Walnut_6x6')).toEqual({ key: 'floor:Wooden flooring X', style: 'Wooden flooring X', colour: 'Walnut' });
    expect(parseStyleName('FA_Wood_Texture_C_Red')?.style).toBe('Wood texture C');
  });

  it('reads no style off any other name: numbered textures, our own sets, a cave kit', () => {
    for (const name of [
      'FA_Grass_A_01',
      'FA_Sand_01_A',
      'FA_Brick_Dirt_A',
      'FA_Brick_Floor_01_D1',
      'FA_Stone_Square_Tiles_01_C',
      'FA_Bones_Dirt_A_01',
      'FA_Wood_Texture_A',
      'FA_Cave_Walls',
      'FA_Cliff_Stone_Earthy',
      'GG_Fieldstone',
      'GG_Cave_Ink',
      'cave_floor_8x8',
    ]) {
      expect(parseStyleName(name), name).toBeNull();
    }
  });
});

describe('nameUnder', () => {
  it('leaves off the pack prefix and the words its heading already says', () => {
    expect(nameUnder('Wooden flooring A', 'Wooden floors')).toBe('Flooring A');
    expect(nameUnder('Plaster and wood A1', 'Plaster and wood')).toBe('A1');
    expect(nameUnder('Wood B', 'Wood')).toBe('B');
    expect(nameUnder('FA Wood Texture A', 'Wood')).toBe('Texture A');
    expect(nameUnder('FA_Cobblestone_A_01', 'Stone floors')).toBe('Cobblestone A 01');
  });

  it('keeps a name the heading does not start, and always its last word', () => {
    expect(nameUnder('Stone cliff A1', 'Cave and cliff')).toBe('Stone cliff A1');
    expect(nameUnder('Wood', 'Wood')).toBe('Wood');
    expect(nameUnder('Fieldstone', undefined)).toBe('Fieldstone');
  });
});

describe('groupStyles', () => {
  const style = (name: string) => parseStyleName(name);

  it('stands each style where its first colour stood, keeping colours in order, other names alone', () => {
    const cells = groupStyles(['GG_Fieldstone', 'FA_Wall_Wood_Dark_B', 'FA_Wall_Stone_Slate_A', 'FA_Wall_Wood_Light_B', 'FA_Wall_Stone_Earthy_A'], style);
    expect(cells.map((c) => (c.kind === 'one' ? c.item : `${c.style}: ${c.members.map((m) => m.colour).join(', ')}`))).toEqual([
      'GG_Fieldstone',
      'Wood B: Dark, Light',
      'Stone A: Slate, Earthy',
    ]);
  });

  it('leaves a style with one colour as a plain tile', () => {
    expect(groupStyles(['FA_Wall_Plaster_White_A', 'FA_Wall_Wood_Dark_B'], style)).toEqual([
      { kind: 'one', item: 'FA_Wall_Plaster_White_A' },
      { kind: 'one', item: 'FA_Wall_Wood_Dark_B' },
    ]);
  });
});

describe('shownMember', () => {
  const members = ['Ashen', 'Dark', 'Light'].map((colour) => ({ item: `FA_Wall_Wood_${colour}_B`, colour }));
  const id = (s: string) => s;

  it('shows the picked colour, else the last one used, else the first', () => {
    expect(shownMember(members, id, 'FA_Wall_Wood_Light_B', 'Dark').colour).toBe('Light');
    expect(shownMember(members, id, 'GG_Fieldstone', 'Dark').colour).toBe('Dark');
    expect(shownMember(members, id, undefined, undefined).colour).toBe('Ashen');
    expect(shownMember(members, id, undefined, 'Purple').colour).toBe('Ashen');
  });

  it('shows only a wanted colour while the style has one', () => {
    const wanted = (s: string) => s.includes('Light');
    expect(shownMember(members, id, 'FA_Wall_Wood_Dark_B', 'Ashen', wanted).colour).toBe('Light');
  });
});
