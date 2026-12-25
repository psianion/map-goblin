import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NumberedName } from './NumberedName';

afterEach(cleanup);

describe('NumberedName', () => {
  it('takes only a number at the very end as the number', () => {
    render(<NumberedName name="Unit 7 Guard" />);
    expect(screen.getByText('Unit 7 Guard').className).toContain('truncate');
  });

  it('keeps the number outside the part that is cut short', () => {
    render(<NumberedName name="Goblin Skirmisher 2" />);
    const whole = screen.getByTitle('Goblin Skirmisher 2');
    expect(whole.textContent).toBe('Goblin Skirmisher 2');
    const [base, number] = [...whole.children];
    expect(base!.className).toContain('truncate');
    expect(number!.className).toContain('shrink-0');
    expect(number!.textContent).toBe(' 2');
  });

  it('leaves a name with no number as one line that can be cut', () => {
    render(<NumberedName name="Ogre" />);
    expect(screen.getByText('Ogre').className).toContain('truncate');
  });
});
