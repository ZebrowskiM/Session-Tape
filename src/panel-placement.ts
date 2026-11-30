import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { BrowserWindow, Point, Screen, Size } from "electron";
import { fitPanelBounds } from "./panel-bounds";

function validInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

function validSize(value: Partial<Size> | null | undefined, minHeight: number): value is Size {
  return validInteger(value?.width) && value.width >= 330 && validInteger(value.height) && value.height >= minHeight;
}

export class PanelPlacement {
  private panel: Size = { width: 390, height: 540 };
  private mini: Size = { width: 375, height: 225 };
  private position?: Point;

  constructor(private file: string, private canPosition: boolean) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (validSize(saved?.panel, 320)) this.panel = { width: saved.panel.width, height: saved.panel.height };
      if (validSize(saved?.mini, 180)) this.mini = { width: saved.mini.width, height: saved.mini.height };
      if (validInteger(saved?.position?.x) && validInteger(saved.position.y)) {
        this.position = { x: saved.position.x, y: saved.position.y };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Could not read panel placement.", error);
    }
  }

  size(mini: boolean): Size {
    return mini ? this.mini : this.panel;
  }

  openingBounds(mini: boolean, screen: Screen): Size & Partial<Point> {
    const size = this.size(mini);
    return this.canPosition && this.position ? fitPanelBounds({ ...size, ...this.position }, screen) : size;
  }

  remember(win: BrowserWindow, mini: boolean): void {
    const { x, y, width, height } = win.getNormalBounds();
    if (!validSize({ width, height }, mini ? 180 : 320)) return;
    if (mini) this.mini = { width, height };
    else this.panel = { width, height };
    if (this.canPosition) this.position = { x, y };
  }

  save(): void {
    try {
      writeFileSync(this.file + ".tmp", JSON.stringify({ panel: this.panel, mini: this.mini, position: this.position }));
      renameSync(this.file + ".tmp", this.file);
    } catch (error) {
      console.warn("Could not save panel placement.", error);
    }
  }
}
