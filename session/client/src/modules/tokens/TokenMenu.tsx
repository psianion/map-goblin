// The on-map play surface GameTable mounts. Table v2 replaces the old action strip with the
// token card and the group card (board 13), and puts the roll surfaces beside them: result
// chips by each roller's token, and for players the roll bar and the roll prompt card.
import { UnderCurtain } from '../../renderer/curtain/UnderCurtain';
import { PlayOverlays } from '../rolls/PlayOverlays';
import { DragTag } from './DragTag';
import { TokenCards } from './TokenCard';
import { TokenMarkTips } from './TokenMarkTips';

export function TokenMenu() {
  return (
    <>
      <UnderCurtain>
        <TokenCards />
        <TokenMarkTips />
        <DragTag />
      </UnderCurtain>
      <PlayOverlays />
    </>
  );
}
