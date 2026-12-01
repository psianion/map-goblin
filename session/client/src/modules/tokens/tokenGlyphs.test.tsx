import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { BADGE_ICON } from './badgeIcons';
import { GLYPHS } from './tokenGlyphs';
import { Link } from '@dnd/ui/icons';

afterEach(cleanup);

/** Numbers and commands only, so "2-2" and "2 -2" read the same. */
const norm = (d: string): string => (d.match(/[a-zA-Z]|-?\d*\.?\d+/g) ?? []).join(' ');

/** Every shape of a rendered Lucide icon as path data, the way the glyphs paint circles, lines and rectangles. */
function shapesOf(svg: SVGElement): string[] {
  return [...svg.children].map((el) => {
    const n = (name: string) => Number(el.getAttribute(name));
    switch (el.tagName.toLowerCase()) {
      case 'path':
        return el.getAttribute('d') as string;
      case 'circle':
        return `M${n('cx') - n('r')} ${n('cy')}a${n('r')} ${n('r')} 0 1 0 ${2 * n('r')} 0a${n('r')} ${n('r')} 0 1 0 -${2 * n('r')} 0`;
      case 'line':
        return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
      case 'rect': {
        const [x, y, w, h, r] = [n('x'), n('y'), n('width'), n('height'), n('rx')];
        return `M${x} ${y + r}a${r} ${r} 0 0 1 ${r}-${r}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1-${r} ${r}H${x + r}a${r} ${r} 0 0 1-${r}-${r}z`;
      }
      default:
        throw new Error(`a ${el.tagName} in a Lucide icon has no glyph form`);
    }
  });
}

describe('the map glyphs', () => {
  it('draw exactly what the Lucide icon of the same name draws', () => {
    const icons = { ...BADGE_ICON, link: Link };
    for (const [name, paths] of Object.entries(GLYPHS)) {
      const Icon = icons[name as keyof typeof icons];
      const { container } = render(<Icon />);
      expect(paths.map(norm), name).toEqual(shapesOf(container.querySelector('svg') as SVGElement).map(norm));
      cleanup();
    }
  });
});
