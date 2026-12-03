import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Import the real workflow without starting Foundry's initialization lifecycle.
globalThis.Hooks = { once() {}, on() {}, off() {} };
const { TrapAutomator } = await import('../scripts/trap-automator.js');

const DIFFICULTIES = ['+2', '+4', '+6', '+10'];
const HINTS = Object.fromEntries(DIFFICULTIES.map(diff => [diff, `Clue ${diff}`]));

function mergeObject(original, change) {
  const result = structuredClone(original);
  for (const [key, value] of Object.entries(change)) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeObject(result[key] ?? {}, value) : value;
  }
  return result;
}

function fixture({ grid = { size: 100, sizeX: 100, sizeY: 100 }, generation = 14 } = {}) {
  const writes = [];
  const warnings = [];
  const scene = {
    id: 'trap-scene', grid, dimensions: { size: grid.size },
    async createEmbeddedDocuments(type, data) {
      writes.push({ type, data });
      return data;
    }
  };
  const actors = new Map(DIFFICULTIES.map(diff => {
    const prototype = {
      _id: `prototype${diff}`, name: 'Original name', width: 1, height: 1,
      actorData: { stale: true }, hidden: true,
      texture: { src: `hint-${diff}.webp`, scaleX: 1, scaleY: 1 },
      flags: { stealthy: { minimumRange: 30 }, 'other-module': { retain: true } }
    };
    return [`Hint ${diff}`, {
      id: `actor${diff}`, name: `Hint ${diff}`, prototype,
      prototypeToken: { toObject: () => structuredClone(prototype) }
    }];
  }));
  globalThis.game = { release: { generation }, actors: { getName: name => actors.get(name) } };
  globalThis.canvas = {
    grid: { size: 250 },
    scene: { id: 'other-scene', grid: { size: 250 }, createEmbeddedDocuments() {
      throw new Error('Hint creation must use the tile parent, not the viewed scene');
    } }
  };
  globalThis.foundry = { utils: { mergeObject } };
  globalThis.ui = { notifications: { warn: message => warnings.push(message) } };
  globalThis.CONST = { TOKEN_DISPLAY_MODES: { HOVER: 30 } };
  const tile = {
    id: 'trap-tile', parent: scene, x: 500, y: 500,
    width: 300, height: 100, rotation: 0, texture: { anchorX: 0.5, anchorY: 0.5 }
  };
  return { scene, tile, actors, writes, warnings, automator: new TrapAutomator() };
}

beforeEach(() => {
  globalThis.Hooks = { once() {}, on() {}, off() {} };
});

function positions(data) {
  return data.map(({ x, y }) => ({ x, y }));
}

test('new hints surround the visual center of a 3 by 1 v14 tile', async () => {
  const { automator, tile, writes } = fixture();
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].type, 'Token');
  assert.deepEqual(writes[0].data.map(token => token.name), ['Clue +2', 'Clue +4', 'Clue +6', 'Clue +10']);
  assert.deepEqual(positions(writes[0].data), [
    { x: 450, y: 360 }, { x: 640, y: 450 },
    { x: 450, y: 540 }, { x: 260, y: 450 }
  ]);
});

test('1 by 1 tiles remain centered without a half-tile offset', async () => {
  const { automator, tile, writes } = fixture();
  tile.width = tile.height = 100;
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.deepEqual(positions(writes[0].data), [
    { x: 450, y: 360 }, { x: 540, y: 450 },
    { x: 450, y: 540 }, { x: 360, y: 450 }
  ]);
});

test('hint placement rotates around the tile center with a rectangular tile', async () => {
  const { automator, tile, writes } = fixture();
  tile.rotation = 90;
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.deepEqual(positions(writes[0].data), [
    { x: 540, y: 450 }, { x: 450, y: 640 },
    { x: 360, y: 450 }, { x: 450, y: 260 }
  ]);
});

test('hint creation uses the tile parent scene and that scene grid dimensions', async () => {
  const { automator, tile, writes } = fixture({ grid: { size: 100, sizeX: 120, sizeY: 80 } });
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.deepEqual(positions(writes[0].data), [
    { x: 440, y: 370 }, { x: 630, y: 460 },
    { x: 440, y: 550 }, { x: 250, y: 460 }
  ]);
});

test('square-grid fallback works when sizeX and sizeY are not provided', async () => {
  const { automator, tile, writes } = fixture({ grid: { size: 80 } });
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.deepEqual(positions(writes[0].data), [
    { x: 460, y: 370 }, { x: 650, y: 460 },
    { x: 460, y: 550 }, { x: 270, y: 460 }
  ]);
});

test('each hint is centered using its own prototype token dimensions', async () => {
  const { automator, tile, actors, writes } = fixture();
  Object.assign(actors.get('Hint +2').prototype, { width: 0.5, height: 0.5 });
  Object.assign(actors.get('Hint +4').prototype, { width: 2, height: 1 });
  Object.assign(actors.get('Hint +6').prototype, { width: 1, height: 2 });
  Object.assign(actors.get('Hint +10').prototype, { width: 2, height: 3 });
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.deepEqual(positions(writes[0].data), [
    { x: 475, y: 385 }, { x: 590, y: 450 },
    { x: 450, y: 490 }, { x: 210, y: 350 }
  ]);
});

test('native token center calculations take precedence over estimated grid dimensions', async () => {
  const { automator, tile, scene, actors, writes } = fixture();
  const requests = [];
  for (const actor of actors.values()) {
    actor.getTokenDocument = async (data, options) => {
      requests.push({ data, options });
      return { getCenterPoint({ x = 0, y = 0 } = {}) { return { x: x + 73, y: y + 29 }; } };
    };
  }
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.equal(requests.length, 4);
  for (const request of requests) {
    assert.equal(request.options.parent, scene);
    assert.equal(request.data.x, 0);
    assert.equal(request.data.y, 0);
    assert.equal(request.data.actorLink, true);
  }
  assert.deepEqual(positions(writes[0].data), [
    { x: 427, y: 381 }, { x: 617, y: 471 },
    { x: 427, y: 561 }, { x: 237, y: 471 }
  ]);
});

test('v13 tile positions retain their legacy top-left interpretation', async () => {
  const { automator, tile, writes } = fixture({ generation: 13 });
  tile.x = 350;
  tile.y = 450;
  await automator.spawnHintsAroundTile(tile, HINTS);
  assert.deepEqual(positions(writes[0].data), [
    { x: 450, y: 360 }, { x: 640, y: 450 },
    { x: 450, y: 540 }, { x: 260, y: 450 }
  ]);
});

test('prototype flags and appearance survive hint creation without mutating source data', async () => {
  const { automator, tile, actors, writes } = fixture();
  const before = structuredClone(actors.get('Hint +2').prototype);
  await automator.spawnHintsAroundTile(tile, HINTS);
  const created = writes[0].data[0];
  assert.deepEqual(created.flags, { ...before.flags, 'trap-automator': { parentTileUuid: 'Scene.trap-scene.Tile.trap-tile' } });
  assert.deepEqual(created.texture, before.texture);
  assert.equal(created.actorId, 'actor+2');
  assert.equal(created.actorLink, true);
  assert.equal(created.displayName, 30);
  assert.equal(created.hidden, false);
  assert.equal('_id' in created, false);
  assert.equal('actorData' in created, false);
  assert.deepEqual(actors.get('Hint +2').prototype, before);
});

test('missing hint text or actors do not shift the remaining hint to another side', async () => {
  const { automator, tile, actors, writes, warnings } = fixture();
  actors.delete('Hint +4');
  actors.get('Hint +6').prototypeToken = null;
  await automator.spawnHintsAroundTile(tile, { ...HINTS, '+2': '' });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].data.length, 1);
  assert.equal(writes[0].data[0].name, 'Clue +10');
  assert.deepEqual(positions(writes[0].data), [{ x: 260, y: 450 }]);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /Hint \+4/);
  assert.match(warnings[1], /Hint \+6/);
});

test('empty hint sets do not create an empty token batch', async () => {
  const { automator, tile, writes } = fixture();
  await automator.spawnHintsAroundTile(tile, {});
  assert.equal(writes.length, 0);
});
