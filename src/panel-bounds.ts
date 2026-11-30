import type { BrowserWindow, Rectangle, Screen, Size } from "electron";

export function fitPanelBounds(current: Rectangle, screen: Screen, size: Size = current): Rectangle {
  // Pick the display before expanding the mini player. The larger rectangle
  // could otherwise overlap a different monitor. Both rectangles use DIPs.
  const area = screen.getDisplayMatching(current).workArea;
  if (area.width <= 0 || area.height <= 0) {
    return { ...current, ...size };
  }
  const width = Math.min(size.width, area.width);
  const height = Math.min(size.height, area.height);
  const x = Math.max(area.x, Math.min(current.x, area.x + area.width - width));
  const y = Math.max(area.y, Math.min(current.y, area.y + area.height - height));
  return { x, y, width, height };
}

export function fitPanelToDisplay(win: BrowserWindow, screen: Screen, size?: Size): void {
  const current = win.getBounds();
  const next = fitPanelBounds(current, screen, size);
  if (next.x !== current.x || next.y !== current.y || next.width !== current.width || next.height !== current.height) {
    win.setBounds(next);
  }
}

export function watchPanelDisplay(win: BrowserWindow, screen: Screen): void {
  const recover = () => {
    if (!win.isMinimized() && !win.isMaximized() && !win.isFullScreen()) fitPanelToDisplay(win, screen);
  };
  screen.on("display-removed", recover);
  screen.on("display-metrics-changed", recover);
  win.once("ready-to-show", recover);
  win.on("restore", recover);
  win.on("unmaximize", recover);
  win.on("leave-full-screen", recover);
  win.once("closed", () => {
    screen.off("display-removed", recover);
    screen.off("display-metrics-changed", recover);
  });
}
