const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { PanelPlacement } = require("../dist/panel-placement");

function preferenceFile(t) {
  const dir = mkdtempSync(join(tmpdir(), "panel-placement-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "panel-placement.json");
}

const screen = { getDisplayMatching: () => ({ workArea: { x: 0, y: 20, width: 1280, height: 780 } }) };
const panel = { x: 45, y: 70, width: 500, height: 600 };
const mini = { x: 90, y: 100, width: 380, height: 240 };

test("restarting restores each mode's normal size at the last panel position", t => {
  const file = preferenceFile(t);
  const placement = new PanelPlacement(file, true);
  placement.remember({ getNormalBounds: () => panel }, false);
  placement.remember({ getNormalBounds: () => mini }, true);
  placement.save();
  const restored = new PanelPlacement(file, true);
  assert.deepEqual(restored.openingBounds(false, screen), { ...panel, x: mini.x, y: mini.y });
  assert.deepEqual(restored.openingBounds(true, screen), mini);
});

test("a disconnected monitor's saved coordinates are fitted before creating the next window", t => {
  const file = preferenceFile(t);
  writeFileSync(file, JSON.stringify({ position: { x: -1800, y: 600 }, panel }));
  assert.deepEqual(new PanelPlacement(file, true).openingBounds(false, screen), { ...panel, x: 0, y: 200 });
});

test("Wayland restores size and leaves the last position from a positionable desktop intact", t => {
  const file = preferenceFile(t);
  writeFileSync(file, JSON.stringify({ panel, position: { x: 45, y: 70 } }));
  const wayland = new PanelPlacement(file, false);
  assert.deepEqual(wayland.openingBounds(false, undefined), { width: 500, height: 600 });
  wayland.remember({ getNormalBounds: () => ({ x: 0, y: 0, width: 460, height: 550 }) }, false);
  wayland.save();
  assert.deepEqual(new PanelPlacement(file, true).openingBounds(false, screen), { ...panel, width: 460, height: 550 });
});

test("missing or damaged preferences fall back to default geometry", t => {
  const file = preferenceFile(t);
  const defaults = { width: 390, height: 540 };
  assert.deepEqual(new PanelPlacement(file, true).openingBounds(false, screen), defaults);
  t.mock.method(console, "warn", () => {});
  writeFileSync(file, "{");
  assert.deepEqual(new PanelPlacement(file, true).openingBounds(false, screen), defaults);
  writeFileSync(file, JSON.stringify({ panel: { width: -1, height: 600 }, mini, position: { x: "30", y: 0 } }));
  const recovered = new PanelPlacement(file, true);
  assert.deepEqual(recovered.openingBounds(false, screen), defaults);
  assert.deepEqual(recovered.openingBounds(true, screen), { width: mini.width, height: mini.height });
});
