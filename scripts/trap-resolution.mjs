import { resolveTrapRoll } from './trap-rolls.mjs';
import { runTrapActivation, completeTrapActivation } from './trap-lifecycle.mjs';
import { playTrapAnimation } from './trap-animation.mjs';
import { prepareCustomMacroCompletion } from './trap-custom-macro.mjs';

const MODULE_ID = 'trap-automator';
const PATCH = Symbol.for(`${MODULE_ID}.automatic-rolls`);
export const RESOLVER_COMMAND = `return await game.trapAutomator.resolveTrapMacro({
  args: typeof args === "undefined" ? [] : args,
  actor: typeof actor === "undefined" ? null : actor,
  token: typeof token === "undefined" ? null : token,
  tokens: typeof tokens === "undefined" ? [] : tokens
});`;

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

/** Accept both MATT's parsed argument array and the quoted JSON stored on old tiles. */
export function parseTrapArguments(args) {
  const raw = Array.isArray(args) ? args.join(' ') : args;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const candidates = [raw.trim()];
  const seen = new Set();
  while (candidates.length && seen.size < 8) {
    const candidate = candidates.shift();
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      const data = JSON.parse(candidate);
      if (data && !Array.isArray(data) && typeof data === 'object') return data;
      if (typeof data === 'string') candidates.unshift(data);
    } catch { /* Try the legacy quote-only encoding below. */ }
    // Preserve the original candidate: parsing its outer quotes can succeed but
    // turn legacy \n/backslashes into invalid inner JSON. Do not lose that path.
    const unquoted = candidate.startsWith('"') && candidate.endsWith('"') ? candidate.slice(1, -1) : candidate;
    const legacy = unquoted.replace(/\\"/g, '"');
    if (legacy !== candidate) candidates.push(legacy);
  }
  return null;
}

function automaticResolution() {
  return game.settings.get(MODULE_ID, 'automaticResolution') !== false;
}

/** Recognize the generated resolution action, leaving other macros on the tile alone. */
export function resolutionData(context) {
  const tile = context.tile;
  const saved = tile?.flags?.[MODULE_ID]?.trapData;
  const action = context.action;
  if (saved?.type !== 'trap' || action?.action !== 'runmacro') return null;
  const data = parseTrapArguments(action.data?.args);
  if (data?.type === 'trap') return data;
  if (action.data?.trapAutomator === true) return saved;
  return null;
}

/** This message must be authored by a GM, so a player never gains author visibility. */
export async function announceTrapDC(trap, tokens = []) {
  if (!game.user.isGM) return false;
  const recipients = ChatMessage.getWhisperRecipients('GM').map(user => user.id);
  if (!recipients.length) return false;
  const dc = Number(trap.DC ?? trap.hiddenDC ?? 10);
  if (!Number.isFinite(dc)) throw new Error('The trap saving throw DC is invalid.');
  const names = tokens.map(token => token.name ?? token.actor?.name).filter(Boolean).join(', ');
  await ChatMessage.create({
    speaker: { alias: 'Trap Automator' },
    content: `<p><strong>${escapeHTML(trap.name || 'Trap')}</strong>: DC ${dc} ${escapeHTML(String(trap.saveType || 'dex').toUpperCase())} save.</p>`
      + (names ? `<p>${escapeHTML(names)}</p>` : ''),
    whisper: recipients,
    blind: false
  }, { rollMode: 'gmroll' });
  return true;
}

let macroPromise;
async function resolverMacro() {
  const existing = game.macros.find(macro => macro.flags?.[MODULE_ID]?.resolver === true
    && macro.type === 'script' && macro.command === RESOLVER_COMMAND);
  if (existing) return existing;
  // Several traps can trigger at once. Create only one shared transport macro.
  if (!macroPromise) {
    macroPromise = Macro.create({
      name: 'Trap Automator - Automatic Rolls',
      type: 'script',
      img: 'icons/svg/dice-target.svg',
      command: RESOLVER_COMMAND,
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER },
      flags: { [MODULE_ID]: { resolver: true } }
    }).finally(() => { macroPromise = null; });
  }
  return macroPromise;
}

/** Executed on the triggering player's client using MATT's existing macro routing. */
export async function resolveTrapMacro({ args, actor, token, tokens = [] } = {}) {
  const trap = parseTrapArguments(args);
  if (trap?.type !== 'trap') throw new Error('Trap Automator did not receive valid trap data.');
  const targets = tokens.length ? tokens : token ? [token] : actor ? [{ actor }] : [];
  const results = [];
  const seen = new Set();
  try {
    for (let target of targets) {
      if (typeof target === 'string') target = await fromUuid(target);
      const document = target?.document ?? target;
      const targetActor = document?.actor ?? actor;
      const key = document?.uuid ?? targetActor?.uuid ?? targetActor?.id;
      if (!targetActor || seen.has(key)) continue;
      seen.add(key);
      if (!game.user.isGM && !targetActor.isOwner) continue;
      const result = await resolveTrapRoll({ trap, actor: targetActor, token: document, prompt: true });
      if (result) results.push({ tokenUuid: document?.uuid, ...result });
    }
    if (!targets.length) ui.notifications.warn('Trap Automator: no triggering token was available.');
    return { trapResults: results };
  } finally {
    completeTrapActivation(trap._activation);
  }
}

/** Install after MATT initializes its action registry. No existing tile or macro is rewritten. */
export function installTrapResolution() {
  const api = game.MonksActiveTiles;
  const action = api?.triggerActions?.runmacro;
  if (typeof action?.fn !== 'function') return false;
  if (action.fn[PATCH]) return true;
  const original = action.fn;
  const wrapper = async function (context = {}, ...rest) {
    const trap = resolutionData(context);
    if (!trap) return original.call(this, context, ...rest);
    try {
      return await runTrapActivation(context, async activation => {
        const animation = context.tile.flags?.[MODULE_ID]?.options?.animation;
        if (animation?.src) {
          try { await playTrapAnimation(context.tile, animation); }
          catch (error) {
            console.error('Trap Automator: trap animation failed', error);
            ui.notifications.warn('Trap Automator: animation could not play; continuing to the save.');
          }
        }
        if (!automaticResolution()) {
          await prepareCustomMacroCompletion(context, activation);
          return original.call(this, context, ...rest);
        }
        const resolvedTrap = activation ? { ...trap, _activation: activation } : trap;
        const tokens = [];
        for (const token of context.tokens ?? []) tokens.push(typeof token === 'string' ? await fromUuid(token) : token);
        await announceTrapDC(trap, tokens.filter(Boolean));
        const local = () => resolveTrapMacro({ args: [JSON.stringify(resolvedTrap)], tokens });
        const recipient = game.users.get(context.userId);
        if (!game.user.isGM || context.userId === game.user.id || recipient?.active === false
          || !recipient || context.action.data?.runasgm === 'gm') return await local();

        // Use MATT's established GM/player routing so the save prompt still opens
        // for the triggering player. Only this temporary action uses our macro.
        // The saved action, selected custom macro, and argument data stay intact.
        const macro = await resolverMacro();
        if (!macro || typeof api._executeMacro !== 'function') throw new Error('Could not prepare the automatic trap roll macro.');
        const routed = {
          ...context,
          tokens,
          action: {
            ...context.action,
            data: { ...context.action.data, runasgm: 'player', args: JSON.stringify(JSON.stringify(resolvedTrap)) }
          }
        };
        return await api._executeMacro(macro, routed);
      });
    } catch (error) {
      console.error('Trap Automator: automatic trap resolution failed', error);
      ui.notifications.error(`Trap Automator: ${error.message ?? error}`);
      // Never rerun the old macro here: it could duplicate a completed save.
      return { continue: false };
    }
  };
  Object.defineProperty(wrapper, PATCH, { value: true });
  action.fn = wrapper;
  return true;
}
