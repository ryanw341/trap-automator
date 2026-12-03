import { normalizeAnimation } from './trap-animation.mjs';

const MODULE_ID = 'trap-automator';
const CHANNEL = `module.${MODULE_ID}`;
const queues = new Map();
const pending = new Map();
const recent = new Map();
let socket;

export function normalizeTrapOptions(value = {}) {
  const src = String(value?.animation?.src ?? '').trim();
  const duration = Number(value?.animation?.duration === '' ? 3 : value?.animation?.duration ?? 3);
  const maxTriggers = Number(value?.maxTriggers ?? 0);
  if (!Number.isFinite(duration) || duration < 0.1 || duration > 30) throw new Error('Animation duration must be between 0.1 and 30 seconds.');
  if (!Number.isSafeInteger(maxTriggers) || maxTriggers < 0) throw new Error('Trigger limit must be a whole number of 0 or more.');
  normalizeAnimation({ src, duration });
  return { animation: { src, duration }, maxTriggers };
}

function tileIdentity(tile) {
  return tile?.uuid ?? (tile?.parent?.id && tile?.id ? `Scene.${tile.parent.id}.Tile.${tile.id}` : null);
}

async function removeExhausted(record) {
  if (record.cleaning || !record.exhausted) return;
  record.cleaning = true;
  clearTimeout(record.timer);
  pending.delete(record.meta.id);
  try {
    const tile = record.tile;
    const scene = tile.parent;
    if (tile.flags?.[MODULE_ID]?.lastActivationId !== record.meta.id
      || tile.flags?.['monks-active-tiles']?.active !== false) return;
    const hints = Array.from(scene?.tokens?.values?.() ?? scene?.tokens ?? []).filter(token =>
      token.flags?.[MODULE_ID]?.parentTileUuid === record.meta.tileUuid);
    if (hints.length) await scene.deleteEmbeddedDocuments('Token', hints.map(token => token.id));
    // A document may have been removed manually while the save was open.
    if (!scene?.tiles?.get || scene.tiles.get(tile.id)) await tile.delete();
  } catch (error) {
    console.error('Trap Automator: exhausted trap cleanup failed', error);
    globalThis.ui?.notifications?.error?.('Trap Automator: could not remove an exhausted trap or its hints. The trap remains disabled; remove it manually.');
  }
}

/** Called by the managed player macro after its save dialog resolves or closes. */
export function completeTrapActivation(meta) {
  if (!meta?.id || !meta?.gmId || game.user.id === meta.gmId) return;
  game.socket?.emit(CHANNEL, { action: 'trapComplete', activation: meta, userId: game.user.id });
}

export function installTrapLifecycle() {
  if (!game.socket?.on || socket === game.socket) return;
  socket = game.socket;
  socket.on(CHANNEL, message => {
    if (!game.user.isGM || message?.action !== 'trapComplete') return;
    const meta = message.activation;
    const record = pending.get(meta?.id);
    if (!record || meta.tileUuid !== record.meta.tileUuid || meta.gmId !== game.user.id
      || message.userId !== record.meta.userId) return;
    record.completed = true;
    if (record.returned) void removeExhausted(record);
  });
}

/** Admit one activation at a time; consumption is not refunded for cancelled saves. */
export async function runTrapActivation(context, callback) {
  const originalTile = context.tile;
  if (!originalTile?.flags?.[MODULE_ID]?.options) return callback();
  if (!game.user.isGM) {
    globalThis.ui?.notifications?.warn?.('Trap Automator: a connected GM is required for trap animations and trigger limits.');
    return { continue: false };
  }
  const key = tileIdentity(originalTile);
  if (!key) throw new Error('Trap Automator could not identify the trap tile.');
  const previous = queues.get(key) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    const scene = originalTile.parent;
    const tile = scene?.tiles?.get ? scene.tiles.get(originalTile.id) : originalTile;
    if (!tile) return { continue: false };
    const options = normalizeTrapOptions(tile.flags?.[MODULE_ID]?.options);
    const used = Number(tile.flags?.[MODULE_ID]?.triggerCount ?? 0);
    if (!Number.isSafeInteger(used) || used < 0) throw new Error('Trap trigger count is invalid.');
    if ((options.maxTriggers && used >= options.maxTriggers) || tile.flags?.['monks-active-tiles']?.active === false) return { continue: false };
    const eventKey = context._id ? `${key}:${context._id}:${context.action?.id ?? ''}` : null;
    if (eventKey && recent.has(eventKey)) return { continue: false };
    const exhausted = options.maxTriggers > 0 && used + 1 >= options.maxTriggers;
    const meta = { id: globalThis.foundry?.utils?.randomID?.() ?? globalThis.crypto.randomUUID(),
      tileUuid: key, gmId: game.user.id, userId: context.userId ?? game.user.id };
    const update = { [`flags.${MODULE_ID}.triggerCount`]: used + 1, [`flags.${MODULE_ID}.lastActivationId`]: meta.id };
    if (exhausted) update['flags.monks-active-tiles.active'] = false;
    await tile.update(update);
    if (eventKey) {
      recent.set(eventKey, true);
      if (recent.size > 512) recent.delete(recent.keys().next().value);
    }
    const record = { tile, meta, exhausted, completed: false, returned: false };
    if (exhausted) pending.set(meta.id, record);
    try {
      const result = await callback(meta);
      record.returned = true;
      if (result?.pause && exhausted && !record.completed) {
        // A disconnected player must not leave a permanently disabled mine behind.
        record.timer = setTimeout(() => void removeExhausted(record), 10 * 60 * 1000);
        record.timer.unref?.();
      } else await removeExhausted(record);
      return result;
    } catch (error) {
      await removeExhausted(record);
      throw error;
    }
  });
  queues.set(key, operation);
  try { return await operation; }
  finally { if (queues.get(key) === operation) queues.delete(key); }
}
