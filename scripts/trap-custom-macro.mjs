import { completeTrapActivation } from './trap-lifecycle.mjs';

const MODULE_ID = 'trap-automator';
const PATCH = Symbol.for(`${MODULE_ID}.custom-macro-completion`);

function matchingActivation(macro, context) {
  const tile = context?.tile;
  const flags = tile?.flags?.[MODULE_ID];
  const meta = flags?.customActivation;
  if (flags?.trapData?.type !== 'trap' || macro?.type !== 'script'
    || macro.flags?.[MODULE_ID]?.resolver === true || !meta?.id) return null;
  if (meta.tileUuid !== tile.uuid || meta.id !== flags.lastActivationId
    || tile.flags?.['monks-active-tiles']?.active !== false
    || meta.executionId !== context.actionId || meta.userId !== game.user.id
    || meta.macroUuid !== macro.uuid || !game.users.get(meta.gmId)?.isGM) return null;
  // Capture this activation before the macro can alter its tile or trigger another action.
  return { id: meta.id, tileUuid: meta.tileUuid, gmId: meta.gmId, userId: meta.userId };
}

/** Observe only the original script macro selected for an exhausted trap activation. */
export function installTrapCustomMacroCompletion() {
  const api = game.MonksActiveTiles;
  if (typeof api?._execute !== 'function') return false;
  if (api._execute[PATCH]) return true;
  const original = api._execute;
  const wrapper = async function (context, ...rest) {
    const activation = matchingActivation(this, context);
    try {
      return await original.call(this, context, ...rest);
    } finally {
      if (activation) {
        try { completeTrapActivation(activation); }
        catch (error) { console.warn('Trap Automator: custom macro completion could not be sent', error); }
      }
    }
  };
  Object.defineProperty(wrapper, PATCH, { value: true });
  api._execute = wrapper;
  return true;
}

function warnUntracked() {
  ui.notifications.warn('Trap Automator: this custom macro cannot report when it finishes. The exhausted trap will use the delayed cleanup timeout.');
}

/** Resolve exactly the first macro MATT's runmacro action will execute. */
async function actionMacro(context) {
  const action = context.action;
  let entities;
  if (action.data?.entity) entities = await game.MonksActiveTiles.getEntities(context, 'macros');
  else {
    let macro;
    try { macro = await fromUuid(action.data?.macroid); }
    catch { macro = game.macros.get(action.data?.macroid); }
    entities = [macro];
  }
  return Array.from(entities ?? []).find(macro => macro instanceof Macro);
}

/** Keep the custom macro's source, arguments, receiver, routing and saved action unchanged. */
export async function prepareCustomMacroCompletion(context, activation) {
  const tile = context?.tile;
  const flags = tile?.flags?.[MODULE_ID];
  // Unlimited/non-final activations do not need a completion message or a document write.
  if (!activation || !game.user.isGM || flags?.trapData?.type !== 'trap'
    || flags.lastActivationId !== activation.id || tile.uuid !== activation.tileUuid
    || tile.flags?.['monks-active-tiles']?.active !== false) return false;
  try {
    if (!context._id || !installTrapCustomMacroCompletion()) { warnUntracked(); return false; }
    const macro = await actionMacro(context);
    // Chat macros bypass MATT._execute. Managed resolver macros already have their own completion path.
    if (!macro?.uuid || macro.type !== 'script' || macro.flags?.[MODULE_ID]?.resolver === true) {
      warnUntracked();
      return false;
    }
    await tile.update({ [`flags.${MODULE_ID}.customActivation`]: {
      id: activation.id, tileUuid: activation.tileUuid, gmId: activation.gmId, userId: activation.userId,
      executionId: context._id, macroUuid: macro.uuid
    } });
    return true;
  } catch (error) {
    console.warn('Trap Automator: could not track custom macro completion', error);
    warnUntracked();
    return false;
  }
}
