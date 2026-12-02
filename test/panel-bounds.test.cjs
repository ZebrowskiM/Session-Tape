const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { fitPanelToDisplay, watchPanelDisplay } = require("../dist/panel-bounds");

function desktop(bounds, workArea) {
  const changes = [];
  const win = Object.assign(new EventEmitter(), {
    getBounds: () => ({ ...bounds }),
    setBounds(next) { changes.push(next); bounds = next; },
    isMinimized: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
  });
  const screen = Object.assign(new EventEmitter(), {
    getDisplayMatching: () => ({ workArea }),
  });
  return { win, screen, changes };
}

test("removing the panel's monitor brings it inside the remaining work area", () => {
  const { win, screen, changes } = desktop(
    { x: 2100, y: -400, width: 390, height: 540 },
    { x: 0, y: 24, width: 1280, height: 696 },
  );
  watchPanelDisplay(win, screen);
  screen.emit("display-removed");
  assert.deepEqual(changes, [{ x: 890, y: 24, width: 390, height: 540 }]);
  screen.emit("display-metrics-changed");
  assert.equal(changes.length, 1);
  win.emit("closed");
  assert.equal(screen.listenerCount("display-removed"), 0);
  assert.equal(screen.listenerCount("display-metrics-changed"), 0);
});

test("a smaller work area fits an oversized panel in logical coordinates on a left-hand display", () => {
  const { win, screen } = desktop(
    { x: -970, y: 210, width: 1200, height: 800 },
    { x: -1024, y: 32, width: 1024, height: 700 },
  );
  watchPanelDisplay(win, screen);
  screen.emit("display-metrics-changed", {}, {}, ["scaleFactor"]);
  assert.deepEqual(win.getBounds(), { x: -1024, y: 32, width: 1024, height: 700 });
});

test("expanding uses the mini player's original display and keeps the editor above the taskbar", () => {
  const mini = { x: 625, y: 535, width: 375, height: 225 };
  const { win, screen } = desktop(mini, {});
  screen.getDisplayMatching = bounds => {
    assert.deepEqual(bounds, mini);
    return { workArea: { x: 0, y: 0, width: 1000, height: 760 } };
  };
  fitPanelToDisplay(win, screen, { width: 480, height: 540 });
  assert.deepEqual(win.getBounds(), { x: 520, y: 220, width: 480, height: 540 });
});

test("a minimized panel waits for restore before recovering", () => {
  const { win, screen, changes } = desktop(
    { x: 2000, y: 100, width: 375, height: 225 },
    { x: 0, y: 0, width: 1280, height: 960 },
  );
  win.isMinimized = () => true;
  watchPanelDisplay(win, screen);
  screen.emit("display-removed");
  assert.equal(changes.length, 0);
  win.isMinimized = () => false;
  win.emit("restore");
  assert.deepEqual(changes, [{ x: 905, y: 100, width: 375, height: 225 }]);
});
