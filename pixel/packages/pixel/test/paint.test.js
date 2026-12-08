const assert = require("node:assert/strict");
const { test } = require("node:test");

const { BitmapPresenter, presentPaint } = require("../dist/web/paint.js");

function fakeImage(width, height) {
  let copies = 0;
  return {
    getSize: () => ({ width, height }),
    toBitmap: () => {
      copies++;
      return Buffer.alloc(width * height * 4);
    },
    copies: () => copies,
  };
}

test("BitmapPresenter.cancel prevents a queued bitmap drain from clobbering a later SHM frame", async () => {
  const presented = [];
  const surface = { present: (frame) => presented.push(frame) };
  const bitmaps = new BitmapPresenter(surface);
  const image = fakeImage(100, 80);

  assert.equal(bitmaps.push(image, { x: 0, y: 0, width: 100, height: 80 }, false), true);
  bitmaps.cancel();

  let released = false;
  const shmFrame = {
    frameInfo: {
      widgetType: "frame",
      pixelFormat: "bgra",
      fd: 42,
      stride: 400,
      dataSize: 32000,
      contentRect: { x: 0, y: 0, width: 100, height: 80 },
      metadata: {
        pageScaleFactor: 1,
        scrollTree: [{ id: 3, scrollOffset: { x: 0, y: 120 } }],
        drawnLayers: [{ layerId: 4, scrollNodeId: 3 }],
      },
    },
    release: () => {
      released = true;
    },
  };

  assert.equal(
    presentPaint(surface, undefined, shmFrame, image, { x: 0, y: 0, width: 100, height: 80 }, false),
    true,
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(presented.length, 1);
  assert.equal(presented[0].shm.fd, 42);
  assert.ok(presented[0].scrollTree.includes('"scrollTree"'));
  assert.equal(released, false);
  presented[0].released();
  assert.equal(released, true);
});
