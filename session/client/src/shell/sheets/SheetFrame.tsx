import type { ReactNode } from 'react';
import { FloatBox, IconKeyButton, PanelHeader, cn } from '@dnd/ui';
import { X } from '@dnd/ui/icons';
import { useRole } from '../../session/store';
import { aboveDock } from '../dock/dockSize';

/**
 * A sheet's frame, the canvas pattern: header with its actions and close, the body, an
 * optional foot. 320 wide, left of the slim tab column, ending above the dock, as
 * tall as that is. Esc is the ladder's (`shell/hotkeys.ts`), not the frame's.
 */
export function SheetFrame({
  title,
  path,
  onClose,
  children,
  footer,
  actions,
  scroll = true,
  testId,
}: {
  title: string;
  /** Crumbs before the title: a room's key reads "Rooms / 3 Crypt / Key". */
  path?: string[];
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Header buttons before the close. */
  actions?: ReactNode;
  scroll?: boolean;
  testId?: string;
}) {
  const dm = useRole() === 'dm';
  return (
    <FloatBox
      className={cn(
        'absolute top-16 right-16 z-30 flex w-80 flex-col overflow-hidden p-0 max-sm:right-2 max-sm:left-2 max-sm:w-auto',
        !dm && 'bottom-20 max-sm:bottom-16',
      )}
      style={dm ? { bottom: aboveDock('0.75rem') } : undefined}
      data-testid={testId}
      data-chrome
      data-sheet
      role="complementary"
      aria-label={title}
    >
      <PanelHeader path={path} title={title}>
        {actions}
        <IconKeyButton size={26} icon={X} label={`Close ${title}`} onClick={onClose} />
      </PanelHeader>
      <div className={scroll ? 'min-h-0 flex-1 overflow-y-auto' : 'flex min-h-0 flex-1 flex-col'}>{children}</div>
      {footer}
    </FloatBox>
  );
}
