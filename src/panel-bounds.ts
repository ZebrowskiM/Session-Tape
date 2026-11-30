import type { BrowserWindow, Screen, Size } from "electron";

export function fitPanelToDisplay(win: BrowserWindow, screen: Screen, size?: Size): void {
  const current = win.getBounds();
  // Pick the display before expanding the mini player. The larger rectangle
  // could otherwise overlap a different monitor. Both rectangles use DIPs.
  const area = screen.getDisplayMatching(current).workArea;
  if (area.width <= 0 || area.height <= 0) {
    if (size) win.setSize(size.width, size.height);
    return;
  }
  const width = Math.min(size?.width ?? current.width, area.width);
  const height = Math.min(size?.height ?? current.height, area.height);
  const x = Math.max(area.x, Math.min(current.x, area.x + area.width - width));
  const y = Math.max(area.y, Math.min(current.y, area.y + area.height - height));
  if (x !== current.x || y !== current.y || width !== current.width || height !== current.height) {
    win.setBounds({ x, y, width, height });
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
