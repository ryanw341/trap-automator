import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { composeFlavor } from '../scripts/trap-flavor.mjs';

globalThis.Hooks = { once() {}, on() {}, off() {} };
const { TrapAutomator } = await import('../scripts/trap-automator.js');
const definitions = JSON.parse(await readFile(new URL('../definitions/builtin-defs.json', import.meta.url), 'utf8'));

test('the trigger action and hazard location belong to separate sentences', () => {
  assert.equal(composeFlavor({
    trigger: 'step on a pressure plate', location: 'wall',
    flavor: 'Jagged scrap blades swing out from the {location}!'
  }), 'You step on a pressure plate. Jagged scrap blades swing out from the wall!');
});

test('observation triggers never put the character on the hazard surface', () => {
  for (const trigger of ['are spotted', 'are seen on camera', 'make a loud noise', 'cast a spell']) {
    const result = composeFlavor({ trigger, location: 'ceiling', flavor: 'A panel opens in the {location}.' });
    assert.equal(result, `You ${trigger}. A panel opens in the ceiling.`);
    assert.ok(!result.includes(`${trigger} on the ceiling`));
  }
});

test('Other uses a neutral surface in the hazard description', () => {
  assert.equal(composeFlavor({
    trigger: 'press a button', location: 'other', flavor: 'Needles emerge from the {location}.'
  }), 'You press a button. Needles emerge from the surface.');
});

test('ordinary prepositions and sentence subjects are preserved', () => {
  const flavor = 'Lightning flashes from the sky. You hear thunder in the distance and see sparks on the ground.';
  assert.equal(composeFlavor({ trigger: 'are spotted', location: 'wall', flavor }), `You are spotted. ${flavor}`);
});

test('sensory descriptions keep natural casing and their existing subject', () => {
  assert.equal(composeFlavor({
    trigger: 'brush against something', flavor: 'You hear a loud crack as a branch falls.'
  }), 'You brush against something. You hear a loud crack as a branch falls.');
});

test('legacy trigger boilerplate is removed without losing the hazard location', () => {
  const legacyPrefixes = [
    'As you trigger {trigger}, ',
    'As you {trigger}, ',
    'As {trigger} is tripped, ',
    'When {trigger} is disturbed, ',
    'When {trigger} is activated, ',
    'As you disturb {trigger}, ',
    'As you step on {trigger}, ',
    'You activate {trigger} and ',
    'You disturb {trigger} and ',
    'Upon triggering {trigger}, ',
    'You {trigger}{location} and '
  ];
  for (const prefix of legacyPrefixes) {
    const result = composeFlavor({
      trigger: 'step on a pressure plate', location: 'wall',
      flavor: `${prefix}a crude device swings blades from the {location}!`
    });
    assert.equal(result, 'You step on a pressure plate. A crude device swings blades from the wall!', prefix);
  }
});

test('trigger text with an existing You subject is not doubled', () => {
  assert.equal(composeFlavor({ trigger: 'You press a button.', flavor: 'A hatch opens.' }),
    'You press a button. A hatch opens.');
});

test('legacy templates that treated the trigger as a noun retain grammatical subjects', () => {
  assert.equal(composeFlavor({ trigger: 'step on a pressure plate', location: 'wall',
    flavor: 'Breaking the {trigger} completes a circuit and activates a laser grid in the {location}.'
  }), 'You step on a pressure plate. A circuit activates a laser grid in the wall.');
  assert.equal(composeFlavor({ trigger: 'are seen on camera', location: 'ceiling',
    flavor: 'The {trigger} activates a charge hidden in the {location}.'
  }), 'You are seen on camera. The mechanism activates a charge hidden in the ceiling.');
});

test('trailing trigger punctuation does not produce duplicate sentence punctuation', () => {
  for (const trigger of ['press a button.', 'press a button!', 'press a button?']) {
    const result = composeFlavor({ trigger, flavor: 'A hatch opens.' });
    assert.ok(!/[.!?]{2}/.test(result), result);
    assert.match(result, /^You press a button[.!?] A hatch opens\.$/);
  }
});

test('an empty description still permits a complete trigger sentence', () => {
  assert.equal(composeFlavor({ trigger: 'press a button', flavor: '' }), 'You press a button.');
});

test('a missing trigger does not fabricate an action', () => {
  assert.equal(composeFlavor({ flavor: 'A hidden hatch opens in the {location}.', location: 'floor' }),
    'A hidden hatch opens in the floor.');
  assert.equal(composeFlavor({ flavor: '' }), '');
});

test('cache flavor never announces an unrelated trap trigger', () => {
  assert.equal(composeFlavor({
    type: 'cache', trigger: 'are spotted', location: 'wall',
    flavor: 'A hidden compartment in the {location} holds supplies.'
  }), 'A hidden compartment in the wall holds supplies.');
});

test('custom flavor keeps ordinary introductory clauses', () => {
  const flavor = 'As you approach the altar, its candles flicker. When the bell rings, a hatch opens.';
  assert.equal(composeFlavor({ type: 'cache', flavor }), flavor);
});

test('all bundled descriptions render without leftover placeholders or known broken fragments', () => {
  const before = JSON.stringify(definitions);
  for (const [type, entries] of Object.entries(definitions)) {
    for (const [key, definition] of Object.entries(entries)) {
      assert.ok(!definition.description.flavor.includes('{trigger}'), `${type}/${key}: bundled description still embeds a trigger`);
      for (const location of ['floor', 'wall', 'ceiling', 'other']) {
        const trigger = 'are spotted';
        const result = composeFlavor({ type, trigger, location, flavor: definition.description.flavor });
        const context = `${type}/${key}/${location}: ${result}`;
        assert.ok(result.trim().length > 0, context);
        assert.doesNotMatch(result, /\{(?:trigger|location)\}/i, context);
        assert.doesNotMatch(result, /\b(?:As is|As ,|The gives|The hides|The activates|You You|You Hear|You Feel|Lightning flashes sky|within the is|of the swings|into the holds)\b/, context);
        assert.doesNotMatch(result, /\s+[.!?,]/, context);
        if (type === 'trap') assert.ok(result.startsWith('You are spotted. '), context);
        else assert.ok(!result.startsWith('You are spotted.'), context);
        assert.ok(!result.includes(`You are spotted on the ${location}`), context);
      }
    }
  }
  assert.equal(JSON.stringify(definitions), before, 'Rendering must not mutate stored definitions');
});

test('the real trap creation workflow preserves mechanical fields while composing the new message', () => {
  const app = new TrapAutomator();
  app.definitions = { trap: { sample: {
    name: 'Sample trap', defaultSave: 'dex',
    description: { flavor: 'Blades emerge from the {location}!', fail: 'Failure text.', success: 'Success text.' }
  } } };
  app.currentData = {
    type: 'trap', key: 'sample', location: 'wall', trigger: 'step on a pressure plate',
    saveType: 'con', dc: 17, damage: '3d6 + 2', damageType: 'slashing', half: true, effect: 'GM effect note.'
  };
  assert.deepEqual(app.buildTrapData(), {
    name: 'Sample trap', type: 'trap',
    flavor: 'You step on a pressure plate. Blades emerge from the wall!',
    saveType: 'con', hiddenDC: 17, DC: 17, damageFormula: '3d6 + 2',
    halfDamageOnSuccess: true, damageType: 'slashing',
    failText: 'Failure text. GM effect note.', successText: 'Success text. You take half damage.'
  });
});

test('the real cache workflow preserves GM contents and has no trigger sentence', () => {
  const app = new TrapAutomator();
  app.definitions = { cache: { sample: {
    name: 'Sample cache', description: {
      flavor: 'A compartment in the {location} holds a satchel.', found: 'Original contents.'
    }
  } } };
  app.currentData = {
    type: 'cache', key: 'sample', location: 'ceiling', trigger: 'are spotted', description: 'Custom contents.'
  };
  assert.deepEqual(app.buildTrapData(), {
    name: 'Sample cache', type: 'cache',
    flavor: 'A compartment in the ceiling holds a satchel.', saveType: null,
    DC: null, damageFormula: null, halfDamageOnSuccess: false, foundText: 'Custom contents.'
  });
});
