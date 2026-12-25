import { Activity } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TokenArtEditor } from './TokenArtEditor';
import { RING_COLOURS } from './artCrop';

vi.mock('./portrait', () => ({ usePortrait: () => null, uploadArt: vi.fn(async () => 'new-art') }));

afterEach(cleanup);

describe('Token art editor', () => {
  it('offers ten ring colours and no ring, starting on the seat colour', () => {
    render(<TokenArtEditor name="Bram" imageAssetId={null} defaultRing="#15803d" onSave={() => {}} />);
    for (const c of RING_COLOURS) expect(screen.getByTestId(`token-art-ring-${c.slice(1)}`)).toBeTruthy();
    expect(screen.getByTestId('token-art-ring-none')).toBeTruthy();
    expect(screen.getByTestId('token-art-ring-15803d').getAttribute('aria-pressed')).toBe('true');
  });

  it('starts on the ring the token already has', () => {
    render(<TokenArtEditor name="Bram" imageAssetId={null} ring="none" defaultRing="#15803d" onSave={() => {}} />);
    expect(screen.getByTestId('token-art-ring-none').getAttribute('aria-pressed')).toBe('true');
  });

  it('saves a ring change on the old picture without uploading a new one', async () => {
    const onSave = vi.fn();
    render(<TokenArtEditor name="Bram" imageAssetId="old-art" defaultRing="#15803d" onSave={onSave} />);
    fireEvent.click(screen.getByTestId('token-art-ring-none'));
    fireEvent.click(screen.getByTestId('token-art-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ imageAssetId: 'old-art', ring: 'none' }));
    const { uploadArt } = await import('./portrait');
    expect(uploadArt).not.toHaveBeenCalled();
  });

  it('a picture chosen in the dock is still shown after its tab was out of sight', async () => {
    class FakeImage {
      naturalWidth = 100;
      naturalHeight = 100;
      onload: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', FakeImage);
    const live = new Set<string>();
    let n = 0;
    URL.createObjectURL = () => {
      const url = `blob:${(n += 1)}`;
      live.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => void live.delete(url);
    const dock = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <TokenArtEditor layout="row" bare name="Bram" imageAssetId={null} defaultRing="#15803d" onSave={() => {}} />
      </Activity>
    );
    const errors = vi.spyOn(console, 'error');
    const { rerender, unmount } = render(dock('visible'));
    fireEvent.change(screen.getByTestId('token-art-file'), { target: { files: [new File(['x'], 'bram.png', { type: 'image/png' })] } });
    await screen.findByText('Choose another');
    const src = () => screen.getByTestId('token-art-view').querySelector('img')!.getAttribute('src')!;
    expect(live.has(src())).toBe(true);
    rerender(dock('hidden'));
    rerender(dock('visible'));
    expect(live.has(src())).toBe(true);
    unmount();
    expect([...live]).toEqual([]);
    // Never a picture with no address, not even for one pass.
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    vi.unstubAllGlobals();
  });

  it('shows the token at map size beside the editor', () => {
    render(<TokenArtEditor name="Bram Ash" imageAssetId={null} defaultRing="#15803d" onSave={() => {}} />);
    expect(screen.getByTestId('token-art-preview').textContent).toBe('BA');
  });
});
