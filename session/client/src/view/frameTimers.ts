// Imported first by the drawing page. The page is framed hidden, and a browser runs no animation
// frames for a frame it does not show: layer draws and late-arriving art are scheduled on them, so
// they never ran and pictures came out with placeholder squares, or not at all. Here a frame is a
// plain timer instead. Only this page does this; the table itself is untouched.

const FRAME_MS = 16;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
let next = 0;

export function installTimerFrames(target: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> = window): void {
  target.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    const handle = ++next;
    timers.set(
      handle,
      setTimeout(() => {
        timers.delete(handle);
        callback(performance.now());
      }, FRAME_MS),
    );
    return handle;
  };
  target.cancelAnimationFrame = (handle: number): void => {
    clearTimeout(timers.get(handle));
    timers.delete(handle);
  };
}

installTimerFrames();
