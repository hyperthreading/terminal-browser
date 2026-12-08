const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

// input.js imports electron for clipboard access, which only exists inside the Electron runtime.
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? {} : load.call(this, request, ...rest);
};

const { PageInput } = require("../dist/web/input.js");
const { setNativeInputFocused } = require("../dist/web/browser-session.js");

const mods = { shift: false, alt: false, ctrl: false, super: false };

function fakeTarget() {
  const calls = [];
  const contents = {
    sendInputEvent: (event) => calls.push(["sendInputEvent", event]),
    insertText: (text) => calls.push(["insertText", text]),
  };
  return {
    calls,
    target: {
      contents: () => contents,
      scale: () => 1,
      focus: () => {},
      cdp: async (method, params) => calls.push(["cdp", method, params]),
    },
  };
}

test("text without a key code is inserted into the focused frame through CDP", async () => {
  const { calls, target } = fakeTarget();
  new PageInput(target).key({ key: "unknown", kind: "press", text: "å", mods });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [["cdp", "Input.insertText", { text: "å" }]]);
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const typed = (calls) => calls.filter(([, event]) => event?.type === "char").map(([, event]) => event.keyCode);

test("input held until the page is ready reaches it in order once it is", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  const ready = deferred();
  input.holdUntil(ready.promise);
  for (const key of "abc") input.key({ key, kind: "press", text: key, mods });
  input.pointer({ kind: "down", button: "left", x: 10, y: 20, mods });
  await settle();
  assert.deepEqual(calls, []);
  ready.resolve();
  await settle();
  assert.deepEqual(typed(calls), ["a", "b", "c"]);
  assert.equal(calls.at(-1)[1].type, "mouseDown");
});

test("a hold added while input waits keeps that input waiting for it too", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  const committed = deferred();
  const rendered = deferred();
  input.holdUntil(committed.promise);
  input.key({ key: "a", kind: "press", text: "a", mods });
  committed.promise.then(() => input.holdUntil(rendered.promise));
  committed.resolve();
  await settle();
  input.key({ key: "b", kind: "press", text: "b", mods });
  await settle();
  assert.deepEqual(typed(calls), []);
  rendered.resolve();
  await settle();
  assert.deepEqual(typed(calls), ["a", "b"]);
});

test("input sent with nothing held reaches the page at once", () => {
  const { calls, target } = fakeTarget();
  new PageInput(target).key({ key: "a", kind: "press", text: "a", mods });
  assert.deepEqual(typed(calls), ["a"]);
});

test("a key the page never acknowledges does not hold back the input after it", async () => {
  const { calls, target } = fakeTarget();
  target.cdp = (method) => {
    calls.push(["cdp", method]);
    return new Promise(() => {});
  };
  const input = new PageInput(target);
  const ready = deferred();
  input.holdUntil(ready.promise);
  input.key({ key: "enter", kind: "release", mods });
  input.pointer({ kind: "down", button: "left", x: 10, y: 20, mods });
  ready.resolve();
  await settle();
  assert.deepEqual(
    calls.map(([kind, detail]) => (kind === "cdp" ? detail : detail.type)),
    ["Input.dispatchKeyEvent", "mouseDown"],
  );
});

function rejectable() {
  let reject;
  const promise = new Promise((_, fail) => (reject = fail));
  return { promise, reject };
}

test("input held behind a readiness probe that fails is delivered, and a later hold still holds", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  const committed = deferred();
  const probe = rejectable();
  input.holdUntil(committed.promise);
  input.holdUntil(probe.promise);
  input.key({ key: "a", kind: "press", text: "a", mods });
  committed.resolve();
  await settle();
  assert.deepEqual(typed(calls), []);
  probe.reject(new Error("document replaced"));
  await settle();
  assert.deepEqual(typed(calls), ["a"]);

  const rendered = deferred();
  input.holdUntil(rendered.promise);
  input.key({ key: "b", kind: "press", text: "b", mods });
  await settle();
  assert.deepEqual(typed(calls), ["a"]);
  rendered.resolve();
  await settle();
  assert.deepEqual(typed(calls), ["a", "b"]);
});

test("input sent after a failed probe with nothing queued goes straight through", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  input.holdUntil(Promise.reject(new Error("document replaced")));
  await settle();
  input.key({ key: "a", kind: "press", text: "a", mods });
  await settle();
  assert.deepEqual(typed(calls), ["a"]);
});

test("wheel uses scaled event coordinates even before any pointer move", () => {
  const { calls, target } = fakeTarget();
  target.scale = () => 2;
  new PageInput(target).wheel({ x: 300, y: 420, deltaX: 0, deltaY: 80, precise: true, mods });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "sendInputEvent");
  assert.equal(calls[0][1].type, "mouseWheel");
  assert.equal(calls[0][1].x, 150);
  assert.equal(calls[0][1].y, 210);
  assert.equal(calls[0][1].deltaY, -40);
  assert.equal(calls[0][1].hasPreciseScrollingDeltas, true);
});

test("discrete SGR wheel ticks use instant scrolling unless disabled", () => {
  const { calls, target } = fakeTarget();
  target.scale = () => 2;
  const prev = process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS;
  try {
    delete process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS;
    new PageInput(target).wheel({ x: 200, y: 300, deltaX: 0, deltaY: 34, precise: false, mods });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].x, 100);
    assert.equal(calls[0][1].y, 150);
    assert.equal(calls[0][1].deltaY, -40);
    assert.equal(calls[0][1].hasPreciseScrollingDeltas, true);

    process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS = "0";
    new PageInput(target).wheel({ x: 200, y: 300, deltaX: 0, deltaY: 34, precise: false, mods });
    assert.equal(calls[1][1].hasPreciseScrollingDeltas, false);
  } finally {
    if (prev === undefined) delete process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS;
    else process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS = prev;
  }
});

test("pointer and wheel events populate globalX/globalY and accurate movement deltas", () => {
  const { calls, target } = fakeTarget();
  target.scale = () => 2;
  const input = new PageInput(target);

  input.pointer({ kind: "move", button: "none", mods, x: 100, y: 40 });
  input.pointer({ kind: "move", button: "none", mods, x: 160, y: 90 });
  input.pointer({ kind: "down", button: "left", mods, x: 160, y: 90 });
  input.pointer({ kind: "up", button: "left", mods, x: 160, y: 90 });
  input.wheel({ x: 160, y: 90, deltaX: 0, deltaY: 40, precise: true, mods });
  input.wheel({ x: 160, y: 90, deltaX: 0, deltaY: 20, precise: true, mods: { ...mods, ctrl: true } });

  assert.equal(calls.length, 6);
  assert.deepEqual(
    calls.map(([, ev]) => ({
      type: ev.type,
      x: ev.x,
      y: ev.y,
      globalX: ev.globalX,
      globalY: ev.globalY,
      movementX: ev.movementX,
      movementY: ev.movementY,
    })),
    [
      { type: "mouseMove", x: 50, y: 20, globalX: 50, globalY: 20, movementX: 0, movementY: 0 },
      { type: "mouseMove", x: 80, y: 45, globalX: 80, globalY: 45, movementX: 30, movementY: 25 },
      { type: "mouseDown", x: 80, y: 45, globalX: 80, globalY: 45, movementX: 0, movementY: 0 },
      { type: "mouseUp", x: 80, y: 45, globalX: 80, globalY: 45, movementX: 0, movementY: 0 },
      { type: "mouseWheel", x: 80, y: 45, globalX: 80, globalY: 45, movementX: undefined, movementY: undefined },
      { type: "mouseWheel", x: 80, y: 45, globalX: 80, globalY: 45, movementX: undefined, movementY: undefined },
    ],
  );
});

test("super modifier on non-modifier key chords does not stick meta onto later clicks", () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);

  input.key({ key: "l", kind: "press", text: "l", mods: { ...mods, super: true } });
  input.pointer({ kind: "down", button: "left", mods, x: 20, y: 20 });
  assert.equal(calls.at(-1)[1].modifiers.includes("meta"), false);

  input.key({ key: "leftsuper", kind: "press", mods: { ...mods, super: true } });
  input.pointer({ kind: "down", button: "left", mods, x: 20, y: 20 });
  assert.equal(calls.at(-1)[1].modifiers.includes("meta"), true);

  input.key({ key: "leftsuper", kind: "release", mods });
  input.pointer({ kind: "down", button: "left", mods, x: 20, y: 20 });
  assert.equal(calls.at(-1)[1].modifiers.includes("meta"), false);

  input.key({ key: "rightsuper", kind: "press", mods: { ...mods, super: true } });
  input.releaseModifiers();
  input.pointer({ kind: "down", button: "left", mods, x: 20, y: 20 });
  assert.equal(calls.at(-1)[1].modifiers.includes("meta"), false);
});

test("hover and releaseModifiers clear stuck pressed mouse buttons while preserving drag", () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);

  input.pointer({ kind: "down", button: "left", mods, x: 10, y: 10 });
  input.pointer({ kind: "move", button: "left", mods, x: 20, y: 10 });
  assert.equal(calls.at(-1)[1].modifiers.includes("leftbuttondown"), true);

  input.pointer({ kind: "move", button: "none", mods, x: 30, y: 10 });
  assert.equal(calls.at(-1)[1].modifiers.includes("leftbuttondown"), false);

  input.pointer({ kind: "down", button: "right", mods, x: 30, y: 10 });
  input.releaseModifiers();
  input.pointer({ kind: "move", button: "left", mods, x: 35, y: 10 });
  assert.equal(calls.at(-1)[1].modifiers.includes("rightbuttondown"), false);
});

test("in-flight focus promise queues pointer events in order and skips destroyed targets", async () => {
  let resolveFocus;
  const focusPromise = new Promise((resolve) => {
    resolveFocus = resolve;
  });
  const calls = [];
  let destroyed = false;
  const contents = {
    sendInputEvent: (event) => calls.push(event.type),
    isDestroyed: () => destroyed,
  };
  const input = new PageInput({
    contents: () => contents,
    scale: () => 1,
    focus: () => focusPromise,
    cdp: async () => {},
  });

  input.pointer({ kind: "move", button: "none", mods, x: 10, y: 10 });
  input.pointer({ kind: "down", button: "left", mods, x: 10, y: 10 });
  input.pointer({ kind: "up", button: "left", mods, x: 10, y: 10 });
  assert.deepEqual(calls, []);

  resolveFocus();
  await focusPromise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["mouseMove", "mouseDown", "mouseUp"]);

  let resolveSecond;
  const secondPromise = new Promise((resolve) => {
    resolveSecond = resolve;
  });
  const input2 = new PageInput({
    contents: () => contents,
    scale: () => 1,
    focus: () => secondPromise,
    cdp: async () => {},
  });
  calls.length = 0;
  input2.pointer({ kind: "down", button: "left", mods, x: 10, y: 10 });
  destroyed = true;
  resolveSecond();
  await secondPromise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
});

test("composed Hangul text uses CDP insertText without sendInputEvent and preserves order with ASCII keys", async () => {
  const events = [];
  const resolvers = [];
  const contents = {
    sendInputEvent: (event) => events.push(["send", event.type, event.keyCode]),
  };
  const input = new PageInput({
    contents: () => contents,
    scale: () => 1,
    focus: () => {},
    cdp: (method, params) => {
      events.push(["cdp-start", method, params.text]);
      return new Promise((resolve) => {
        resolvers.push(() => {
          events.push(["cdp-done", method, params.text]);
          resolve();
        });
      });
    },
  });

  // Stray jamo release emitted by Kitty flag 2 during IME composition is ignored
  input.key({ key: "ㅎ", kind: "release", mods });
  input.key({ key: "한", kind: "press", text: "한", mods });
  input.key({ key: " ", kind: "press", text: " ", mods });
  input.key({ key: "글", kind: "press", text: "글", mods });

  assert.deepEqual(events, [["cdp-start", "Input.insertText", "한"]]);

  resolvers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, [
    ["cdp-start", "Input.insertText", "한"],
    ["cdp-done", "Input.insertText", "한"],
    ["send", "rawKeyDown", " "],
    ["send", "char", " "],
    ["cdp-start", "Input.insertText", "글"],
  ]);

  resolvers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events.at(-1), ["cdp-done", "Input.insertText", "글"]);
});

test("shifted uppercase ASCII press is cleaned up by lowercase Kitty release", () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);

  input.key({ key: "A", kind: "press", text: "A", mods });
  input.key({ key: "a", kind: "release", mods });

  assert.deepEqual(
    calls.map(([, ev]) => [ev.type, ev.keyCode]),
    [
      ["rawKeyDown", "A"],
      ["char", "A"],
      ["keyUp", "A"],
    ],
  );
});

test("Hangul jamo keys compose via CDP imeSetComposition and insertText without splitting", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  const typeJamo = (jamo) => {
    for (const ch of jamo) {
      input.key({ key: ch, kind: "press", text: ch, mods });
      input.key({ key: ch, kind: "release", mods });
    }
  };

  typeJamo("ㅎㅏㄴㄱㅡㄹ");
  input.key({ key: " ", kind: "press", text: " ", mods });
  input.key({ key: " ", kind: "release", mods });
  await new Promise((resolve) => setImmediate(resolve));

  const cdpCalls = calls.filter(([kind]) => kind === "cdp").map(([, m, p]) => [m, p.text]);
  assert.deepEqual(cdpCalls, [
    ["Input.imeSetComposition", "ㅎ"],
    ["Input.imeSetComposition", "하"],
    ["Input.imeSetComposition", "한"],
    ["Input.insertText", "한"],
    ["Input.imeSetComposition", "ㄱ"],
    ["Input.imeSetComposition", "그"],
    ["Input.imeSetComposition", "글"],
    ["Input.insertText", "글"],
  ]);
  const spaceCalls = calls.filter(([kind]) => kind === "sendInputEvent").map(([, ev]) => [ev.type, ev.keyCode]);
  assert.deepEqual(spaceCalls, [
    ["rawKeyDown", " "],
    ["char", " "],
    ["keyUp", " "],
  ]);
});

test("Hangul composer handles shifted jamo, standalone Shift, carry-over, and Backspace decomposition", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);

  // "있어" with standalone leftshift press/release mid-syllable
  input.key({ key: "ㅇ", kind: "press", text: "ㅇ", mods });
  input.key({ key: "ㅣ", kind: "press", text: "ㅣ", mods });
  input.key({ key: "leftshift", kind: "press", mods: { ...mods, shift: true } });
  input.key({ key: "ㅅ", kind: "press", text: "ㅆ", mods: { ...mods, shift: true } });
  input.key({ key: "ㅅ", kind: "release", mods: { ...mods, shift: true } });
  input.key({ key: "leftshift", kind: "release", mods });
  input.key({ key: "ㅇ", kind: "press", text: "ㅇ", mods });
  input.key({ key: "ㅓ", kind: "press", text: "ㅓ", mods });
  input.commitComposition();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    calls.filter(([kind]) => kind === "cdp").map(([, m, p]) => [m, p.text]),
    [
      ["Input.imeSetComposition", "ㅇ"],
      ["Input.imeSetComposition", "이"],
      ["Input.imeSetComposition", "있"],
      ["Input.insertText", "있"],
      ["Input.imeSetComposition", "ㅇ"],
      ["Input.imeSetComposition", "어"],
      ["Input.insertText", "어"],
    ],
  );

  // Backspace decomposes "닭" -> "달" -> "다" -> "ㄷ" -> "" without sending Backspace key
  calls.length = 0;
  for (const ch of "ㄷㅏㄹㄱ") {
    input.key({ key: ch, kind: "press", text: ch, mods });
  }
  for (let i = 0; i < 4; i++) {
    input.key({ key: "backspace", kind: "press", mods });
    input.key({ key: "backspace", kind: "release", mods });
  }
  input.key({ key: "backspace", kind: "press", mods });
  input.key({ key: "backspace", kind: "release", mods });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    calls.filter(([kind]) => kind === "cdp").map(([, m, p]) => [m, p.text]),
    [
      ["Input.imeSetComposition", "ㄷ"],
      ["Input.imeSetComposition", "다"],
      ["Input.imeSetComposition", "달"],
      ["Input.imeSetComposition", "닭"],
      ["Input.imeSetComposition", "달"],
      ["Input.imeSetComposition", "다"],
      ["Input.imeSetComposition", "ㄷ"],
      ["Input.imeSetComposition", ""],
    ],
  );
  assert.deepEqual(
    calls.filter(([kind]) => kind === "sendInputEvent").map(([, ev]) => [ev.type, ev.keyCode]),
    [
      ["rawKeyDown", "backspace"],
      ["keyUp", "backspace"],
    ],
  );
});

test("Hangul composition commits before pointer down, Enter, and releaseModifiers", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);

  for (const ch of "ㅎㅏㄴ") {
    input.key({ key: ch, kind: "press", text: ch, mods });
  }
  input.pointer({ kind: "move", button: "none", mods, x: 10, y: 10 });
  assert.equal(calls.filter(([k, m]) => k === "cdp" && m === "Input.insertText").length, 0);

  input.pointer({ kind: "down", button: "left", mods, x: 10, y: 10 });
  await new Promise((resolve) => setImmediate(resolve));
  const insertIdx = calls.findIndex(([k, m, p]) => k === "cdp" && m === "Input.insertText" && p.text === "한");
  const downIdx = calls.findIndex(([k, ev]) => k === "sendInputEvent" && ev.type === "mouseDown");
  assert.ok(insertIdx >= 0 && downIdx > insertIdx, "commit must precede mouseDown");

  calls.length = 0;
  for (const ch of "ㄱㅡㄹ") {
    input.key({ key: ch, kind: "press", text: ch, mods });
  }
  input.key({ key: "enter", kind: "press", mods });
  await new Promise((resolve) => setImmediate(resolve));
  const cdpSequence = calls.filter(([k]) => k === "cdp").map(([, m, p]) => [m, p.type ?? p.text]);
  assert.deepEqual(cdpSequence.slice(-3), [
    ["Input.insertText", "글"],
    ["Input.dispatchKeyEvent", "rawKeyDown"],
    ["Input.dispatchKeyEvent", "char"],
  ]);

  calls.length = 0;
  for (const ch of "ㅇㅏ") {
    input.key({ key: ch, kind: "press", text: ch, mods });
  }
  input.releaseModifiers();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ["cdp", "Input.insertText", { text: "아" }]);
});

test("native input focus selects the composing syllable so ::selection replaces Chromium's yellow highlight", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);

  input.key({ key: "ㅎ", kind: "press", text: "ㅎ", mods });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), [
    "cdp",
    "Input.imeSetComposition",
    { text: "ㅎ", selectionStart: 1, selectionEnd: 1 },
  ]);

  calls.length = 0;
  setNativeInputFocused(target.contents(), true);
  input.key({ key: "ㅏ", kind: "press", text: "ㅏ", mods });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), [
    "cdp",
    "Input.imeSetComposition",
    { text: "하", selectionStart: 0, selectionEnd: 1 },
  ]);

  calls.length = 0;
  setNativeInputFocused(target.contents(), false);
  input.key({ key: "ㄴ", kind: "press", text: "ㄴ", mods });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), [
    "cdp",
    "Input.imeSetComposition",
    { text: "한", selectionStart: 1, selectionEnd: 1 },
  ]);
});
