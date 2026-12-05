import { clipboard, ClipboardItem, nativeImage } from "electron";
import type { WebContents } from "electron";
import type { EngineKeyEvent, PasteEvent, PastedImage, PointerEvent, WheelEvent } from "../react";
import { isNativeInputFocused } from "./browser-session";
import { HangulComposer, isHangulJamo } from "./hangul";

export interface InputTarget {
  contents(): WebContents;
  scale(): number;
  focus(): Promise<void> | void;
  cdp(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

type SendableInputEvent = Parameters<WebContents["sendInputEvent"]>[0];

export class PageInput {
  private readonly target: InputTarget;
  private lastX = 0;
  private lastY = 0;
  private lastSentX: number | null = null;
  private lastSentY: number | null = null;
  private pressed = new Set<"left" | "middle" | "right">();
  private click = { button: "none", at: 0, x: 0, y: 0, count: 0 };
  private activeClickCount = 1;
  private wheelRemainderX = 0;
  private wheelRemainderY = 0;
  private sentKeys = new Set<string>();
  private superHeld = false;
  private focusGate: Promise<void> | null = null;
  private focusPending: Promise<void> | null = null;
  private inputGate: Promise<void> | null = null;
  private readonly hangul = new HangulComposer();

  constructor(target: InputTarget) {
    this.target = target;
  }

  private syncFocus(): Promise<void> | null {
    const pending = this.target.focus();
    if (!pending) return this.focusGate;
    if (pending === this.focusPending) return this.focusGate;
    this.focusPending = pending;
    const gate = this.focusGate ? this.focusGate.then(() => pending) : pending;
    this.focusGate = gate;
    void gate.then(() => {
      if (this.focusGate === gate) this.focusGate = null;
      if (this.focusPending === pending) this.focusPending = null;
    });
    return gate;
  }

  private queueInput(task: () => Promise<unknown>): Promise<void> {
    const prev = this.inputGate ?? this.focusGate;
    const run = (prev ? prev.then(task, task) : task()).then(
      () => undefined,
      () => undefined,
    );
    this.inputGate = run;
    void run.then(() => {
      if (this.inputGate === run) this.inputGate = null;
    });
    return run;
  }

  private send(event: SendableInputEvent) {
    const contents = this.target.contents();
    const gate = this.inputGate ?? this.focusGate;
    if (gate) {
      void gate.then(() => {
        if (!contents.isDestroyed?.()) contents.sendInputEvent(event);
      });
    } else {
      contents.sendInputEvent(event);
    }
  }

  commitComposition(): Promise<void> | null {
    const text = this.hangul.flush();
    if (!text) return null;
    return this.queueInput(() => this.target.cdp("Input.insertText", { text }));
  }

  releaseModifiers() {
    this.commitComposition();
    this.superHeld = false;
    this.pressed.clear();
  }

  private rememberModifiers(event: EngineKeyEvent) {
    if (event.key === "leftsuper" || event.key === "rightsuper") {
      this.superHeld = event.kind !== "release";
    } else if (!event.mods.super) {
      this.superHeld = false;
    }
  }

  private pointerModifiers(mods: PointerEvent["mods"]) {
    return this.modifiers(this.superHeld && !mods.super ? { ...mods, super: true } : mods);
  }

  pointer(event: PointerEvent) {
    this.syncFocus();
    if (event.kind === "down") this.commitComposition();
    const scale = this.target.scale();
    const x = Math.max(0, Math.round(event.x / scale));
    const y = Math.max(0, Math.round(event.y / scale));
    this.lastX = x;
    this.lastY = y;
    const button = event.button === "none" ? undefined : event.button;
    if (event.kind === "down" && button) {
      this.pressed.add(button);
      this.activeClickCount = this.nextClickCount(button, x, y);
    } else if (event.kind === "up") {
      if (button) this.pressed.delete(button);
      else this.pressed.clear();
    } else if (event.kind === "move" && !button) {
      this.pressed.clear();
    }
    const modifiers = this.pointerModifiers(event.mods);
    for (const pressed of this.pressed) modifiers.push(`${pressed}buttondown`);
    const movementX = this.lastSentX === null ? 0 : x - this.lastSentX;
    const movementY = this.lastSentY === null ? 0 : y - this.lastSentY;
    // Chromium computes mousemove deltas from screen coordinates; without globalX/Y they stay 0.
    this.send({
      type:
        event.kind === "down"
          ? "mouseDown"
          : event.kind === "up"
            ? "mouseUp"
            : "mouseMove",
      x,
      y,
      globalX: x,
      globalY: y,
      movementX,
      movementY,
      button,
      clickCount: event.kind === "move" ? 0 : this.activeClickCount,
      modifiers,
    });
    this.lastSentX = x;
    this.lastSentY = y;
  }

  private wheelPoint(event: WheelEvent, scale: number): { x: number; y: number } {
    if (Number.isFinite(event.x) && Number.isFinite(event.y)) {
      const x = Math.max(0, Math.round(event.x / scale));
      const y = Math.max(0, Math.round(event.y / scale));
      this.lastX = x;
      this.lastY = y;
      return { x, y };
    }
    return { x: this.lastX, y: this.lastY };
  }

  wheel(event: WheelEvent) {
    this.syncFocus();
    if (event.mods.ctrl && event.precise) {
      this.pinch(event);
      return;
    }
    if (!event.precise) {
      this.wheelTick(event);
      return;
    }
    const scale = this.target.scale();
    const { x, y } = this.wheelPoint(event, scale);
    this.wheelRemainderX += -event.deltaX / scale;
    this.wheelRemainderY += -event.deltaY / scale;
    const deltaX = wholeDelta(this.wheelRemainderX);
    const deltaY = wholeDelta(this.wheelRemainderY);
    this.wheelRemainderX -= deltaX;
    this.wheelRemainderY -= deltaY;
    if (deltaX === 0 && deltaY === 0) return;
    this.send({
      type: "mouseWheel",
      x,
      y,
      globalX: x,
      globalY: y,
      deltaX,
      deltaY,
      wheelTicksX: deltaX / 40,
      wheelTicksY: deltaY / 40,
      hasPreciseScrollingDeltas: true,
      canScroll: true,
      modifiers: this.pointerModifiers(event.mods),
    });
  }


  private wheelTick(event: WheelEvent) {
    const ticksX = -Math.sign(event.deltaX);
    const ticksY = -Math.sign(event.deltaY);
    if (ticksX === 0 && ticksY === 0) return;
    const { x, y } = this.wheelPoint(event, this.target.scale());
    const step = WHEEL_DETENT_PX;
    const instant =
      process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS === "1" ||
      (process.platform === "darwin" && process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS !== "0");
    this.send({
      type: "mouseWheel",
      x,
      y,
      globalX: x,
      globalY: y,
      deltaX: ticksX * step,
      deltaY: ticksY * step,
      wheelTicksX: ticksX,
      wheelTicksY: ticksY,
      hasPreciseScrollingDeltas: instant,
      canScroll: true,
      modifiers: this.pointerModifiers(event.mods),
    });
  }

  private pinch(event: WheelEvent) {
    const pinchScale = 1 - event.deltaY / 100;
    if (pinchScale <= 0) return;
    const { x, y } = this.wheelPoint(event, this.target.scale());
    this.send({
      type: "mouseWheel",
      x,
      y,
      globalX: x,
      globalY: y,
      deltaX: 0,
      deltaY: 100 * Math.log(pinchScale),
      wheelTicksX: 0,
      wheelTicksY: pinchScale > 1 ? 1 : -1,
      hasPreciseScrollingDeltas: true,
      canScroll: true,
      modifiers: ["ctrl"],
    });
  }

  key(event: EngineKeyEvent) {
    this.rememberModifiers(event);
    if (event.kind !== "release" && !isModifierKey(event.key)) {
      const jamo = jamoFromEvent(event);
      if (jamo) {
        this.syncFocus();
        const step = this.hangul.feed(jamo);
        this.queueInput(async () => {
          if (step.commit) {
            await this.target.cdp("Input.insertText", { text: step.commit });
          }
          if (step.composing) {
            await this.setComposition(step.composing);
          }
        });
        return;
      }
      if (
        event.key === "backspace" &&
        !event.mods.ctrl &&
        !event.mods.super &&
        !event.mods.alt &&
        this.hangul.isComposing()
      ) {
        this.syncFocus();
        const next = this.hangul.backspace();
        this.queueInput(() => this.setComposition(next ?? ""));
        return;
      }
      if (this.hangul.isComposing()) {
        this.syncFocus();
        this.commitComposition();
      }
    }
    if (event.key === "enter") {
      void this.dispatchEnter(event).catch(() => { });
      return;
    }
    const commands = process.platform === "darwin" ? editingCommands(event) : null;
    if (commands) {
      void this.dispatchEditing(event, commands).catch(() => { });
      return;
    }
    const keyCode = electronKey(event.key);
    if (event.kind === "release") {
      if (!keyCode) return;
      const releaseKey = this.sentKeys.delete(event.key)
        ? event.key
        : event.key.length === 1 && this.sentKeys.delete(event.key.toUpperCase())
          ? event.key.toUpperCase()
          : null;
      if (!releaseKey) return;
      const modifiers = this.modifiers(event.mods);
      if (event.key.startsWith("left")) modifiers.push("left");
      if (event.key.startsWith("right")) modifiers.push("right");
      this.send({ type: "keyUp", keyCode: electronKey(releaseKey) ?? keyCode, modifiers });
      return;
    }
    this.syncFocus();
    if (!keyCode) {
      if (event.text && !event.mods.ctrl && !event.mods.super) {
        void this.dispatchText(event.text);
      }
      return;
    }
    const modifiers = this.modifiers(event.mods);
    if (event.key.startsWith("left")) modifiers.push("left");
    if (event.key.startsWith("right")) modifiers.push("right");
    if (event.kind === "repeat") modifiers.push("isautorepeat");
    this.sentKeys.add(event.key);
    this.send({ type: "rawKeyDown", keyCode, modifiers });
    const printable = !!event.text && !event.mods.ctrl && !event.mods.super && !event.mods.alt;
    if (printable) {
      this.send({ type: "char", keyCode: event.text!, modifiers });
    }
  }

  paste(text: string) {
    void this.pasteText(text).catch(() => { });
  }

  private async pasteText(text: string) {
    this.syncFocus();
    const committed = this.commitComposition();
    if ((await clipboard.readText()) !== text) await clipboard.writeText(text);
    if (process.platform === "darwin") {
      await this.dispatchPaste();
      return;
    }
    if (committed) await committed;
    this.target.contents().paste();
  }


  async selectionText(): Promise<string> {
    for (const frame of this.target.contents().mainFrame.framesInSubtree) {
      const text = await frame.executeJavaScript(SELECTION_SNIPPET).catch(() => "");
      if (typeof text === "string" && text) return text;
    }
    return "";
  }

  pasteEvent(event: PasteEvent) {
    if (event.image) void this.pasteImage(event.image).catch(() => { });
    else if (event.path) void this.pasteFile(event.path, event.text).catch(() => { });
    else this.paste(event.text);
  }

  private async pasteImage(image: PastedImage): Promise<void> {
    this.syncFocus();
    const committed = this.commitComposition();
    if (committed) await committed;
    if (image.source === "clipboard") {
      this.target.contents().paste();
      return;
    }
    const staged = nativeImage.createFromPath(image.path);
    if (!staged.isEmpty()) await this.pastePng(staged);
  }

  private async pasteFile(path: string, text: string): Promise<void> {
    const staged = nativeImage.createFromPath(path);
    if (staged.isEmpty()) return this.pasteText(text);
    this.syncFocus();
    const committed = this.commitComposition();
    if (committed) await committed;
    await this.pastePng(staged);
  }

  private async pastePng(image: Electron.NativeImage): Promise<void> {
    const png = new Blob([new Uint8Array(image.toPNG())], { type: "image/png" });
    await clipboard.write([new ClipboardItem({ "image/png": png })]);
    this.target.contents().paste();
  }

  releaseKeys() {
    for (const key of this.sentKeys) {
      const keyCode = electronKey(key);
      if (!keyCode) continue;
      const modifiers: Electron.InputEvent["modifiers"] = [];
      if (key.startsWith("left")) modifiers.push("left");
      if (key.startsWith("right")) modifiers.push("right");
      this.send({ type: "keyUp", keyCode, modifiers });
    }
    this.sentKeys.clear();
  }
  /**
   * 
   * why are we hard coding huerestics for vscode web??
   * 
   */

  private dispatchEnter(event: EngineKeyEvent) {
    const base = {
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      modifiers: cdpModifiers(event.mods),
    };
    if (event.kind !== "release") this.syncFocus();
    return this.queueInput(async () => {
      if (event.kind === "release") {
        await this.target.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...base });
        return;
      }
      await this.target.cdp("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        ...base,
        autoRepeat: event.kind === "repeat",
      });
      if (!event.mods.ctrl && !event.mods.super && !event.mods.alt) {
        await this.target.cdp("Input.dispatchKeyEvent", { type: "char", text: "\r", ...base });
      }
    });
  }

  private setComposition(text: string) {
    if (!text) {
      return this.target.cdp("Input.imeSetComposition", {
        text: "",
        selectionStart: 0,
        selectionEnd: 0,
      });
    }
    const select = isNativeInputFocused(this.target.contents());
    return this.target.cdp("Input.imeSetComposition", {
      text,
      selectionStart: select ? 0 : text.length,
      selectionEnd: text.length,
    });
  }

  private dispatchText(text: string) {
    return this.queueInput(() => this.target.cdp("Input.insertText", { text }));
  }

  private async dispatchPaste() {
    const base = {
      key: "v",
      code: "KeyV",
      windowsVirtualKeyCode: 86,
      nativeVirtualKeyCode: 86,
      modifiers: 4,
    };
    this.syncFocus();
    await this.queueInput(async () => {
      await this.target.cdp("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        ...base,
        commands: ["Paste"],
      });
      await this.target.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    });
  }

  private dispatchEditing(event: EngineKeyEvent, commands: string[]) {
    const info = EDITING_KEY_INFO[event.key];
    if (!info) return Promise.resolve();
    const base = {
      key: info.key,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
      nativeVirtualKeyCode: info.keyCode,
      modifiers: cdpModifiers(event.mods),
    };
    if (event.kind !== "release") this.syncFocus();
    return this.queueInput(async () => {
      if (event.kind === "release") {
        await this.target.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...base });
        return;
      }
      await this.target.cdp("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        ...base,
        autoRepeat: event.kind === "repeat",
        commands,
      });
    });
  }

  private nextClickCount(button: "left" | "middle" | "right", x: number, y: number) {
    const now = Date.now();
    const close = Math.abs(x - this.click.x) <= 4 && Math.abs(y - this.click.y) <= 4;
    const count = this.click.button === button && now - this.click.at <= 500 && close
      ? Math.min(this.click.count + 1, 3)
      : 1;
    this.click = { button, at: now, x, y, count };
    return count;
  }

  private modifiers(mods: { shift: boolean; alt: boolean; ctrl: boolean; super: boolean }) {
    const result: Electron.InputEvent["modifiers"] = [];
    if (mods.shift) result.push("shift");
    if (mods.alt) result.push("alt");
    if (mods.ctrl) result.push("ctrl");
    if (mods.super) result.push("meta");
    return result;
  }
}

const SELECTION_SNIPPET = `(() => {
  const el = document.activeElement;
  try {
    if (el && "selectionStart" in el && el.selectionStart !== el.selectionEnd) {
      return el.value.slice(el.selectionStart, el.selectionEnd);
    }
  } catch {}
  return String(getSelection() ?? "");
})()`;


const WHEEL_DETENT_PX = process.platform === "darwin" ? 40 : 120;

function wholeDelta(value: number) {
  return value < 0 ? Math.ceil(value) : Math.floor(value);
}

function cdpModifiers(mods: { shift: boolean; alt: boolean; ctrl: boolean; super: boolean }) {
  return (
    (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.super ? 4 : 0) | (mods.shift ? 8 : 0)
  );
}

const EDITING_KEY_INFO: Record<string, { key: string; code: string; keyCode: number }> = {
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  a: { key: "a", code: "KeyA", keyCode: 65 },
  b: { key: "b", code: "KeyB", keyCode: 66 },
  c: { key: "c", code: "KeyC", keyCode: 67 },
  d: { key: "d", code: "KeyD", keyCode: 68 },
  e: { key: "e", code: "KeyE", keyCode: 69 },
  f: { key: "f", code: "KeyF", keyCode: 70 },
  k: { key: "k", code: "KeyK", keyCode: 75 },
  u: { key: "u", code: "KeyU", keyCode: 85 },
  w: { key: "w", code: "KeyW", keyCode: 87 },
  x: { key: "x", code: "KeyX", keyCode: 88 },
  z: { key: "z", code: "KeyZ", keyCode: 90 },
};

function editingCommands(event: EngineKeyEvent): string[] | null {
  const { key, mods } = event;
  if (mods.ctrl) return controlEditingCommands(event);
  const select = mods.shift ? "AndModifySelection" : "";
  if (key === "backspace") {
    if (mods.super) return ["deleteToBeginningOfLine"];
    if (mods.alt) return ["deleteWordBackward"];
    return null;
  }
  if (key === "b" && mods.alt && !mods.super) return [`moveWordLeft${select}`];
  if (key === "f" && mods.alt && !mods.super) return [`moveWordRight${select}`];
  if (key === "left" || key === "right") {
    const end = key === "left" ? "moveToLeftEndOfLine" : "moveToRightEndOfLine";
    const word = key === "left" ? "moveWordLeft" : "moveWordRight";
    if (mods.super) return [`${end}${select}`];
    if (mods.alt) return [`${word}${select}`];
    return null;
  }
  if (key === "up" || key === "down") {
    const edge = key === "up" ? "moveToBeginningOfDocument" : "moveToEndOfDocument";
    if (mods.super && !mods.alt) return [`${edge}${select}`];
    return null;
  }
  if (mods.super && !mods.alt && !mods.shift && key === "a") return ["selectAll"];
  if (mods.super && !mods.alt && key === "z") return [mods.shift ? "redo" : "undo"];
  if (mods.super && !mods.alt && !mods.shift && key === "c") return ["Copy"];
  if (mods.super && !mods.alt && !mods.shift && key === "x") return ["Cut"];
  return null;
}

// fixme this is left over and shouldn't exist 
function controlEditingCommands(event: EngineKeyEvent): string[] | null {
  const { key, mods } = event;
  if (mods.super || mods.alt) return null;
  const select = mods.shift ? "AndModifySelection" : "";
  switch (key) {
    case "a":
      return [`moveToLeftEndOfLine${select}`];
    case "e":
      return [`moveToRightEndOfLine${select}`];
    case "b":
      return [`moveLeft${select}`];
    case "f":
      return [`moveRight${select}`];
    case "d":
      return ["deleteForward"];
    case "k":
      return ["deleteToEndOfLine"];
    case "w":
      return ["deleteWordBackward"];
    case "u":
      return ["deleteToBeginningOfLine"];
    default:
      return null;
  }
}

function isModifierKey(key: string): boolean {
  return (
    key === "leftshift" ||
    key === "rightshift" ||
    key === "leftcontrol" ||
    key === "rightcontrol" ||
    key === "leftalt" ||
    key === "rightalt" ||
    key === "leftsuper" ||
    key === "rightsuper"
  );
}

function jamoFromEvent(event: EngineKeyEvent): string | null {
  if (event.mods.ctrl || event.mods.super || event.mods.alt) return null;
  const candidate = event.text ? event.text : event.key;
  return candidate.length === 1 && isHangulJamo(candidate) ? candidate : null;
}

export function electronKey(key: string) {
  const special: Record<string, string> = {
    enter: "return",
    backspace: "backspace",
    delete: "delete",
    escape: "escape",
    tab: "tab",
    up: "up",
    down: "down",
    left: "left",
    right: "right",
    home: "home",
    end: "end",
    insert: "insert",
    pageup: "pageup",
    pagedown: "pagedown",
    leftshift: "shift",
    leftcontrol: "control",
    leftalt: "alt",
    leftsuper: "meta",
    rightshift: "shift",
    rightcontrol: "control",
    rightalt: "alt",
    rightsuper: "meta",
  };
  if (key === "unknown") return null;
  if (special[key]) return special[key];
  return /^[\x20-\x7e]$/.test(key) || /^f([1-9]|1[0-9]|2[0-4])$/.test(key) ? key : null;
}
