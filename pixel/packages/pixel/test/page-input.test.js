const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

// input.js imports electron for clipboard access, which only exists inside the Electron runtime.
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? {} : load.call(this, request, ...rest);
};

const { PageInput } = require("../dist/web/input.js");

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

test("discrete SGR wheel ticks use instant scrolling on macOS unless disabled", () => {
  const { calls, target } = fakeTarget();
  target.scale = () => 2;
  const prev = process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS;
  try {
    delete process.env.TERMINAL_BROWSER_INSTANT_WHEEL_TICKS;
    new PageInput(target).wheel({ x: 200, y: 300, deltaX: 0, deltaY: 34, precise: false, mods });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].x, 100);
    assert.equal(calls[0][1].y, 150);
    assert.equal(calls[0][1].hasPreciseScrollingDeltas, process.platform === "darwin");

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
