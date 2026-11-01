import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrapRoll } from '../scripts/trap-rolls.mjs';

let state;

beforeEach(() => {
  state = { messages: [], notifications: [], damageRolls: [], damageValue: 9 };
  globalThis.CONFIG = { Dice: { DamageRoll: class {
    constructor(formula, data, options) {
      if (formula === 'invalid') throw new Error('Invalid dice formula');
      this.formula = formula;
      this.data = data;
      this.options = options;
      state.damageRolls.push(this);
    }
    async evaluate() { this.total = this.formula === '0' ? 0 : state.damageValue; this.evaluated = true; return this; }
    toJSON() { return { formula: this.formula, options: this.options, total: this.total, evaluated: this.evaluated }; }
  } } };
  globalThis.ChatMessage = {
    getSpeaker: ({ actor, token }) => ({ actor: actor.id, token: token.id }),
    async create(message) { state.messages.push(message); return message; }
  };
  globalThis.ui = { notifications: { error: message => state.notifications.push(message) } };
});

function fixture(total = 12) {
  const calls = [];
  const roll = { total, formula: '1d20 + 3', evaluated: true, options: {} };
  const actor = {
    id: 'actor',
    getRollData: () => ({ mod: 3 }),
    async rollSavingThrow(...args) { calls.push(args); return [roll]; }
  };
  return {
    actor, token: { id: 'token' }, calls, roll,
    trap: { name: 'Needle trap', flavor: 'A hidden needle strikes.', saveType: 'dex', DC: 18,
      hiddenDC: 18, damageFormula: '2d6 + 1', damageType: 'poison', failText: 'The needle catches you.',
      successText: 'You pull away.', halfDamageOnSuccess: false }
  };
}

test('failed saves automatically roll typed damage and post both evaluated rolls without applying HP', async () => {
  const f = fixture();
  f.actor.update = () => assert.fail('Rolling trap damage must not apply it to HP');
  const result = await resolveTrapRoll(f);
  assert.deepEqual(result, { success: false, saveTotal: 12, damageTotal: 9 });
  assert.equal(state.damageRolls.length, 1);
  assert.deepEqual(state.damageRolls[0].options, { type: 'poison' });
  assert.deepEqual(state.damageRolls[0].data, { mod: 3 });
  assert.equal(state.damageRolls[0].formula, '2d6 + 1');
  assert.equal(state.messages.length, 1);
  assert.deepEqual(state.messages[0].rolls, [f.roll, state.damageRolls[0]]);
  assert.match(state.messages[0].content, /Damage: 9 poison/);
  assert.match(state.messages[0].content, /Failure/);
});

test('successful saves without half damage skip damage rolling', async () => {
  const f = fixture(22);
  assert.deepEqual(await resolveTrapRoll(f), { success: true, saveTotal: 22, damageTotal: 0 });
  assert.equal(state.damageRolls.length, 0);
  assert.deepEqual(state.messages[0].rolls, [f.roll]);
  assert.match(state.messages[0].content, /Success/);
  assert.match(state.messages[0].content, /No damage/);
});

test('half damage on success rolls once, rounds down, and labels the actual damage', async () => {
  const f = fixture(22);
  f.trap.halfDamageOnSuccess = true;
  assert.deepEqual(await resolveTrapRoll(f), { success: true, saveTotal: 22, damageTotal: 4 });
  assert.equal(state.damageRolls.length, 1);
  assert.match(state.messages[0].content, /Damage: 4 poison/);
  assert.match(state.messages[0].content, /half of 9, rounded down/);
});

test('ties succeed and hiddenDC remains supported for older trap data', async () => {
  const f = fixture(18);
  delete f.trap.DC;
  assert.deepEqual(await resolveTrapRoll(f), { success: true, saveTotal: 18, damageTotal: 0 });
});

test('canceling the native save creates no damage roll and no chat message', async () => {
  for (const cancellation of [null, []]) {
    const f = fixture();
    f.actor.rollSavingThrow = async () => cancellation;
    assert.equal(await resolveTrapRoll(f), null);
  }
  assert.equal(state.messages.length, 0);
  assert.equal(state.damageRolls.length, 0);
});

test('save configuration and public payload omit DC, target and raw trap metadata', async () => {
  const f = fixture();
  f.trap.DC = 29;
  f.trap.hiddenDC = 29;
  f.trap.secretNote = 'GM-only setup';
  const result = await resolveTrapRoll(f);
  assert.deepEqual(f.calls, [[{ ability: 'dex' }, { configure: true }, { create: false }]]);
  assert.deepEqual(Object.keys(result).sort(), ['damageTotal', 'saveTotal', 'success']);
  const publicJSON = JSON.stringify(state.messages[0]);
  for (const prohibited of ['29', 'hiddenDC', '"DC"', '"target"', 'GM-only setup', 'secretNote']) {
    assert.ok(!publicJSON.includes(prohibited), `Public payload must not contain ${prohibited}`);
  }
  assert.equal(state.messages[0].flags, undefined);
  assert.equal(state.messages[0].whisper, undefined);
});

test('prompt=false fast-forwards the modern save without adding a target', async () => {
  const f = fixture();
  await resolveTrapRoll({ ...f, prompt: false });
  assert.deepEqual(f.calls[0], [{ ability: 'dex' }, { configure: false }, { create: false }]);
});

test('legacy saving throw API remains supported without making an extra chat message', async () => {
  const f = fixture();
  delete f.actor.rollSavingThrow;
  f.actor.rollAbilitySave = async (...args) => { f.calls.push(args); return f.roll; };
  await resolveTrapRoll({ ...f, prompt: false });
  assert.deepEqual(f.calls[0], ['dex', { fastForward: true, chatMessage: false }]);
  assert.equal(state.messages.length, 1);
});

test('empty damage formula skips rolling while a literal zero formula is evaluated', async () => {
  const f = fixture();
  f.trap.damageFormula = '   ';
  assert.equal((await resolveTrapRoll(f)).damageTotal, 0);
  assert.equal(state.damageRolls.length, 0);
  f.trap.damageFormula = '0';
  assert.equal((await resolveTrapRoll(f)).damageTotal, 0);
  assert.equal(state.damageRolls.length, 1);
  assert.match(state.messages[1].content, /Damage: 0 poison/);
});

test('HTML in every trap text field is escaped before posting chat', async () => {
  const f = fixture();
  const unsafe = '<img src=x onerror="bad()"> & \'text\'';
  f.trap.name = unsafe;
  f.trap.flavor = unsafe;
  f.trap.failText = unsafe;
  f.trap.damageType = unsafe;
  await resolveTrapRoll(f);
  const content = state.messages[0].content;
  assert.ok(!content.includes('<img'));
  assert.equal((content.match(/&lt;img/g) ?? []).length, 4);
  assert.match(content, /&quot;bad\(\)&quot;/);
  assert.match(content, /&amp; &#39;text&#39;/);
  f.trap.successText = unsafe;
  f.actor.rollSavingThrow = async () => [{ ...f.roll, total: 22 }];
  await resolveTrapRoll(f);
  assert.ok(!state.messages[1].content.includes('<img'));
});

test('invalid damage formula preserves and posts the completed save with a useful error', async () => {
  const f = fixture();
  f.trap.damageFormula = 'invalid';
  const original = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await resolveTrapRoll(f), { success: false, saveTotal: 12, damageTotal: null });
  } finally { console.error = original; }
  assert.equal(state.messages.length, 1);
  assert.deepEqual(state.messages[0].rolls, [f.roll]);
  assert.match(state.messages[0].content, /Damage could not be rolled/);
  assert.match(state.notifications[0], /damage formula/);
});

test('core Roll is used if the system has no DamageRoll class', async () => {
  const f = fixture();
  globalThis.Roll = CONFIG.Dice.DamageRoll;
  delete CONFIG.Dice.DamageRoll;
  try { assert.equal((await resolveTrapRoll(f)).damageTotal, 9); }
  finally { delete globalThis.Roll; }
});
