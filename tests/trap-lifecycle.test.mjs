import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTrapOptions, runTrapActivation, completeTrapActivation, installTrapLifecycle
} from '../scripts/trap-lifecycle.mjs';

const MODULE_ID = 'trap-automator';
let serial = 0;
let state;

function setPath(target, path, value) {
  const keys = path.split('.');
  const leaf = keys.pop();
  let current = target;
  for (const key of keys) current = current[key] ??= {};
  current[leaf] = structuredClone(value);
}

beforeEach(() => {
  const listeners = [];
  const emitted = [];
  const notices = [];
  const gm = { id: 'gm', isGM: true, active: true };
  const player = { id: 'player', isGM: false, active: true };
  globalThis.game = {
    user: gm, users: new Map([[gm.id, gm], [player.id, player]]),
    socket: {
      on(channel, handler) { listeners.push({ channel, handler }); },
      emit(channel, payload) { emitted.push({ channel, payload }); }
    }
  };
  globalThis.foundry = { utils: { randomID: () => `activation-${++serial}` } };
  globalThis.ui = { notifications: {
    warn(message) { notices.push(message); },
    error(message) { notices.push(message); }
  } };
  state = { listeners, emitted, notices, gm, player };
});

function fixture({ maxTriggers = 1, triggerCount = 0, options = true } = {}) {
  const id = `tile-${++serial}`;
  const uuid = `Scene.scene.Tile.${id}`;
  const writes = [];
  const deletions = [];
  const events = [];
  const linked = { id: 'linked-hint', flags: { [MODULE_ID]: { parentTileUuid: uuid } } };
  const neighbor = { id: 'neighbor-hint', flags: { [MODULE_ID]: { parentTileUuid: 'Scene.scene.Tile.somewhere-else' } } };
  const legacy = { id: 'legacy-hint', actor: { name: 'Hint +2' }, flags: {} };
  const scene = {
    id: 'scene', uuid: 'Scene.scene', tokens: new Map([linked, neighbor, legacy].map(t => [t.id, t])),
    async deleteEmbeddedDocuments(type, ids) {
      assert.equal(type, 'Token', 'Cleanup must never delete actors or another document type');
      deletions.push([...ids]);
      events.push('delete-hints');
      for (const id of ids) this.tokens.delete(id);
      return [];
    }
  };
  const tile = {
    id, uuid, parent: scene,
    flags: {
      [MODULE_ID]: { trapData: { type: 'trap', name: 'Mine' }, triggerCount,
        ...(options ? { options: { animation: { src: '', duration: 3 }, maxTriggers } } : {}) },
      'monks-active-tiles': { active: true, actions: [{ id: 'saved-action' }], customValue: 'preserve' },
      unrelated: { value: 42 }
    },
    async update(changes) {
      writes.push(structuredClone(changes));
      events.push('update');
      for (const [key, value] of Object.entries(changes)) setPath(this, key, value);
      return this;
    },
    async delete() { events.push('delete-tile'); this.deleted = true; return this; }
  };
  globalThis.fromUuid = async requested => requested === uuid ? tile : null;
  const context = { tile, userId: 'player', _id: `run-${++serial}`, action: { id: 'resolve', action: 'runmacro' } };
  return { tile, scene, context, writes, deletions, events, linked, neighbor, legacy };
}

test('trap options default to no animation and unlimited triggers', () => {
  assert.deepEqual(normalizeTrapOptions(), { animation: { src: '', duration: 3 }, maxTriggers: 0 });
  assert.deepEqual(normalizeTrapOptions({ maxTriggers: 1 }), { animation: { src: '', duration: 3 }, maxTriggers: 1 });
});

test('valid video paths, HTTPS URLs and supported numeric boundaries are retained', () => {
  for (const src of ['modules/trap-automator/effects/mine.webm', 'https://example.com/mine.mp4?version=2']) {
    assert.deepEqual(normalizeTrapOptions({ animation: { src, duration: 0.1 }, maxTriggers: 2 }),
      { animation: { src, duration: 0.1 }, maxTriggers: 2 });
  }
  assert.equal(normalizeTrapOptions({ animation: { src: '', duration: 30 } }).animation.duration, 30);
});

test('unsafe paths and invalid duration or trigger counts are rejected', () => {
  for (const src of ['javascript:alert(1)', 'data:text/html,test', 'file:///C:/secret.webm', 'https://example.com/effect.html']) {
    assert.throws(() => normalizeTrapOptions({ animation: { src, duration: 3 } }), src);
  }
  for (const duration of [0, -1, 31, Infinity, NaN]) {
    assert.throws(() => normalizeTrapOptions({ animation: { src: '', duration } }), String(duration));
  }
  for (const maxTriggers of [-1, 1.5, Infinity, NaN]) {
    assert.throws(() => normalizeTrapOptions({ maxTriggers }), String(maxTriggers));
  }
});

test('legacy traps with no options pass through without document writes', async () => {
  const f = fixture({ options: false });
  let metadata = 'not-called';
  const result = await runTrapActivation(f.context, async meta => { metadata = meta; return 'legacy-result'; });
  assert.equal(result, 'legacy-result');
  assert.equal(metadata, undefined);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.deletions, []);
  assert.ok(!f.tile.deleted);
});

test('configured usage requires GM authority', async () => {
  const f = fixture(); game.user = state.player;
  let invoked = false;
  const result = await runTrapActivation(f.context, async () => { invoked = true; });
  assert.deepEqual(result, { continue: false });
  assert.equal(invoked, false);
  assert.deepEqual(f.writes, []);
  assert.ok(!f.tile.deleted);
});

test('one-use traps reserve and disable before resolving then remove only their linked hints', async () => {
  const f = fixture();
  let metadata;
  const result = await runTrapActivation(f.context, async meta => {
    metadata = meta;
    assert.equal(f.tile.flags[MODULE_ID].triggerCount, 1);
    assert.equal(f.tile.flags['monks-active-tiles'].active, false);
    assert.equal(f.tile.deleted, undefined);
    f.events.push('resolve');
    return { trapResults: [{ success: false }] };
  });
  assert.deepEqual(result, { trapResults: [{ success: false }] });
  assert.ok(metadata.id);
  assert.equal(metadata.tileUuid, f.tile.uuid);
  assert.equal(metadata.gmId, 'gm');
  assert.equal(metadata.userId, 'player');
  assert.deepEqual(f.deletions, [['linked-hint']]);
  assert.equal(f.scene.tokens.has('neighbor-hint'), true);
  assert.equal(f.scene.tokens.has('legacy-hint'), true);
  assert.equal(f.tile.deleted, true);
  assert.deepEqual(f.events, ['update', 'resolve', 'delete-hints', 'delete-tile']);
  assert.equal(f.tile.flags['monks-active-tiles'].customValue, 'preserve');
  assert.deepEqual(f.tile.flags['monks-active-tiles'].actions, [{ id: 'saved-action' }]);
  assert.deepEqual(f.tile.flags.unrelated, { value: 42 });
});

test('N-use traps remain until the last separate activation', async () => {
  const f = fixture({ maxTriggers: 3 });
  for (let i = 1; i <= 3; i++) {
    await runTrapActivation({ ...f.context, _id: `separate-${++serial}` }, async () => 'done');
    assert.equal(f.tile.flags[MODULE_ID].triggerCount, i);
    assert.equal(!!f.tile.deleted, i === 3);
    assert.equal(f.tile.flags['monks-active-tiles'].active, i !== 3);
  }
  assert.equal(f.deletions.length, 1);
});

test('unlimited traps never disable or delete themselves', async () => {
  const f = fixture({ maxTriggers: 0 });
  for (let i = 0; i < 3; i++) await runTrapActivation({ ...f.context, _id: `unlimited-${++serial}` }, async () => 'done');
  assert.equal(f.tile.flags['monks-active-tiles'].active, true);
  assert.ok(!f.tile.deleted);
  assert.deepEqual(f.deletions, []);
});

test('simultaneous entries into a one-use trap cannot resolve or spend twice', async () => {
  const f = fixture();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const first = runTrapActivation(f.context, async () => { calls++; await gate; return 'first'; });
  const second = runTrapActivation({ ...f.context, _id: `parallel-${++serial}` }, async () => { calls++; return 'second'; });
  release();
  const results = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(f.tile.flags[MODULE_ID].triggerCount, 1);
  assert.equal(results[0], 'first');
  assert.deepEqual(results[1], { continue: false });
  assert.equal(f.deletions.length, 1);
});

test('the same MATT execution and action are not charged twice', async () => {
  const f = fixture({ maxTriggers: 3 });
  let calls = 0;
  await runTrapActivation(f.context, async () => { calls++; return 'done'; });
  await runTrapActivation(f.context, async () => { calls++; return 'duplicate'; });
  assert.equal(calls, 1);
  assert.equal(f.tile.flags[MODULE_ID].triggerCount, 1);
});

test('an already exhausted trap cannot resolve even if its active flag is stale', async () => {
  const f = fixture({ maxTriggers: 1, triggerCount: 1 });
  let called = false;
  const result = await runTrapActivation(f.context, async () => { called = true; });
  assert.equal(called, false);
  assert.deepEqual(result, { continue: false });
  assert.equal(f.tile.flags[MODULE_ID].triggerCount, 1);
});

test('canceling a save consumes the trigger and still exhausts a one-use trap', async () => {
  const f = fixture();
  await runTrapActivation(f.context, async () => ({ trapResults: [] }));
  assert.equal(f.tile.flags[MODULE_ID].triggerCount, 1);
  assert.equal(f.tile.deleted, true);
});

test('resolution errors consume the activation, clean up the exhausted trap, and propagate', async () => {
  const f = fixture();
  const failure = new Error('Save failed');
  await assert.rejects(runTrapActivation(f.context, async () => { throw failure; }), error => error === failure);
  assert.equal(f.tile.flags[MODULE_ID].triggerCount, 1);
  assert.equal(f.tile.deleted, true);
  assert.deepEqual(f.deletions, [['linked-hint']]);
});

test('remote player routing keeps an exhausted tile until completion acknowledgement', async () => {
  const f = fixture();
  installTrapLifecycle();
  let metadata;
  const result = await runTrapActivation(f.context, async meta => { metadata = meta; return { pause: true }; });
  assert.deepEqual(result, { pause: true });
  assert.equal(f.tile.flags['monks-active-tiles'].active, false);
  assert.ok(!f.tile.deleted);
  assert.deepEqual(f.deletions, []);
  game.user = state.player;
  await completeTrapActivation(metadata);
  game.user = state.gm;
  state.listeners[0].handler(state.emitted[0].payload);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.tile.deleted, true);
  assert.deepEqual(f.deletions, [['linked-hint']]);
  state.listeners[0].handler(state.emitted[0].payload);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.deletions.length, 1, 'Duplicate completion must not delete twice');
});

test('completion listeners install once and reject mismatched player or tile acknowledgements', async () => {
  const f = fixture();
  installTrapLifecycle();
  installTrapLifecycle();
  assert.equal(state.listeners.length, 1);
  let metadata;
  await runTrapActivation(f.context, async meta => { metadata = meta; return { pause: true }; });
  const receive = state.listeners[0].handler;
  receive({ action: 'trapComplete', activation: metadata, userId: 'wrong-player' });
  receive({ action: 'trapComplete', activation: { ...metadata, tileUuid: 'Scene.scene.Tile.other' }, userId: 'player' });
  receive({ action: 'trapComplete', activation: { ...metadata, gmId: 'another-gm' }, userId: 'player' });
  receive({ action: 'animationComplete', activation: metadata, userId: 'player' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!f.tile.deleted);
  assert.deepEqual(f.deletions, []);
  receive({ action: 'trapComplete', activation: metadata, userId: 'player' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.tile.deleted, true);
});

test('completion arriving before the routing callback returns does not delete the tile early', async () => {
  const f = fixture();
  installTrapLifecycle();
  await runTrapActivation(f.context, async metadata => {
    state.listeners[0].handler({ action: 'trapComplete', activation: metadata, userId: 'player' });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!f.tile.deleted);
    return { pause: true };
  });
  assert.equal(f.tile.deleted, true);
  assert.deepEqual(f.deletions, [['linked-hint']]);
});

test('player completion requests only notify the GM and never delete local documents', async () => {
  const f = fixture();
  let metadata;
  await runTrapActivation(f.context, async meta => { metadata = meta; return { pause: true }; });
  game.user = state.player;
  await completeTrapActivation(metadata);
  assert.ok(!f.tile.deleted);
  assert.equal(state.emitted.length, 1);
  assert.equal(state.emitted[0].channel, 'module.trap-automator');
  assert.equal(state.emitted[0].payload.action, 'trapComplete');
  assert.equal(state.emitted[0].payload.userId, 'player');
  assert.deepEqual(state.emitted[0].payload.activation, metadata);
});

test('resetting an exhausted trap while its player save is open prevents old completion cleanup', async () => {
  const f = fixture();
  installTrapLifecycle();
  let metadata;
  await runTrapActivation(f.context, async meta => { metadata = meta; return { pause: true }; });
  f.tile.flags[MODULE_ID].triggerCount = 0;
  f.tile.flags['monks-active-tiles'].active = true;
  state.listeners[0].handler({ action: 'trapComplete', activation: metadata, userId: 'player' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!f.tile.deleted);
  assert.deepEqual(f.deletions, []);
  assert.equal(f.tile.flags[MODULE_ID].triggerCount, 0);
  assert.equal(f.tile.flags['monks-active-tiles'].active, true);
});

test('an older completion cannot delete a reset trap that has since exhausted a different activation', async () => {
  const f = fixture();
  installTrapLifecycle();
  let oldMetadata;
  await runTrapActivation(f.context, async meta => { oldMetadata = meta; return { pause: true }; });
  f.tile.flags[MODULE_ID].triggerCount = 0;
  f.tile.flags['monks-active-tiles'].active = true;
  let freshMetadata;
  await runTrapActivation({ ...f.context, _id: `rearmed-${++serial}` }, async meta => {
    freshMetadata = meta; return { pause: true };
  });
  assert.notEqual(oldMetadata.id, freshMetadata.id);
  state.listeners[0].handler({ action: 'trapComplete', activation: oldMetadata, userId: 'player' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!f.tile.deleted);
  assert.deepEqual(f.deletions, []);
  assert.equal(f.tile.flags['monks-active-tiles'].active, false);
  state.listeners[0].handler({ action: 'trapComplete', activation: freshMetadata, userId: 'player' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.tile.deleted, true);
  assert.deepEqual(f.deletions, [['linked-hint']]);
});
