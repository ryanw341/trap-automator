import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.Hooks = { once() {}, on() {}, off() {} };
const { TrapAutomator } = await import('../scripts/trap-automator.js');

let fields, dialogs, notices;

beforeEach(() => {
  fields = {
    'ta-animation-src': 'effects/explosion.webm',
    'ta-animation-duration': '3',
    'ta-max-triggers': '0',
    'ta-reset-count': false,
    'ta-link-hints': false
  };
  dialogs = [];
  notices = [];
  globalThis.Hooks = { once() {}, on() {}, off() {} };
  globalThis.game = { user: { isGM: true } };
  globalThis.ui = { notifications: Object.fromEntries(['info', 'warn', 'error'].map(level =>
    [level, message => notices.push({ level, message })])) };
  globalThis.$ = root => root;
  class Dialog {
    constructor(options) {
      this.options = options;
      this.closed = 0;
      this.element = { find(selector) {
        const name = selector.match(/name="([^"]+)"/)[1];
        return { val: () => fields[name], 0: { checked: fields[name] } };
      } };
      dialogs.push(this);
    }
    addEventListener() {}
    render() { return this; }
    async close() { this.closed++; }
  }
  globalThis.foundry = { applications: { api: { DialogV2: Dialog } } };
});

function fixture({ count = 2 } = {}) {
  const writes = [];
  const scene = {
    id: 'scene', tokens: new Map(),
    async updateEmbeddedDocuments(type, changes) {
      writes.push({ type, changes });
    }
  };
  const tile = {
    id: 'trap', uuid: 'Scene.scene.Tile.trap', parent: scene,
    flags: { 'trap-automator': { trapData: { type: 'trap' }, triggerCount: count } },
    async update(changes) { writes.push({ type: 'Tile', changes }); }
  };
  globalThis.canvas = { scene, tokens: { controlled: [] } };
  const automator = new TrapAutomator();
  function open() {
    automator.openTileOptionsDialog(tile);
    return dialogs.at(-1);
  }
  function hint(id, name = 'Hint +2', parentTileUuid) {
    const document = {
      id, name: 'A descriptive hint', actor: { name }, parent: scene,
      flags: parentTileUuid === undefined ? {} : { 'trap-automator': { parentTileUuid } }
    };
    scene.tokens.set(id, document);
    return { document };
  }
  return { automator, tile, scene, writes, open, hint };
}

async function save(dialog) {
  return dialog.options.buttons.find(button => button.action === 'save').callback(null, null, dialog);
}

test('saving options preserves the trigger count and active state unless explicitly reset', async () => {
  const { open, writes } = fixture();
  const dialog = open();
  await save(dialog);
  assert.deepEqual(writes, [{ type: 'Tile', changes: {
    'flags.trap-automator.options': { animation: { src: 'effects/explosion.webm', duration: 3 }, maxTriggers: 0 }
  } }]);
  assert.equal(dialog.closed, 1);
});

test('limit validation reads the latest usage count and leaves the form open', async () => {
  const { open, tile, writes } = fixture({ count: 1 });
  fields['ta-max-triggers'] = '2';
  const dialog = open();
  tile.flags['trap-automator'].triggerCount = 2;
  assert.equal(await save(dialog), false);
  assert.equal(writes.length, 0);
  assert.equal(dialog.closed, 0);
  assert.equal(dialog.options.form.closeOnSubmit, false);
  assert.match(notices.at(-1).message, /higher limit/);
});

test('explicit reset permits a new one-use limit and reactivates the trap', async () => {
  const { open, writes } = fixture();
  fields['ta-max-triggers'] = '1';
  fields['ta-reset-count'] = true;
  const dialog = open();
  await save(dialog);
  assert.deepEqual(writes[0].changes, {
    'flags.trap-automator.options': { animation: { src: 'effects/explosion.webm', duration: 3 }, maxTriggers: 1 },
    'flags.trap-automator.triggerCount': 0,
    'flags.monks-active-tiles.active': true
  });
  assert.equal(dialog.closed, 1);
});

test('invalid animation settings neither save nor close the options dialog', async () => {
  const { open, writes } = fixture();
  fields['ta-animation-src'] = 'javascript:alert(1).webm';
  const dialog = open();
  assert.equal(await save(dialog), false);
  assert.equal(writes.length, 0);
  assert.equal(dialog.closed, 0);
  assert.equal(notices.at(-1).level, 'error');
});

test('document save failures leave a usable dialog and report the error', async () => {
  const { open, tile } = fixture();
  tile.update = async () => { throw new Error('Update failed'); };
  const dialog = open();
  assert.equal(await save(dialog), false);
  assert.equal(dialog.closed, 0);
  assert.match(notices.at(-1).message, /Update failed/);
});

test('selected tokens are untouched unless the hint-link checkbox is checked', async () => {
  const { open, writes, hint } = fixture();
  canvas.tokens.controlled = [hint('unrelated', 'Goblin')];
  await save(open());
  assert.deepEqual(writes.map(write => write.type), ['Tile']);
});

test('explicit hint adoption batches exact links before saving options', async () => {
  const { open, writes, hint, tile } = fixture();
  canvas.tokens.controlled = [hint('old-hint'), hint('already-linked', 'Hint +10', tile.uuid)];
  fields['ta-link-hints'] = true;
  const dialog = open();
  await save(dialog);
  assert.deepEqual(writes.map(write => write.type), ['Token', 'Tile']);
  assert.deepEqual(writes[0].changes, [
    { _id: 'old-hint', 'flags.trap-automator.parentTileUuid': tile.uuid },
    { _id: 'already-linked', 'flags.trap-automator.parentTileUuid': tile.uuid }
  ]);
  assert.equal(dialog.closed, 1);
});

test('mixed hint selection cannot steal another trap\'s hints or partially link tokens', async () => {
  const { open, writes, hint } = fixture();
  canvas.tokens.controlled = [hint('valid'), hint('owned', 'Hint +4', 'Scene.scene.Tile.other')];
  fields['ta-link-hints'] = true;
  const dialog = open();
  assert.equal(await save(dialog), false);
  assert.equal(writes.length, 0);
  assert.equal(dialog.closed, 0);
  assert.match(notices.at(-1).message, /another trap/);
});

test('hint adoption validates actor identity rather than a token display name', async () => {
  const { open, writes, hint } = fixture();
  const unrelated = hint('goblin', 'Goblin');
  unrelated.document.name = 'Hint +2';
  canvas.tokens.controlled = [hint('valid'), unrelated];
  fields['ta-link-hints'] = true;
  assert.equal(await save(open()), false);
  assert.equal(writes.length, 0);
  assert.match(notices.at(-1).message, /Select only Hint/);
});

test('hint adoption requires a nonempty selection from the tile\'s scene', async () => {
  const { open, writes, hint } = fixture();
  fields['ta-link-hints'] = true;
  const dialog = open();
  assert.equal(await save(dialog), false);
  assert.match(notices.at(-1).message, /Select this trap's hint tokens/);
  canvas.tokens.controlled = [hint('valid')];
  canvas.scene = { id: 'other-scene' };
  assert.equal(await save(dialog), false);
  assert.match(notices.at(-1).message, /View this trap's scene/);
  assert.equal(writes.length, 0);
});

test('hint adoption also rejects selected documents from another scene', async () => {
  const { open, writes, hint } = fixture();
  const otherSceneHint = hint('other');
  otherSceneHint.document.parent = { id: 'other-scene' };
  canvas.tokens.controlled = [otherSceneHint];
  fields['ta-link-hints'] = true;
  assert.equal(await save(open()), false);
  assert.equal(writes.length, 0);
});

test('a failed hint batch does not save options or close the dialog', async () => {
  const { open, writes, hint, scene } = fixture();
  canvas.tokens.controlled = [hint('valid')];
  fields['ta-link-hints'] = true;
  scene.updateEmbeddedDocuments = async () => { throw new Error('Hint update failed'); };
  const dialog = open();
  assert.equal(await save(dialog), false);
  assert.equal(writes.length, 0);
  assert.equal(dialog.closed, 0);
  assert.match(notices.at(-1).message, /Hint update failed/);
});

test('non-GMs cannot open the editor and animation attributes are escaped', () => {
  const { open } = fixture();
  game.user.isGM = false;
  open();
  assert.equal(dialogs.length, 0);
  assert.match(TrapAutomator.trapOptionFields({ animation: { src: 'x"<&.webm' } }), /x&quot;&lt;&amp;.webm/);
});
