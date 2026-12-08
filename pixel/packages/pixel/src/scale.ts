import { screen } from "electron";

import type { EngineInfo } from "./react";
import type { Terminal } from "./terminal";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Displays {
  scaleFactors(): number[];
  cursorScale(): number;
  scaleAt(bounds: Rect): number;
}

export const electronDisplays: Displays = {
  scaleFactors: () => screen.getAllDisplays().map((display) => display.scaleFactor),
  cursorScale: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).scaleFactor,
  scaleAt: (bounds) => screen.getDisplayMatching(bounds).scaleFactor,
};

const REMOTE_HIDPI_CELL_HEIGHT = 28;
const REMOTE_SCALE_FACTORS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const REMOTE_CELL_JUMP_UP = 1.4;
const REMOTE_CELL_JUMP_DOWN = 1 / REMOTE_CELL_JUMP_UP;

export function isRemoteDisplay(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  argv: readonly string[] = process.argv,
): boolean {
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) return true;
  if (argv.includes("--ozone-platform=headless")) return true;
  return platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
}

export function inferCellScale(cellHeight: number | undefined): number {
  if (!cellHeight || !Number.isFinite(cellHeight)) return 1;
  return cellHeight >= REMOTE_HIDPI_CELL_HEIGHT ? 2 : 1;
}

export function hostDisplayScale(
  terminal: Terminal | null,
  env: NodeJS.ProcessEnv,
  displays: Displays = electronDisplays,
  cellHeight?: number,
  remote: boolean = isRemoteDisplay(env),
): number {
  const explicit = Number(env.PIXEL_DISPLAY_SCALE);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  if (terminal?.reportsCssPixels) return 1;
  if (remote && cellHeight != null) return inferCellScale(cellHeight);
  return displays.cursorScale();
}

type PaneSize = Pick<EngineInfo, "width" | "height" | "basePx" | "cellWidth" | "cellHeight">;

export class PageScaler {
  private last: { basePx: number; width: number; height: number; cellHeight: number } | null = null;
  private scale: number;

  constructor(
    private readonly displays: Displays,
    private readonly createdAt: number,
    private readonly remote = false,
  ) {
    this.scale = createdAt;
  }

  get pageZoom(): number {
    return this.scale / this.createdAt;
  }

  located(window: Rect): number | null {
    return this.settle(this.displays.scaleAt(window));
  }

  resized(info: PaneSize): number | null {
    const { width, height, basePx, cellWidth, cellHeight } = info;
    const prev = this.last;
    this.last = { basePx, width, height, cellHeight };
    if (!prev || !prev.basePx || !basePx) return null;
    const ratio = basePx / prev.basePx;
    if (!Number.isFinite(ratio) || ratio <= 0 || Math.abs(ratio - 1) < 0.01) return null;
    if (resized(width, prev.width, cellWidth) || resized(height, prev.height, cellHeight)) {
      return this.movedDisplay(width / prev.width, height / prev.height, ratio, prev.cellHeight, cellHeight);
    }
    return ratio;
  }

  // The terminal window keeps its size in points when it moves to another display, so its
  // pixel size and font size all change by the ratio between the two displays' scales
  private movedDisplay(
    widthRatio: number,
    heightRatio: number,
    fontRatio: number,
    prevCellHeight: number,
    cellHeight: number,
  ): number | null {
    if (near(heightRatio, widthRatio, 0.05) && near(fontRatio, widthRatio, 0.1)) {
      const target = this.scale * widthRatio;
      const candidates = this.remote ? REMOTE_SCALE_FACTORS : this.displays.scaleFactors();
      const landed = candidates.find((scale) => near(scale, target, 0.05));
      return landed === undefined ? null : this.settle(landed);
    }
    // Remote sessions may start at a background placeholder cell size or switch to another client
    // with a different window geometry and display scale.
    if (this.remote && (fontRatio >= REMOTE_CELL_JUMP_UP || fontRatio <= REMOTE_CELL_JUMP_DOWN)) {
      const nextInferred = inferCellScale(cellHeight);
      if (nextInferred !== inferCellScale(prevCellHeight)) return this.settle(nextInferred);
    }
    return null;
  }

  private settle(scale: number): number | null {
    if (near(scale, this.scale, 0.001)) return null;
    const ratio = scale / this.scale;
    this.scale = scale;
    return ratio;
  }
}

function near(value: number, target: number, tolerance: number): boolean {
  return Math.abs(value - target) <= target * tolerance;
}

// hacky solution for tabs opened in background in rex, if a pane resizes and zooms at the same time we do not consider that as a zoom event and only a resize event, this can definitely lead to bugs if something legitmate tries to zoom this way
function resized(size: number, before: number, cell: number): boolean {
  return Math.abs(size - before) > Math.max(before * 0.1, cell * 2);
}
