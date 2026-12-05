import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

import { app, ipcMain, net } from "electron";
import type { Session, WebContents } from "electron";

export interface DownloadProgress {
  name: string;
  savePath: string;
  received: number;
  total: number;
  state: "progressing" | "done" | "failed";
}

const GRANTED = new Set([
  "fullscreen",
  "pointerLock",
  "clipboard-sanitized-write",
  "midi",
  "storage-access",
  "top-level-storage-access",
]);

const configured = new WeakSet<Session>();
const proxied = new WeakSet<Session>();
let webrtcGuard = false;


export type ProxySetting = string | { rules: string; bypass?: string[] };

export function routeThroughProxy(target: Session, proxy: ProxySetting): Promise<void> {
  const { rules, bypass = [] } = typeof proxy === "string" ? { rules: proxy } : proxy;
  proxied.add(target);
  if (!webrtcGuard) {
    webrtcGuard = true;
    app.on("web-contents-created", (_event, contents) => {
      if (proxied.has(contents.session)) contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    });
  }
  return target.setProxy({ proxyRules: rules, proxyBypassRules: ["<-loopback>", ...bypass].join(",") });
}
const clipboardReaders = new WeakSet<WebContents>();
const nativeInputFocused = new WeakMap<WebContents, boolean>();
let imeIpcRegistered = false;

export function isNativeInputFocused(contents: WebContents): boolean {
  return nativeInputFocused.get(contents) === true;
}

export function setNativeInputFocused(contents: WebContents, focused: boolean): void {
  nativeInputFocused.set(contents, focused);
}

export interface PermissionCheck {
  permission: string;
  origin: string;
  embedder: string;
  mediaTypes: ("video" | "audio")[];
}

export interface PermissionRequest extends PermissionCheck {
  externalURL: string | null;
  signal: AbortSignal;
}

export type PermissionCheckAnswer = boolean | "prompt";

export interface PermissionGate {
  request(request: PermissionRequest): Promise<boolean>;
  check(check: PermissionCheck): PermissionCheckAnswer;
}

const permissionGates = new Map<number, PermissionGate>();

export function onPermissionFor(contents: WebContents, gate: PermissionGate): void {
  permissionGates.set(contents.id, gate);
  contents.once("destroyed", () => permissionGates.delete(contents.id));
}

function originOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

const FRAME_PRELOAD = `const { ipcRenderer, webFrame } = require("electron");
webFrame.insertCSS("select, ::picker(select) { appearance: base-select !important }", {
  cssOrigin: "user",
});
// Chromium CDP Input.imeSetComposition falls back to hardcoded #FFDD55 yellow on macOS,
// which is unreadable under white text in dark editors.
webFrame.insertCSS(
  "::highlight(pixel-ime-dark) { background-color: #363b54; color: #ffffff; text-decoration: underline; } " +
  "::highlight(pixel-ime-light) { background-color: #dbeafe; color: #111827; }",
  { cssOrigin: "author" },
);

let activeData = "";
let inputCssKey = null;
let inputCssMode = null;
let lastNative = null;

function isNativeTextControl(node) {
  return node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
}

function eventTarget(e) {
  const path = typeof e.composedPath === "function" ? e.composedPath() : null;
  return path && path.length > 0 ? path[0] : e.target;
}

function reportNative(native) {
  if (native === lastNative) return;
  lastNative = native;
  ipcRenderer.send("pixel:ime-native-input", native);
}

function parseRgb(str) {
  const m = str && str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
  if (!m) return null;
  return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
}

function luminance(c) {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

function isDarkSurface(el) {
  for (let cur = el; cur && cur.nodeType === 1; ) {
    const bg = parseRgb(getComputedStyle(cur).backgroundColor);
    if (bg && bg.a >= 0.5) return luminance(bg) < 128;
    const parent = cur.parentElement;
    if (parent) {
      cur = parent;
    } else {
      const root = typeof cur.getRootNode === "function" ? cur.getRootNode() : null;
      cur = root && root.host ? root.host : null;
    }
  }
  const fg = el && el.nodeType === 1 ? parseRgb(getComputedStyle(el).color) : null;
  if (fg) return luminance(fg) > 128;
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

function clearNativeSelectionStyle() {
  if (inputCssKey !== null) {
    webFrame.removeInsertedCSS(inputCssKey);
    inputCssKey = null;
    inputCssMode = null;
  }
}

function setNativeSelectionStyle(dark) {
  const mode = dark ? "dark" : "light";
  if (inputCssMode === mode && inputCssKey !== null) return;
  clearNativeSelectionStyle();
  inputCssMode = mode;
  const css = dark
    ? "input:focus::selection, textarea:focus::selection { background-color: #363b54 !important; color: #ffffff !important; }"
    : "input:focus::selection, textarea:focus::selection { background-color: #dbeafe !important; color: #111827 !important; }";
  inputCssKey = webFrame.insertCSS(css, { cssOrigin: "author" });
}

function clearHighlight() {
  activeData = "";
  if (typeof CSS !== "undefined" && CSS.highlights) {
    CSS.highlights.delete("pixel-ime-dark");
    CSS.highlights.delete("pixel-ime-light");
  }
  clearNativeSelectionStyle();
}

function composingRange(target, data) {
  const root = target && typeof target.getRootNode === "function" ? target.getRootNode() : document;
  const sel =
    root && typeof root.getSelection === "function" ? root.getSelection() : window.getSelection();
  if (!sel || !sel.focusNode) return null;
  let node = sel.focusNode;
  let end = sel.focusOffset;
  if (node.nodeType !== 3) {
    let child = node.childNodes[end - 1];
    while (child && child.nodeType !== 3 && child.lastChild) child = child.lastChild;
    if (!child || child.nodeType !== 3) return null;
    node = child;
    end = child.textContent ? child.textContent.length : 0;
  }
  const start = end - data.length;
  if (start < 0 || !node.textContent || node.textContent.slice(start, end) !== data) return null;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return { range, element: node.parentElement || document.body };
}

function applyHighlight(target, data) {
  if (!data) {
    clearHighlight();
    return;
  }
  if (isNativeTextControl(target)) {
    reportNative(true);
    setNativeSelectionStyle(isDarkSurface(target));
    return;
  }
  clearNativeSelectionStyle();
  if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight !== "function") return;
  CSS.highlights.delete("pixel-ime-dark");
  CSS.highlights.delete("pixel-ime-light");
  const hit = composingRange(target, data);
  if (!hit) return;
  const name = isDarkSurface(hit.element) ? "pixel-ime-dark" : "pixel-ime-light";
  CSS.highlights.set(name, new Highlight(hit.range));
}

function onComposition(e) {
  const target = eventTarget(e);
  const data = e.data || "";
  activeData = data;
  if (!data) {
    clearHighlight();
    return;
  }
  queueMicrotask(() => {
    if (activeData === data) applyHighlight(target, data);
  });
}

document.addEventListener("focusin", (e) => {
  reportNative(isNativeTextControl(eventTarget(e)));
}, true);
document.addEventListener("focusout", (e) => {
  if (e.relatedTarget === null && isNativeTextControl(eventTarget(e))) {
    reportNative(false);
  }
}, true);
document.addEventListener("DOMContentLoaded", () => {
  if (document.hasFocus() && isNativeTextControl(document.activeElement)) {
    reportNative(true);
  }
}, { once: true });
document.addEventListener("compositionstart", onComposition, true);
document.addEventListener("compositionupdate", onComposition, true);
document.addEventListener("input", (e) => {
  if (e.isComposing && activeData) applyHighlight(eventTarget(e), activeData);
}, true);
document.addEventListener("compositionend", clearHighlight, true);
window.addEventListener("blur", clearHighlight, true);
`;

let framePreloadFile: string | null = null;
function framePreloadPath(): string {
  if (!framePreloadFile) {
    framePreloadFile = path.join(app.getPath("userData"), "pixel-select-preload.js");
    fs.writeFileSync(framePreloadFile, FRAME_PRELOAD);
  }
  return framePreloadFile;
}

export function allowClipboardRead(contents: WebContents): void {
  clipboardReaders.add(contents);
}

function granted(contents: WebContents | null, permission: string): boolean {
  if (GRANTED.has(permission)) return true;
  return (
    permission === "clipboard-read" && contents !== null && clipboardReaders.has(contents)
  );
}

const downloadHandlers = new Map<number, (progress: DownloadProgress) => void>();

export function onDownloadFor(
  contents: WebContents,
  handler: (progress: DownloadProgress) => void,
): void {
  downloadHandlers.set(contents.id, handler);
  contents.once("destroyed", () => downloadHandlers.delete(contents.id));
}

export function configureBrowserSession(target: Session): void {
  if (configured.has(target)) return;
  configured.add(target);

  if (!imeIpcRegistered && ipcMain) {
    imeIpcRegistered = true;
    ipcMain.on("pixel:ime-native-input", (event, focused: unknown) => {
      nativeInputFocused.set(event.sender, focused === true);
    });
  }

  if (typeof target.registerPreloadScript === "function") {
    target.registerPreloadScript({ type: "frame", filePath: framePreloadPath() });
  }

  target.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (granted(contents, permission)) return callback(true);
    const gate = permissionGates.get(contents.id);
    if (!gate) return callback(false);
    const page = originOf(contents.getURL());
    if (details.isMainFrame && originOf(details.requestingUrl) !== page) return callback(false);
    const media = "mediaTypes" in details ? details.mediaTypes ?? [] : [];
    const securityOrigin = "securityOrigin" in details ? details.securityOrigin : undefined;
    const cancel = new AbortController();
    const request: PermissionRequest = {
      permission,
      origin: originOf(securityOrigin) || originOf(details.requestingUrl),
      embedder: page,
      mediaTypes: [...media],
      externalURL: "externalURL" in details ? details.externalURL ?? null : null,
      signal: cancel.signal,
    };
    const leave = () => cancel.abort();
    contents.on("did-navigate", leave);
    contents.once("destroyed", leave);
    let answered = false;
    const answer = (allowed: boolean) => {
      if (answered) return;
      answered = true;
      contents.off("did-navigate", leave);
      contents.off("destroyed", leave);
      callback(allowed);
    };
    cancel.signal.addEventListener("abort", () => answer(false));
    gate.request(request).then(answer, () => answer(false));
  });
  target.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (granted(contents, permission)) return true;
    const gate = contents ? permissionGates.get(contents.id) : undefined;
    if (!gate || !contents) return false;
    const mediaType = details.mediaType;
    return gate.check({
      permission,
      origin: originOf(details.securityOrigin) || originOf(requestingOrigin) || requestingOrigin,
      embedder: originOf(contents.getURL()),
      mediaTypes: mediaType === "video" || mediaType === "audio" ? [mediaType] : [],
    });
  });

  target.webRequest.onBeforeRequest({ urls: ["file://*", "file://*/*"] }, (details, callback) => {
    callback({ cancel: details.resourceType === "xhr" });
  });

  target.protocol.handle("file", async (request) => {
    const directory = requestedDirectory(request.url);
    if (directory) return directoryListing(directory);
    const range = request.headers.get("range");
    const ranged = range ? rangeResponse(request.url, range) : null;
    return ranged ?? net.fetch(request, { bypassCustomProtocolHandlers: true });
  });

  target.on("will-download", (_event, item, contents) => {
    const onDownload = downloadHandlers.get(contents.id);
    if (!onDownload) return;
    const savePath = downloadPath(item.getFilename());
    item.setSavePath(savePath);
    const report = (state: DownloadProgress["state"]) =>
      onDownload({
        name: path.basename(savePath),
        savePath,
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        state,
      });
    item.on("updated", (_updated, state) =>
      report(state === "interrupted" ? "failed" : "progressing"),
    );
    item.once("done", (_done, state) => report(state === "completed" ? "done" : "failed"));
    report("progressing");
  });
}

export function persistentPartition(partition: string): string {
  return partition.startsWith("persist:") ? partition : `persist:${partition}`;
}

export function memoryPartition(partition: string): string {
  return partition.replace(/^persist:/, "");
}

function rangeResponse(url: string, range: string): Response | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let file: string;
  let size: number;
  try {
    file = fileURLToPath(new URL(url).href.split(/[?#]/)[0]);
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    size = stat.size;
  } catch {
    return null;
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${size}` },
    });
  }
  const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
  return new Response(body, {
    status: 206,
    headers: {
      "accept-ranges": "bytes",
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": String(end - start + 1),
    },
  });
}

function requestedDirectory(url: string): string | null {
  try {
    const file = fileURLToPath(new URL(url).href.split(/[?#]/)[0]);
    return fs.statSync(file).isDirectory() ? file : null;
  } catch {
    return null;
  }
}

function directoryListing(directory: string): Response {
  const entries = fs
    .readdirSync(directory, { withFileTypes: true })
    .map((entry) => ({ name: entry.name, directory: isDirectory(directory, entry) }))
    .sort((a, b) =>
      a.directory === b.directory ? a.name.localeCompare(b.name) : a.directory ? -1 : 1,
    );
  const parent = path.dirname(directory);
  const rows = entries.map((entry) => {
    const href = pathToFileURL(path.join(directory, entry.name)).toString();
    return `<li><a href="${escapeHtml(href)}">${escapeHtml(entry.name)}${entry.directory ? "/" : ""}</a></li>`;
  });
  const up = parent === directory ? "" : `<li><a href="${pathToFileURL(parent)}">../</a></li>`;
  const html = `<!doctype html><meta charset="utf-8"><title>Index of ${escapeHtml(directory)}</title>
<style>:root{color-scheme:light dark}body{font:14px ui-monospace,Menlo,monospace;margin:2rem}h1{font-size:1rem;font-weight:600;margin:0 0 1rem}ul{list-style:none;padding:0}li{padding:2px 0}a{text-decoration:none}a:hover{text-decoration:underline}</style>
<h1>Index of ${escapeHtml(directory)}</h1><ul>${up}${rows.join("")}</ul>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

function isDirectory(parent: string, entry: fs.Dirent): boolean {
  if (!entry.isSymbolicLink()) return entry.isDirectory();
  try {
    return fs.statSync(path.join(parent, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"]/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!,
  );
}

function downloadPath(filename: string): string {
  const dir = app.getPath("downloads");
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(filename);
  const base = path.basename(filename, ext);
  for (let i = 0; ; i++) {
    const candidate = path.join(dir, i === 0 ? filename : `${base} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}
