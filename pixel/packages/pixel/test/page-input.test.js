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
