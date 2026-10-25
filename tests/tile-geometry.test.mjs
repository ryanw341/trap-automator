import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tileGeometry, worldToTile, tileToWorld, tileHintSpots, rectanglePoints, segmentIntersections
} from '../scripts/tile-geometry.mjs';

const tile = (extra = {}) => ({ x: 500, y: 500, width: 300, height: 100, rotation: 0, ...extra });
function close(actual, expected, epsilon = 1e-8) {
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} should be approximately ${expected}`);
}
function closePoint(actual, expected) {
  close(actual.x, expected.x);
  close(actual.y, expected.y);
}
function center(points) {
  return { x: points.reduce((total, point) => total + point.x, 0) / points.length,
    y: points.reduce((total, point) => total + point.y, 0) / points.length };
}

test('v14 geometry uses the anchor position with a centered default anchor', () => {
  assert.deepEqual(tileGeometry(tile()), {
    x: 500, y: 500, width: 300, height: 100, rotation: 0, anchorX: 0.5, anchorY: 0.5
  });
  closePoint(worldToTile({ x: 350, y: 450 }, tileGeometry(tile())), { x: 0, y: 0 });
  closePoint(worldToTile({ x: 650, y: 550 }, tileGeometry(tile())), { x: 300, y: 100 });
});

test('v13 preserves top-left positioning and center rotation regardless of texture anchors', () => {
  const geometry = tileGeometry(tile({ texture: { anchorX: 0, anchorY: 1 } }), 13);
  assert.deepEqual(geometry, { x: 650, y: 550, width: 300, height: 100, rotation: 0, anchorX: 0.5, anchorY: 0.5 });
  closePoint(tileToWorld({ x: 0, y: 0 }, geometry), { x: 500, y: 500 });
  closePoint(center(tileHintSpots(tile(), 13)), { x: 650, y: 550 });
});

test('v14 custom and out-of-bounds anchors preserve the physical tile center', () => {
  for (const [anchorX, anchorY] of [[0, 0], [1, 1], [0.25, 0.8], [-0.5, 1.5]]) {
    const input = tile({ texture: { anchorX, anchorY } });
    const expected = { x: input.x + (0.5 - anchorX) * input.width, y: input.y + (0.5 - anchorY) * input.height };
    closePoint(tileToWorld({ x: 150, y: 50 }, tileGeometry(input)), expected);
    closePoint(center(tileHintSpots(input)), expected);
  }
});

test('hint centers form a balanced ring around a wide tile instead of its corner', () => {
  const input = tile();
  assert.deepEqual(tileHintSpots(input), [
    { x: 500, y: 410 }, { x: 690, y: 500 }, { x: 500, y: 590 }, { x: 310, y: 500 }
  ]);
  closePoint(center(tileHintSpots(input)), { x: 500, y: 500 });
});

test('hint placement works for sub-grid, square, wide, tall and zero-sized tiles', () => {
  for (const [width, height] of [[25, 40], [100, 100], [800, 100], [100, 900], [0, 0]]) {
    const spots = tileHintSpots(tile({ width, height }));
    closePoint(center(spots), { x: 500, y: 500 });
    closePoint(spots[0], { x: 500, y: 500 - height / 2 - 40 });
    closePoint(spots[1], { x: 500 + width / 2 + 40, y: 500 });
  }
});

test('hint placement follows a ninety-degree rotation around the anchor', () => {
  const spots = tileHintSpots(tile({ rotation: 90 }));
  [{ x: 590, y: 500 }, { x: 500, y: 690 }, { x: 410, y: 500 }, { x: 500, y: 310 }]
    .forEach((expected, index) => closePoint(spots[index], expected));
});

test('forty-five-degree rotation with a custom anchor keeps hints centered on the rotated tile', () => {
  const input = tile({ rotation: 45, texture: { anchorX: 0, anchorY: 0 } });
  const c = Math.SQRT1_2;
  closePoint(center(tileHintSpots(input)), { x: 500 + 100 * c, y: 500 + 200 * c });
  closePoint(tileHintSpots(input)[0], { x: 500 + 190 * c, y: 500 + 110 * c });
});

test('world/local conversions round-trip rotated points and nonuniform or negative texture scales', () => {
  for (const generation of [13, 14]) {
    for (const rotation of [0, 45, 90, 220]) {
      const geometry = tileGeometry(tile({ rotation, texture: { anchorX: 0.2, anchorY: 0.8 } }), generation);
      for (const scale of [{}, { scaleX: 2, scaleY: 0.5 }, { scaleX: -1.5, scaleY: 3 }]) {
        const world = { x: 338.1, y: 789.4 };
        const local = { x: 63.4, y: -22.3 };
        closePoint(tileToWorld(worldToTile(world, geometry, scale), geometry, scale), world);
        closePoint(worldToTile(tileToWorld(local, geometry, scale), geometry, scale), local);
      }
    }
  }
});

test('tile dimensions are normalized without mutating the input', () => {
  const input = tile({ width: -200, height: -50 });
  const original = structuredClone(input);
  assert.equal(tileGeometry(input).width, 200);
  assert.equal(tileGeometry(input).height, 50);
  assert.deepEqual(rectanglePoints(tileGeometry(input)), [
    { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 50 }, { x: 0, y: 50 }
  ]);
  assert.deepEqual(input, original);
});

test('invalid geometry, points, scales and padding fail explicitly instead of producing NaN positions', () => {
  for (const invalid of [NaN, Infinity, -Infinity, '100']) {
    for (const field of ['x', 'y', 'width', 'height', 'rotation']) {
      assert.throws(() => tileGeometry(tile({ [field]: invalid })), TypeError);
    }
    assert.throws(() => tileGeometry(tile({ texture: { anchorX: invalid } })), TypeError);
    assert.throws(() => worldToTile({ x: invalid, y: 0 }, tileGeometry(tile())), TypeError);
    assert.throws(() => tileToWorld({ x: 0, y: invalid }, tileGeometry(tile())), TypeError);
    assert.throws(() => tileHintSpots(tile(), 14, invalid), TypeError);
  }
  for (const scaleX of [0, Infinity, NaN]) {
    assert.throws(() => worldToTile({ x: 1, y: 2 }, tileGeometry(tile()), { scaleX }), RangeError);
    assert.throws(() => tileToWorld({ x: 1, y: 2 }, tileGeometry(tile()), { scaleX }), RangeError);
  }
  assert.throws(() => tileHintSpots(tile(), 14, -1), RangeError);
});

test('large centered tile entry hits the visible edge even when the old top-left rectangle would miss', () => {
  const geometry = tileGeometry(tile());
  const start = worldToTile({ x: 250, y: 500 }, geometry);
  const end = worldToTile({ x: 400, y: 500 }, geometry);
  const hits = segmentIntersections(start, end, rectanglePoints(geometry));
  assert.equal(hits.length, 1);
  closePoint(tileToWorld(hits[0], geometry), { x: 350, y: 500 });
  close(hits[0].t0, 2 / 3);
});

test('outside-to-outside movement returns two crossings in travel order', () => {
  const geometry = tileGeometry(tile());
  const hits = segmentIntersections({ x: -50, y: 50 }, { x: 350, y: 50 }, rectanglePoints(geometry));
  assert.deepEqual(hits, [{ x: 0, y: 50, t0: 0.125 }, { x: 300, y: 50, t0: 0.875 }]);
  const reversed = segmentIntersections({ x: 350, y: 50 }, { x: -50, y: 50 }, rectanglePoints(geometry));
  assert.deepEqual(reversed, [{ x: 300, y: 50, t0: 0.125 }, { x: 0, y: 50, t0: 0.875 }]);
});

test('corner crossings are unique and closed polygon input does not duplicate hits', () => {
  const points = rectanglePoints({ width: 100, height: 100 });
  points.push(points[0]);
  const hits = segmentIntersections({ x: -100, y: -100 }, { x: 200, y: 200 }, points);
  assert.equal(hits.length, 2);
  closePoint(hits[0], { x: 0, y: 0 });
  closePoint(hits[1], { x: 100, y: 100 });
  close(hits[0].t0, 1 / 3);
  close(hits[1].t0, 2 / 3);
});

test('segment endpoints on the boundary have t0 zero or one', () => {
  const points = rectanglePoints({ width: 100, height: 100 });
  assert.deepEqual(segmentIntersections({ x: -50, y: 25 }, { x: 0, y: 25 }, points), [{ x: 0, y: 25, t0: 1 }]);
  assert.deepEqual(segmentIntersections({ x: 0, y: 25 }, { x: 50, y: 25 }, points), [{ x: 0, y: 25, t0: 0 }]);
});

test('no movement, no boundary crossing and degenerate shapes produce no hits', () => {
  const points = rectanglePoints({ width: 100, height: 100 });
  for (const [start, end] of [
    [{ x: 0, y: 20 }, { x: 0, y: 20 }],
    [{ x: 30, y: 20 }, { x: 70, y: 80 }],
    [{ x: -20, y: -20 }, { x: 120, y: -20 }],
    [{ x: -50, y: 50 }, { x: -10, y: 50 }]
  ]) assert.deepEqual(segmentIntersections(start, end, points), []);
  assert.deepEqual(segmentIntersections({ x: -10, y: 10 }, { x: 20, y: 10 }, rectanglePoints({ width: 0, height: 100 })), []);
  assert.deepEqual(segmentIntersections({ x: -10, y: 10 }, { x: 20, y: 10 }, []), []);
});

test('rotated, anchored and scaled paths preserve crossing positions and fractions', () => {
  const geometry = tileGeometry(tile({ rotation: 45, texture: { anchorX: 0.2, anchorY: 0.8 } }));
  const scale = { scaleX: 2, scaleY: -0.5 };
  const start = tileToWorld({ x: -100, y: 25 }, geometry, scale);
  const end = tileToWorld({ x: 100, y: 25 }, geometry, scale);
  const hits = segmentIntersections(worldToTile(start, geometry, scale), worldToTile(end, geometry, scale), rectanglePoints(geometry));
  assert.equal(hits.length, 1);
  close(hits[0].t0, 0.5);
  const crossing = tileToWorld(hits[0], geometry, scale);
  closePoint(crossing, { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 });
});

test('concave polygon crossings retain every entry and exit in path order', () => {
  const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 75, y: 100 },
    { x: 75, y: 25 }, { x: 25, y: 25 }, { x: 25, y: 100 }, { x: 0, y: 100 }];
  const hits = segmentIntersections({ x: -50, y: 50 }, { x: 150, y: 50 }, points);
  assert.deepEqual(hits.map(hit => hit.x), [0, 25, 75, 100]);
  assert.deepEqual(hits.map(hit => hit.t0), [0.25, 0.375, 0.625, 0.75]);
});
