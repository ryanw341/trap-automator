import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  RESOLVER_COMMAND, parseTrapArguments, resolutionData, announceTrapDC,
  resolveTrapMacro, installTrapResolution
} from '../scripts/trap-resolution.mjs';

const MODULE_ID = 'trap-automator';
const trap = overrides => ({
  type: 'trap', name: 'Pressure plate', flavor: 'The floor gives way.',
  saveType: 'dex', DC: 17, hiddenDC: 17, damageFormula: '2d6', damageType: 'fire',
  failText: 'Caught in the blast.', successText: 'You escape.', ...overrides
});

let fixture;
beforeEach(() => {
  const messages = [];
  const macros = [];
  const delegated = [];
  const routed = [];
  const notices = [];
  const saves = [];
  const gm = { id: 'gm', isGM: true, active: true };
  const otherGM = { id: 'other-gm', isGM: true, active: false };
  const player = { id: 'player', isGM: false, active: true };
  const actor = {
    id: 'actor', uuid: 'Actor.actor', isOwner: true,
    async rollSavingThrow(...args) { saves.push(args); return [{ total: 10, formula: '1d20+2', options: {} }]; },
    getRollData: () => ({ ability: 2 })
  };
  const token = { id: 'token', uuid: 'Scene.scene.Token.token', name: 'Jane', actor };
  const users = new Map([gm,otherGM,player].map(user => [user.id,user]));
  let creationCount = 0;
  const api = {
    triggerActions: { runmacro: { fn: async function (...args) {
      delegated.push({ receiver: this, args }); return 'custom-result';
    } } },
    async _executeMacro(macro, context) { routed.push({ macro, context }); return { pause: true }; }
  };
  globalThis.game = {
    user: gm, users, macros,
    settings: { get: () => true },
    MonksActiveTiles: api,
    trapAutomator: { resolveTrapMacro }
  };
  globalThis.ChatMessage = {
    getWhisperRecipients(group) { assert.equal(group,'GM'); return [gm,otherGM]; },
    getSpeaker: ({ actor, token }) => ({ actor: actor?.id, token: token?.id }),
    async create(data, options) { messages.push({ author: game.user.id, data, options }); return data; }
  };
  globalThis.Macro = { async create(data) {
    creationCount++;
    const macro = { ...data, id: 'managed', uuid: 'Macro.managed' };
    macros.push(macro);
    return macro;
  } };
  globalThis.CONST = { DOCUMENT_OWNERSHIP_LEVELS: { OBSERVER: 2 } };
  globalThis.ui = { notifications: {
    warn: message => notices.push(['warn',message]),
    error: message => notices.push(['error',message])
  } };
  globalThis.CONFIG = { Dice: { DamageRoll: class {
    constructor(formula, data, options) { this.formula = formula; this.options = options; }
    async evaluate() { this.total = 8; return this; }
  } } };
  globalThis.fromUuid = async uuid => uuid === token.uuid ? token : null;
  fixture = { messages, macros, delegated, routed, notices, saves, gm, otherGM, player, actor, token, api,
    get creationCount() { return creationCount; } };
});

function context(data = trap()) {
  const action = { id: 'original-action', action: 'runmacro', data: {
    macroid: 'Macro.selected-custom', runasgm: 'player', args: JSON.stringify(JSON.stringify(data))
  } };
  const tile = { uuid: 'Scene.scene.Tile.trap', flags: {
    [MODULE_ID]: { trapData: data }, 'monks-active-tiles': { active: true, actions: [action] }
  } };
  return { tile, action, tokens: [fixture.token], userId: 'player', _id: 'execution' };
}

test('argument parsing accepts parsed arrays, raw JSON, and quoted JSON with literal quotes and backslashes', () => {
  const data = trap({ name: 'Vault "A" \\ vents', flavor: 'Line one\nLine two' });
  const json = JSON.stringify(data);
  for (const args of [[json],json,JSON.stringify(json)]) assert.deepEqual(parseTrapArguments(args),data);
  for (const args of [undefined,'',[],null,'false','[]','{bad']) assert.equal(parseTrapArguments(args),null);
});

test('legacy quote-only escaping preserves embedded newlines and literal backslashes', () => {
  for (const data of [
    trap({ flavor: 'Line one\nLine two' }),
    trap({ name: 'Backslash \\ path' }),
    trap({ name: 'Quoted "name"' })
  ]) {
    // Exact encoding used by TrapAutomator.onTileCreated before this update.
    const legacy = `"${JSON.stringify(data).replace(/"/g, '\\"')}"`;
    assert.deepEqual(parseTrapArguments(legacy),data);
  }
});

test('legacy generated arguments and the new managed marker identify the resolution action', () => {
  const old = context();
  assert.deepEqual(resolutionData(old),trap());
  const marked = context();
  marked.action.data.args = '';
  marked.action.data.trapAutomator = true;
  assert.equal(resolutionData(marked),marked.tile.flags[MODULE_ID].trapData);
});

test('caches, unmarked tiles, other actions, and extra custom macros are not resolved automatically', () => {
  const cache = context(); cache.tile.flags[MODULE_ID].trapData.type = 'cache';
  const unrelated = context(); delete unrelated.tile.flags[MODULE_ID];
  const otherAction = context(); otherAction.action.action = 'chatmessage';
  const custom = context(); custom.action.data.args = 'custom arguments';
  for (const value of [cache,unrelated,otherAction,custom]) assert.equal(resolutionData(value),null);
});

test('DC messages are GM-authored whispers to GMs only, with escaped names', async () => {
  assert.equal(await announceTrapDC(trap({ name: '<script>trap</script>' }), [{ name: '<img src=x>' }]),true);
  const message = fixture.messages[0];
  assert.equal(message.author,'gm');
  assert.deepEqual(message.data.whisper,['gm','other-gm']);
  assert.equal(message.options.rollMode,'gmroll');
  assert.match(message.data.content,/DC 17 DEX/);
  assert.doesNotMatch(message.data.content,/<script>|<img/);
  assert.match(message.data.content,/&lt;script&gt;/);
});

test('a player can never author the DC whisper, and an empty GM recipient list never becomes public', async () => {
  game.user = fixture.player;
  assert.equal(await announceTrapDC(trap()),false);
  assert.equal(fixture.messages.length,0);
  game.user = fixture.gm;
  ChatMessage.getWhisperRecipients = () => [];
  assert.equal(await announceTrapDC(trap()),false);
  assert.equal(fixture.messages.length,0);
});

test('remote execution preserves the saved tile/action/custom macro and routes through a managed macro', async () => {
  const execution = context();
  const originalAction = structuredClone(execution.action);
  const originalFlags = structuredClone(execution.tile.flags);
  installTrapResolution();
  assert.deepEqual(await fixture.api.triggerActions.runmacro.fn.call(execution.tile,execution),{ pause: true });
  assert.equal(fixture.delegated.length,0);
  assert.equal(fixture.routed.length,1);
  assert.equal(fixture.creationCount,1);
  assert.equal(fixture.routed[0].macro.command,RESOLVER_COMMAND);
  assert.equal(fixture.routed[0].macro.flags[MODULE_ID].resolver,true);
  assert.equal(fixture.routed[0].macro.ownership.default,2);
  assert.equal(fixture.routed[0].context.action.data.runasgm,'player');
  assert.notEqual(fixture.routed[0].context.action,execution.action);
  assert.deepEqual(parseTrapArguments(fixture.routed[0].context.action.data.args),trap());
  assert.deepEqual(execution.action,originalAction);
  assert.deepEqual(execution.tile.flags,originalFlags);
  assert.equal(fixture.saves.length,0,'the save dialog must open on the recipient client, not the GM');
});

test('the managed command keeps the player native save prompt and posts automatic damage without DC', async () => {
  const data = trap({ name: 'Vault "A" \\ vents' });
  const execution = context(data);
  installTrapResolution();
  await fixture.api.triggerActions.runmacro.fn(execution);
  const routed = fixture.routed[0];
  game.user = fixture.player;
  // MATT's non-core executor injects actor/token/args but does not inject tokens.
  const run = new Function(`return async function({actor,token,args}={}) { ${routed.macro.command} };`)();
  const result = await run({ actor: fixture.actor, token: fixture.token,
    args: [JSON.stringify(parseTrapArguments(routed.context.action.data.args))] });
  assert.deepEqual(fixture.saves[0],[{ ability: 'dex' },{ configure: true },{ create: false }]);
  assert.equal(result.trapResults[0].damageTotal,8);
  assert.equal(fixture.messages.length,2);
  assert.equal(fixture.messages[0].author,'gm');
  const publicMessage = fixture.messages[1];
  assert.equal(publicMessage.author,'player');
  assert.equal(publicMessage.data.rolls.length,2);
  assert.match(publicMessage.data.content,/Damage: 8 fire/);
  assert.doesNotMatch(JSON.stringify(publicMessage),/hiddenDC|"DC"|DC 17|"target"/);
  assert.doesNotMatch(JSON.stringify(result),/hiddenDC|"DC"/);
});

test('turning automatic resolution off delegates generated actions with original receiver and arguments', async () => {
  game.settings.get = () => false;
  installTrapResolution();
  const execution = context();
  const receiver = { identity: 'tile receiver' };
  assert.equal(await fixture.api.triggerActions.runmacro.fn.call(receiver,execution,'extra'),'custom-result');
  assert.equal(fixture.delegated[0].receiver,receiver);
  assert.deepEqual(fixture.delegated[0].args,[execution,'extra']);
  assert.equal(fixture.messages.length,0);
  assert.equal(fixture.creationCount,0);
});

test('additional custom macros delegate unchanged even when automatic resolution is enabled', async () => {
  installTrapResolution();
  const execution = context();
  execution.action.data.args = 'lighting-only';
  assert.equal(await fixture.api.triggerActions.runmacro.fn(execution),'custom-result');
  assert.equal(fixture.delegated.length,1);
  assert.equal(fixture.messages.length,0);
});

test('installation is idempotent and absent MATT action registries are tolerated', () => {
  assert.equal(installTrapResolution(),true);
  const wrapped = fixture.api.triggerActions.runmacro.fn;
  assert.equal(installTrapResolution(),true);
  assert.equal(fixture.api.triggerActions.runmacro.fn,wrapped);
  game.MonksActiveTiles = {};
  assert.equal(installTrapResolution(),false);
});

test('two concurrent remote trap executions create one shared transport macro', async () => {
  let release;
  const created = [];
  Macro.create = data => {
    created.push(data);
    return new Promise(resolve => { release = () => {
      const macro = { ...data, id: 'shared', uuid: 'Macro.shared' };
      fixture.macros.push(macro);
      resolve(macro);
    }; });
  };
  installTrapResolution();
  const first = fixture.api.triggerActions.runmacro.fn(context());
  const second = fixture.api.triggerActions.runmacro.fn(context());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(created.length,1);
  release();
  await Promise.all([first,second]);
  assert.equal(fixture.routed.length,2);
  assert.equal(fixture.routed[0].macro,fixture.routed[1].macro);
});

test('a matching managed macro is reused while a user-edited macro is preserved', async () => {
  const edited = { type: 'script', command: 'user custom code', flags: { [MODULE_ID]: { resolver: true } } };
  const managed = { id: 'existing', uuid: 'Macro.existing', type: 'script', command: RESOLVER_COMMAND,
    flags: { [MODULE_ID]: { resolver: true } } };
  fixture.macros.push(edited,managed);
  installTrapResolution();
  await fixture.api.triggerActions.runmacro.fn(context());
  assert.equal(fixture.creationCount,0);
  assert.equal(fixture.routed[0].macro,managed);
  assert.equal(edited.command,'user custom code');
});

test('routing errors stop the action without rerunning the legacy macro or duplicating saves', async () => {
  fixture.api._executeMacro = async () => { throw new Error('Simulated transport failure'); };
  installTrapResolution();
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await fixture.api.triggerActions.runmacro.fn(context()),{ continue: false });
  } finally { console.error = originalError; }
  assert.equal(fixture.delegated.length,0);
  assert.equal(fixture.saves.length,0);
  assert.match(fixture.notices[0][1],/Simulated transport failure/);
});

test('local GM resolution needs no transport macro, while player ownership gates token resolution', async () => {
  const execution = context(); execution.userId = 'gm';
  installTrapResolution();
  const result = await fixture.api.triggerActions.runmacro.fn(execution);
  assert.equal(result.trapResults[0].saveTotal,10);
  assert.equal(fixture.creationCount,0);
  assert.equal(fixture.routed.length,0);
  game.user = fixture.player;
  fixture.actor.isOwner = false;
  const skipped = await resolveTrapMacro({ args: [JSON.stringify(trap())], token: fixture.token });
  assert.deepEqual(skipped,{ trapResults: [] });
  assert.equal(fixture.saves.length,1);
});

test('duplicate token references resolve once and UUID tokens resolve through fromUuid', async () => {
  const result = await resolveTrapMacro({ args: [JSON.stringify(trap())], tokens: [fixture.token.uuid,fixture.token] });
  assert.equal(result.trapResults.length,1);
  assert.equal(fixture.saves.length,1);
});
