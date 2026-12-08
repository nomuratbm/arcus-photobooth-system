import { test } from "node:test";
import assert from "node:assert/strict";
import { PATTERN_TILES, tileCenter, crossedTiles, appendPatternTiles } from "../lib/pattern-input.ts";

test("nine tiles are numbered left to right and top to bottom", () => {
  assert.deepEqual(PATTERN_TILES, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(tileCenter(1), { x: 50, y: 50 });
  assert.deepEqual(tileCenter(5), { x: 150, y: 150 });
  assert.deepEqual(tileCenter(9), { x: 250, y: 250 });
  for (const tile of PATTERN_TILES) {
    assert.deepEqual(crossedTiles(tileCenter(tile), tileCenter(tile)), [tile]);
  }
});

test("fast swipes collect intermediate tiles in traversal order", () => {
  assert.deepEqual(crossedTiles(tileCenter(3), tileCenter(1)), [3, 2, 1]);
  assert.deepEqual(crossedTiles(tileCenter(1), tileCenter(7)), [1, 4, 7]);
  assert.deepEqual(crossedTiles(tileCenter(7), tileCenter(9)), [7, 8, 9]);
  assert.deepEqual(crossedTiles(tileCenter(9), tileCenter(3)), [9, 6, 3]);
  assert.deepEqual(crossedTiles(tileCenter(1), tileCenter(9)), [1, 5, 9]);
});

test("a complete staff swipe serializes correctly even with sparse pointer events", () => {
  const corners = [3, 1, 7, 9, 6, 5].map(tileCenter);
  let pattern = crossedTiles(corners[0], corners[0]);
  for (let i = 1; i < corners.length; i++) {
    pattern = appendPatternTiles(pattern, crossedTiles(corners[i - 1], corners[i]));
  }
  assert.equal(pattern.join(""), "321478965");
});

test("revisiting selected tiles does not duplicate or reorder the pattern", () => {
  const original = [3, 2, 1];
  assert.deepEqual(appendPatternTiles(original, [1, 2, 3, 4, 4]), [3, 2, 1, 4]);
  assert.deepEqual(original, [3, 2, 1]);
  assert.deepEqual(appendPatternTiles([], [0, -1, 10, 1.5, NaN, 5]), [5]);
});

test("gaps, outside points, and invalid coordinates do not select tiles", () => {
  assert.deepEqual(crossedTiles({ x: 100, y: 0 }, { x: 100, y: 300 }), []);
  assert.deepEqual(crossedTiles({ x: -20, y: -20 }, { x: -20, y: 320 }), []);
  assert.deepEqual(crossedTiles({ x: 0, y: 0 }, { x: 0, y: 0 }), []);
  assert.deepEqual(crossedTiles({ x: NaN, y: 0 }, tileCenter(1)), []);
  assert.deepEqual(crossedTiles(tileCenter(1), { x: Infinity, y: 0 }), []);
});

test("pointer capture can follow a swipe outside the grid without extra tiles", () => {
  assert.deepEqual(crossedTiles(tileCenter(3), { x: -100, y: 50 }), [3, 2, 1]);
  assert.deepEqual(crossedTiles({ x: 350, y: 250 }, { x: -50, y: 250 }), [9, 8, 7]);
});
