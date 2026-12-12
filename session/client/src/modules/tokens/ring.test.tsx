import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DISPOSITION_COLOR, ringColour } from './TokenRenderer';
import { TokenPortrait } from './TokenPortrait';
import { TokenTypeEditor } from './TokenTypeSheet';
import { BRAM, def, seat, sent, tokensState } from './playTestSeat';
import { seatColour } from '../../shell/seatColour';

afterEach(cleanup);

describe('the token ring', () => {
  it('draws its own colour, none for none, and the disposition when it has no ring', () => {
    expect(ringColour({ ring: '#be185d', disposition: 'hostile' })).toBe(0xbe185d);
    expect(ringColour({ ring: 'none', disposition: 'hostile' })).toBeNull();
    expect(ringColour({ disposition: 'friendly' })).toBe(DISPOSITION_COLOR.friendly);
    expect(ringColour({ ring: 'red', disposition: 'neutral' })).toBe(DISPOSITION_COLOR.neutral);
  });

  it('shows on the portrait the way it shows on the map', () => {
    render(<TokenPortrait name="Bram" assetId={null} ring="#be185d" />);
    expect(screen.getByText('BR').style.borderColor).toBe('rgb(190, 24, 93)');
  });
});

describe('Token type editor picture', () => {
  it('shows the player seat colour and saves a ring picked in the editor with the type', async () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId, ownerName: BRAM.name })]) });
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    const colour = seatColour(BRAM.identityId);
    expect(screen.getByTestId(`token-art-ring-${colour.slice(1)}`).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('token-art-ring-262626'));
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(sent(spy)).toHaveLength(1));
    expect(sent(spy)[0][2]).toMatchObject({ id: 'd-bram', ring: '#262626' });
  });

  it('leaves a monster on its disposition ring when the ring is not touched', () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-gob' })]) });
    render(<TokenTypeEditor defId="d-gob" onDone={() => {}} />);
    fireEvent.click(screen.getByTestId('token-type-save'));
    expect(sent(spy)[0][2]).not.toHaveProperty('ring');
  });

  it('follows the seat colour when the kind becomes a player character, until a ring is picked', () => {
    seat({ tokens: tokensState([], [def({ id: 'd-gob', ownerIdentityId: BRAM.identityId })]) });
    render(<TokenTypeEditor defId="d-gob" onDone={() => {}} />);
    fireEvent.click(screen.getByTestId('token-type-kind-pc'));
    expect(screen.getByTestId(`token-art-ring-${seatColour(BRAM.identityId).slice(1)}`).getAttribute('aria-pressed')).toBe('true');
  });
});
