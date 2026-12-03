import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installTrapCustomMacroCompletion, prepareCustomMacroCompletion } from '../scripts/trap-custom-macro.mjs';

let state;
beforeEach(() => {
  class TestMacro { constructor(data) { Object.assign(this, data); } }
  globalThis.Macro = TestMacro;
  const emitted = [], notices = [], updates = [];
  const gm = { id: 'gm', isGM: true }, player = { id: 'player', isGM: false };
  const macro = new TestMacro({ uuid: 'Macro.custom', type: 'script', flags: {} });
  const meta = { id: 'activation', tileUuid: 'Scene.scene.Tile.trap', gmId: 'gm', userId: 'player' };
  const tile = { uuid: meta.tileUuid, flags: {
    'trap-automator': { trapData: { type: 'trap' }, lastActivationId: meta.id },
    'monks-active-tiles': { active: false }
  }, async update(changes) {
    updates.push(changes);
    this.flags['trap-automator'].customActivation = changes['flags.trap-automator.customActivation'];
  } };
  const calls = [];
  const original = async function (...args) { calls.push({ receiver: this, args }); return 'custom-result'; };
  globalThis.game = { user: gm, users: new Map([[gm.id, gm], [player.id, player]]),
    socket: { emit(channel, packet) { emitted.push({ channel, packet }); } },
    macros: new Map([['custom', macro]]), MonksActiveTiles: { _execute: original } };
  globalThis.ui = { notifications: { warn(message) { notices.push(message); } } };
  globalThis.fromUuid = async uuid => uuid === macro.uuid ? macro : null;
  const context = { tile, _id: 'matt-execution', userId: player.id,
    action: { action: 'runmacro', data: { macroid: macro.uuid, args: '"leave my args alone"', runasgm: 'player' } } };
  state = { macro, meta, tile, gm, player, emitted, notices, updates, calls, original, context };
});

async function prepared() {
  const { context, meta, player, tile } = state;
  assert.equal(await prepareCustomMacroCompletion(context, meta), true);
  game.user = player;
  return { tile, actionId: context._id, args: ['unchanged', { arbitrary: 'custom' }], token: { id: 'token' } };
}

test('preparation stores only activation identity and leaves macro/action/arguments unchanged', async () => {
  const before = structuredClone(state.context.action);
  await prepared();
  assert.equal(state.updates.length, 1);
  assert.deepEqual(state.tile.flags['trap-automator'].customActivation, {
    ...state.meta, executionId: 'matt-execution', macroUuid: 'Macro.custom'
  });
  assert.deepEqual(state.context.action, before);
});

test('the original custom macro receives its original receiver, full context, extra arguments and return value', async () => {
  const context = await prepared();
  const extra = { retained: true };
  assert.equal(await game.MonksActiveTiles._execute.call(state.macro, context, extra), 'custom-result');
  assert.equal(state.calls[0].receiver, state.macro);
  assert.equal(state.calls[0].args[0], context);
  assert.equal(state.calls[0].args[1], extra);
  assert.equal(state.emitted.length, 1);
  assert.deepEqual(state.emitted[0].packet, { action: 'trapComplete', activation: state.meta, userId: 'player' });
});

test('completion is sent after the awaited custom macro finishes, never merely after dispatch', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  game.MonksActiveTiles._execute = async function () { await gate; return 'finished'; };
  const context = await prepared();
  const operation = game.MonksActiveTiles._execute.call(state.macro, context);
  await Promise.resolve();
  assert.equal(state.emitted.length, 0);
  release();
  assert.equal(await operation, 'finished');
  assert.equal(state.emitted.length, 1);
});

test('a throwing custom macro still reports completion and preserves its original rejection', async () => {
  const failure = new Error('Custom macro failed');
  game.MonksActiveTiles._execute = async () => { throw failure; };
  const context = await prepared();
  await assert.rejects(game.MonksActiveTiles._execute.call(state.macro, context), error => error === failure);
  assert.equal(state.emitted.length, 1);
});

test('unrelated macro calls, other executions, other users and rearmed tiles never acknowledge', async () => {
  const context = await prepared();
  const api = game.MonksActiveTiles;
  await api._execute.call(new Macro({ uuid: 'Macro.other', type: 'script', flags: {} }), context);
  await api._execute.call(state.macro, { ...context, actionId: 'other-execution' });
  await api._execute.call(state.macro, { ...context, tile: { ...state.tile, uuid: 'Scene.scene.Tile.other' } });
  game.user = { id: 'other-player' };
  await api._execute.call(state.macro, context);
  game.user = state.player;
  state.tile.flags['trap-automator'].lastActivationId = 'new-activation';
  await api._execute.call(state.macro, context);
  state.tile.flags['trap-automator'].lastActivationId = state.meta.id;
  state.tile.flags['monks-active-tiles'].active = true;
  await api._execute.call(state.macro, context);
  assert.equal(state.calls.length, 6);
  assert.deepEqual(state.emitted, []);
});

test('managed resolver macros are not wrapped with a second completion message', async () => {
  const context = await prepared();
  state.macro.flags['trap-automator'] = { resolver: true };
  await game.MonksActiveTiles._execute.call(state.macro, context);
  assert.deepEqual(state.emitted, []);
  assert.equal(state.calls.length, 1);
});

test('non-final or legacy activations never write completion metadata', async () => {
  assert.equal(await prepareCustomMacroCompletion(state.context), false);
  state.tile.flags['monks-active-tiles'].active = true;
  assert.equal(await prepareCustomMacroCompletion(state.context, state.meta), false);
  assert.deepEqual(state.updates, []);
  assert.deepEqual(state.notices, []);
});

test('MATT entity selectors and legacy macro IDs resolve by the same paths as its action', async () => {
  state.context.action.data.entity = { id: 'Macro.custom' };
  game.MonksActiveTiles.getEntities = async (context, collection) => {
    assert.equal(context, state.context); assert.equal(collection, 'macros');
    return [null, state.macro];
  };
  assert.equal(await prepareCustomMacroCompletion(state.context, state.meta), true);
  delete state.context.action.data.entity;
  state.context.action.data.macroid = 'custom';
  globalThis.fromUuid = async () => { throw new Error('Not a UUID'); };
  assert.equal(await prepareCustomMacroCompletion(state.context, state.meta), true);
});

test('unsupported, missing or unidentifiable macros preserve routing and warn about timeout cleanup', async () => {
  const action = structuredClone(state.context.action);
  state.macro.type = 'chat';
  assert.equal(await prepareCustomMacroCompletion(state.context, state.meta), false);
  state.macro.type = 'script';
  globalThis.fromUuid = async () => null;
  assert.equal(await prepareCustomMacroCompletion(state.context, state.meta), false);
  state.context._id = null;
  assert.equal(await prepareCustomMacroCompletion(state.context, state.meta), false);
  assert.deepEqual(state.context.action, action);
  assert.equal(state.notices.length, 3);
  assert.deepEqual(state.updates, []);
});

test('installer is idempotent and declines an unavailable MATT execution API', () => {
  assert.equal(installTrapCustomMacroCompletion(), true);
  const wrapper = game.MonksActiveTiles._execute;
  assert.equal(installTrapCustomMacroCompletion(), true);
  assert.equal(game.MonksActiveTiles._execute, wrapper);
  delete game.MonksActiveTiles._execute;
  assert.equal(installTrapCustomMacroCompletion(), false);
});

test('acknowledgement failure never replaces a successful custom macro result', async () => {
  const context = await prepared();
  game.socket.emit = () => { throw new Error('Disconnected'); };
  const originalWarn = console.warn;
  console.warn = () => {};
  try { assert.equal(await game.MonksActiveTiles._execute.call(state.macro, context), 'custom-result'); }
  finally { console.warn = originalWarn; }
});
