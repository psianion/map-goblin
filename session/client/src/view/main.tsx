// The drawing page (`view.html`): the table's own renderer at the picture's size, fed only by
// `viewer.ts`. Framed, hidden, by the DM's table when the server asks for the players' view.
// First: every module after this one schedules its frames on timers (see frameTimers.ts).
import './frameTimers';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { GameRenderer } from '../renderer/GameRenderer';
import { VIEW_HEIGHT, VIEW_WIDTH } from './messages';
import { startViewer } from './viewer';

createRoot(document.getElementById('root')!).render(
  <div style={{ width: VIEW_WIDTH, height: VIEW_HEIGHT }}>
    {/* Stopped from the start: `capture` draws each frame by hand, so the page costs the DM's tab nothing between asks. */}
    <GameRenderer manualFrames />
  </div>,
);
startViewer();
