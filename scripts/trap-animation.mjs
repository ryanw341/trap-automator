import { tileGeometry, tileToWorld } from './tile-geometry.mjs';
import { foundryGeneration } from './tile-triggers.mjs';

const MODULE_ID = 'trap-automator';
const CHANNEL = `module.${MODULE_ID}`;
const LOAD_TIMEOUT = 8000;
const ACK_GRACE = 2000;
const MAX_RECENT = 200;
const pending = new Map();
const recent = new Map();
const localStops = new Set();
let installedSocket;

/** Browser video media only. A webpage URL or a script/data URL is not an animation. */
export function normalizeAnimation(value = {}) {
  const src = String(value.src ?? '').trim();
  if (!src) return { src: '', duration: 3 };
  if (src.length > 2048 || /[<>\x00-\x1f\\]/.test(src) || src.startsWith('//')) {
    throw new Error('Use a Foundry media path or an HTTPS link to a WebM/MP4 file.');
  }
  let pathname = src.split(/[?#]/)[0];
  if (/^[a-z][a-z\d+.-]*:/i.test(src)) {
    let url;
    try { url = new URL(src); } catch { throw new Error('The animation URL is invalid.'); }
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('External animation links must use HTTPS without embedded credentials.');
    }
    pathname = url.pathname;
  }
  if (!/\.(?:webm|mp4)$/i.test(pathname)) throw new Error('Choose a WebM or MP4 animation file.');
  const duration = value.duration === undefined || value.duration === '' ? 3 : Number(value.duration);
  if (!Number.isFinite(duration) || duration < 0.1 || duration > 30) {
    throw new Error('Animation duration must be between 0.1 and 30 seconds.');
  }
  return { src, duration };
}

/** Current vision only, independent of the trap tile's hidden state or explored fog. */
export function hasTrapSight(tile) {
  if (!globalThis.canvas?.ready || canvas.scene?.id !== tile?.parent?.id) return false;
  if (typeof tile.includedInLevel === 'function' && canvas.level && !tile.includedInLevel(canvas.level)) return false;
  if (game.user.isGM) return true;
  // With token vision disabled, the viewed scene is visible to its players.
  if (canvas.scene.tokenVision === false) return true;
  const visibility = canvas.visibility ?? canvas.effects?.visibility;
  if (typeof visibility?.testVisibility !== 'function') return false;
  const geometry = tileGeometry(tile, foundryGeneration());
  // Check the footprint, not only its center: large/rotated tiles may be partly visible.
  for (const u of [0.01, 0.25, 0.5, 0.75, 0.99]) {
    for (const v of [0.01, 0.25, 0.5, 0.75, 0.99]) {
      const point = tileToWorld({ x: geometry.width * u, y: geometry.height * v }, geometry);
      if (Number.isFinite(tile.elevation)) point.elevation = tile.elevation;
      if (visibility.testVisibility(point, { tolerance: 0 })) return true;
    }
  }
  return false;
}

function deadline(promise, milliseconds, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  })]).finally(() => clearTimeout(timer));
}

/** A private video texture ensures every trigger starts at frame zero. */
export async function playLocalAnimation(tile, config) {
  const animation = normalizeAnimation(config);
  if (!animation.src || !hasTrapSight(tile)) return 'skipped';
  if (!globalThis.PIXI?.VideoResource || !globalThis.document?.createElement || !canvas.interface?.addChild) {
    throw new Error('The canvas video renderer is unavailable.');
  }
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.volume = 0;
  video.playsInline = true;
  video.loop = false;
  video.preload = 'auto';
  let sprite, texture, resource, interval, timer, stop;
  let cancelled = false;
  const cancel = () => { cancelled = true; stop?.(); };
  localStops.add(cancel);
  try {
    video.src = animation.src;
    resource = new PIXI.VideoResource(video, { autoPlay: false });
    // Match Foundry's private video texture lifecycle, without using shared cache entries.
    resource.internal = true;
    await deadline(resource.load(), LOAD_TIMEOUT, 'Animation loading timed out.');
    if (cancelled || !hasTrapSight(tile)) return 'skipped';
    const alphaMode = await deadline(Promise.resolve(PIXI.utils?.detectVideoAlphaMode?.()), 1000,
      'Animation texture preparation timed out.');
    if (cancelled || !hasTrapSight(tile)) return 'skipped';
    texture = new PIXI.Texture(new PIXI.BaseTexture(resource, { alphaMode }));
    sprite = new PIXI.Sprite(texture);
    const geometry = tileGeometry(tile, foundryGeneration());
    sprite.anchor.set(geometry.anchorX, geometry.anchorY);
    sprite.position.set(geometry.x, geometry.y);
    sprite.width = geometry.width;
    sprite.height = geometry.height;
    sprite.rotation = geometry.rotation * Math.PI / 180;
    sprite.eventMode = 'none';
    sprite.interactive = false;
    canvas.interface.addChild(sprite);
    video.currentTime = 0;
    await deadline(Promise.resolve(video.play()), 1000, 'Animation playback could not start.');
    await new Promise((resolve, reject) => {
      stop = resolve;
      video.onended = resolve;
      video.onerror = () => reject(new Error('Animation playback failed.'));
      timer = setTimeout(resolve, animation.duration * 1000);
      interval = setInterval(() => {
        // Stop immediately when a scene changes or the viewer loses current sight.
        if (cancelled || !hasTrapSight(tile)) resolve();
      }, 100);
      if (cancelled || video.ended) resolve();
    });
    return 'played';
  } finally {
    clearTimeout(timer);
    clearInterval(interval);
    localStops.delete(cancel);
    video.onended = null;
    video.onerror = null;
    video.pause();
    if (sprite && !sprite.destroyed) {
      sprite.parent?.removeChild(sprite);
      sprite.destroy({ children: true, texture: true, baseTexture: true });
    } else if (texture && !texture.destroyed) texture.destroy(true);
    else resource?.destroy();
    video.removeAttribute('src');
    video.load();
  }
}

function emit(packet) {
  game.socket.emit(CHANNEL, packet);
}

function acceptCompletion(packet) {
  const state = pending.get(packet.id);
  if (!state || packet.requester !== game.user.id || !state.waiting.has(packet.userId)) return;
  state.waiting.delete(packet.userId);
  state.results.push(packet.result === 'played' || packet.result === 'skipped' ? packet.result : 'failed');
  if (!state.waiting.size) state.finish();
}

/** Socket payloads contain only media configuration and public document identifiers. */
export async function handleAnimationMessage(packet) {
  if (!packet || typeof packet !== 'object') return;
  if (packet.type === 'animationComplete') { acceptCompletion(packet); return; }
  if (packet.type !== 'playAnimation' || typeof packet.id !== 'string' || packet.id.length > 100) return;
  if (!Array.isArray(packet.recipients) || !packet.recipients.includes(game.user.id)) return;
  const sender = game.users.get(packet.requester);
  if (!sender?.isGM || !sender.active) return;
  const scene = game.scenes.get(packet.sceneId);
  const tile = scene?.tiles.get(packet.tileId);
  if (!tile || tile.flags?.[MODULE_ID]?.trapData?.type !== 'trap') return;
  let animation;
  try {
    animation = normalizeAnimation(tile.flags?.[MODULE_ID]?.options?.animation);
    const requested = normalizeAnimation(packet.animation);
    if (!animation.src || requested.src !== animation.src || requested.duration !== animation.duration) return;
  } catch { return; }
  const key = `${packet.requester}:${packet.id}`;
  // Repeat deliveries re-acknowledge the original operation without replaying the video.
  let job = recent.get(key);
  if (!job) {
    job = playLocalAnimation(tile, animation).catch(error => {
      console.warn('Trap Automator: animation failed', error);
      return 'failed';
    });
    recent.set(key, job);
    while (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value);
  }
  const result = await job;
  const response = { type: 'animationComplete', id: packet.id, requester: packet.requester, userId: game.user.id, result };
  if (packet.requester === game.user.id) acceptCompletion(response);
  else emit(response);
}

export function installTrapAnimations() {
  if (!game.socket?.on) return false;
  if (installedSocket === game.socket) return true;
  installedSocket?.off?.(CHANNEL, handleAnimationMessage);
  game.socket.on(CHANNEL, handleAnimationMessage);
  installedSocket = game.socket;
  Hooks.on('canvasTearDown', () => { for (const stop of localStops) stop(); });
  return true;
}

/** Await every viewing client's completion before the caller opens the save prompt. */
export async function playTrapAnimation(tile, config) {
  let animation;
  try { animation = normalizeAnimation(config); }
  catch (error) {
    ui.notifications.warn(`Trap Automator: ${error.message} Continuing to the saving throw.`);
    return { played: 0, failed: 1, skipped: 0, timedOut: 0 };
  }
  if (!animation.src) return { played: 0, failed: 0, skipped: 0, timedOut: 0 };
  if (!game.user.isGM || !installTrapAnimations()) {
    ui.notifications.warn('Trap Automator: a connected GM and module socket are required for trap animations. Continuing to the saving throw.');
    return { played: 0, failed: 1, skipped: 0, timedOut: 0 };
  }
  const recipients = Array.from(game.users).filter(user => user.active && user.viewedScene === tile.parent.id).map(user => user.id);
  // The GM may have just switched scene before their user activity reaches the server.
  if (canvas.scene?.id === tile.parent.id && !recipients.includes(game.user.id)) recipients.push(game.user.id);
  if (!recipients.length) return { played: 0, failed: 0, skipped: 0, timedOut: 0 };
  const id = foundry.utils.randomID();
  const state = { waiting: new Set(recipients), results: [], finish: null };
  let timer;
  const finished = new Promise(resolve => {
    state.finish = resolve;
    timer = setTimeout(resolve, LOAD_TIMEOUT + 2000 + animation.duration * 1000 + ACK_GRACE);
  });
  pending.set(id, state);
  try {
    const packet = { type: 'playAnimation', id, requester: game.user.id, recipients,
      sceneId: tile.parent.id, tileId: tile.id, animation };
    emit(packet);
    // Foundry sockets do not echo to the sender; explicitly run the GM's own view.
    void handleAnimationMessage(packet);
    await finished;
    const result = {
      played: state.results.filter(x => x === 'played').length,
      skipped: state.results.filter(x => x === 'skipped').length,
      failed: state.results.filter(x => x === 'failed').length,
      timedOut: state.waiting.size
    };
    if (result.failed || result.timedOut) ui.notifications.warn('Trap Automator: an animation could not finish on every client. Continuing to the saving throw.');
    return result;
  } catch (error) {
    console.warn('Trap Automator: animation broadcast failed', error);
    ui.notifications.warn('Trap Automator: animation playback was unavailable. Continuing to the saving throw.');
    return { played: 0, skipped: 0, failed: 1, timedOut: 0 };
  } finally {
    clearTimeout(timer);
    pending.delete(id);
  }
}
