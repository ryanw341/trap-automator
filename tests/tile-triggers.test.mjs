import test from 'node:test';
import assert from 'node:assert/strict';
import { installTrapTileGeometry, tokenCenter, foundryGeneration } from '../scripts/tile-triggers.mjs';

function tileClass() {
  return class TileDocument {
    constructor(data = {}) {
      Object.assign(this, {
        x: 500, y: 500, width: 300, height: 100, rotation: 0,
        texture: { anchorX: 0.5, anchorY: 0.5, scaleX: 1, scaleY: 1 },
        flags: {
          'trap-automator': { trapData: { type: 'trap', DC: 15, name: 'Existing trap' } },
          'monks-active-tiles': { active: true, trigger: 'enter', actions: [{ id: 'original', data: { macroid: 'Macro.custom' } }] }
        }
      }, data);
    }
    pointWithin(...args) { this.delegated = { method: 'pointWithin', args }; return 'native-containment'; }
    getIntersections(...args) { this.delegated = { method: 'getIntersections', args }; return 'native-crossings'; }
  };
}

function install() {
  const TileDocument = tileClass();
  assert.equal(installTrapTileGeometry({ generation: 14, TileDocument }), true);
  return TileDocument;
}

const tokenAt = (x, y, width = 1, height = 1) => ({ x, y, width, height, parent: { dimensions: { size: 100 } } });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} ≈ ${expected}`);

test('an existing 3x1 trap triggers at the visible left edge before the old displaced boundary', () => {
  const TileDocument = install();
  const tile = new TileDocument();
  const before = JSON.stringify(tile);
  const token = tokenAt(200, 450); // Center (250,500) is outside the visual tile.
  assert.equal(tile.pointWithin({ x: 250, y: 500 }), false);
  assert.equal(tile.pointWithin({ x: 400, y: 500 }), true);
  const hits = tile.getIntersections(token, { x: 350, y: 450 });
  assert.equal(hits.length, 1);
  near(hits[0].x, 350);
  near(hits[0].y, 500);
  near(hits[0].t0, 2 / 3);
  assert.equal(JSON.stringify(tile), before, 'no document writes or macro/action changes are needed');
});

test('1x1, tiny, tall, wide, and resized traps all use current pixel dimensions', () => {
  const TileDocument = install();
  const tile = new TileDocument();
  for (const [width, height] of [[100,100], [25,40], [100,400], [450,120]]) {
    tile.width = width;
    tile.height = height;
    const left = 500 - width / 2;
    const hits = tile.getIntersections(tokenAt(left - 100, 450), { x: 450, y: 450 });
    assert.equal(hits.length, 1, `${width}x${height}`);
    near(hits[0].x, left);
    near(hits[0].y, 500);
  }
});

test('entering from all four sides and passing entirely through a large trap works', () => {
  const TileDocument = install();
  const tile = new TileDocument();
  for (const [start, end, expected] of [
    [[200,450], [450,450], [350,500]], [[700,450], [450,450], [650,500]],
    [[450,350], [450,450], [500,450]], [[450,550], [450,450], [500,550]]
  ]) {
    const hits = tile.getIntersections(tokenAt(...start), { x: end[0], y: end[1] });
    assert.equal(hits.length, 1);
    near(hits[0].x, expected[0]); near(hits[0].y, expected[1]);
  }
  const through = tile.getIntersections(tokenAt(200,450), { x: 700, y: 450 });
  assert.deepEqual(through.map(hit => hit.x), [350,650]);
  assert.ok(through[0].t0 < through[1].t0);
});

test('containment and crossings agree on rotated and custom-anchor traps', () => {
  const TileDocument = install();
  const rotated = new TileDocument({ rotation: 90 });
  assert.equal(rotated.pointWithin({ x: 500, y: 400 }), true);
  assert.equal(rotated.pointWithin({ x: 400, y: 500 }), false);
  const hits = rotated.getIntersections(tokenAt(450,200), { x: 450, y: 350 });
  near(hits[0].x, 500); near(hits[0].y, 350);
  const corner = new TileDocument({ texture: { anchorX: 0, anchorY: 0 } });
  assert.equal(corner.pointWithin({ x: 600, y: 550 }), true);
  assert.equal(corner.pointWithin({ x: 400, y: 500 }), false);
  near(corner.getIntersections(tokenAt(350,500), { x: 550, y: 500 })[0].x, 500);
});

test('a disabled trap cannot produce crossings, and paths away from the trap do not trigger', () => {
  const TileDocument = install();
  const tile = new TileDocument();
  assert.deepEqual(tile.getIntersections(tokenAt(200,200), { x: 700, y: 200 }), []);
  assert.deepEqual(tile.getIntersections(tokenAt(450,450), { x: 450, y: 450 }), []);
  tile.flags['monks-active-tiles'].active = false;
  assert.deepEqual(tile.getIntersections(tokenAt(200,450), { x: 700, y: 450 }), []);
});

test('caches and unrelated active tiles delegate unchanged, preserving receiver and arguments', () => {
  const TileDocument = install();
  for (const flags of [{}, { 'trap-automator': { trapData: { type: 'cache' } } }]) {
    const tile = new TileDocument({ flags });
    const point = { x: 400, y: 500 };
    assert.equal(tile.pointWithin(point, 'extra'), 'native-containment');
    assert.deepEqual(tile.delegated.args, [point, 'extra']);
    assert.equal(tile.getIntersections(point, point, 'extra'), 'native-crossings');
    assert.deepEqual(tile.delegated.args, [point, point, 'extra']);
  }
});

test('v13 keeps the original MATT methods, and repeated v14 installation is idempotent', () => {
  const TileDocument = tileClass();
  const original = TileDocument.prototype.getIntersections;
  assert.equal(installTrapTileGeometry({ generation: 13, TileDocument }), false);
  assert.equal(TileDocument.prototype.getIntersections, original);
  installTrapTileGeometry({ generation: 14, TileDocument });
  const patched = TileDocument.prototype.getIntersections;
  installTrapTileGeometry({ generation: 14, TileDocument });
  assert.equal(TileDocument.prototype.getIntersections, patched);
  assert.equal(installTrapTileGeometry({ generation: 14, TileDocument: class {} }), false);
});

test('movement crossings use the same midpoint as the MATT dispatcher and support partial destinations', () => {
  const TileDocument = install();
  const token = { ...tokenAt(200,450), getCenterPoint() {
    throw new Error('Using a different center from the dispatcher would misalign the trigger');
  } };
  const hits = new TileDocument().getIntersections(token, { x: 350 });
  near(hits[0].x, 350); near(hits[0].y, 500);
});

test('token offsets honor token sizes and the dispatcher scene dimensions', () => {
  assert.deepEqual(tokenCenter({ ...tokenAt(10,20,2,3), parent: { grid: { sizeX: 80, sizeY: 120 }, dimensions: { size: 100 } } }), { x: 110, y: 170 });
  assert.deepEqual(tokenCenter({ x: 10, y: 20 }), { x: 10, y: 20 });
  assert.deepEqual(tokenCenter(tokenAt(10,20), { x: 0, y: 0 }), { x: 50, y: 50 });
});

test('custom transparency contours and texture scaling stay aligned with containment', () => {
  const TileDocument = install();
  const tile = new TileDocument({ texture: { anchorX: 0.5, anchorY: 0.5, scaleX: 2, scaleY: 1 } });
  tile.flags['monks-active-tiles'].usealpha = true;
  // Only the middle 100 pixels of the tile texture are opaque.
  const points = [100,0, 200,0, 200,100, 100,100];
  let built = 0;
  tile._object = { _findTextureBorder() {
    built++;
    this._textureBorderPoints = points;
    this._texturePolygon = { contains: (x,y) => x >= 100 && x <= 200 && y >= 0 && y <= 100 };
  } };
  assert.equal(tile.pointWithin({ x: 350, y: 500 }), false);
  assert.equal(tile.pointWithin({ x: 450, y: 500 }), true);
  const hits = tile.getIntersections(tokenAt(250,450), { x: 650, y: 450 });
  assert.deepEqual(hits.map(hit => hit.x), [400,600]);
  assert.equal(built, 1, 'reuse MATT alpha mask rather than regenerating it per call');
});

test('unsupported custom alpha-mask implementations delegate to MATT', () => {
  const TileDocument = install();
  const tile = new TileDocument();
  tile.flags['monks-active-tiles'].usealpha = true;
  assert.equal(tile.pointWithin({ x: 500, y: 500 }), 'native-containment');
  assert.equal(tile.getIntersections(tokenAt(200,450), { x: 700, y: 450 }), 'native-crossings');
});

test('version detection supports release metadata and the version-string fallback', () => {
  const previous = globalThis.game;
  try {
    globalThis.game = { release: { generation: 14 }, version: '13.0' };
    assert.equal(foundryGeneration(), 14);
    globalThis.game = { version: '14.363' };
    assert.equal(foundryGeneration(), 14);
    globalThis.game = {};
    assert.equal(foundryGeneration(), 13);
  } finally { globalThis.game = previous; }
});
