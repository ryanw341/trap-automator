import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAnimation, hasTrapSight, playLocalAnimation, handleAnimationMessage,
  installTrapAnimations, playTrapAnimation } from '../scripts/trap-animation.mjs';

let serial = 0;
function fixture({ gm = true, visible = true, videoError = false } = {}) {
  const config = { src: 'modules/effects/blast.webm', duration: 0.1 };
  const scene = { id: 'scene', tokenVision: true, tiles: new Map() };
  const tile = { id: 'tile', parent: scene, x: 500, y: 300, width: 200, height: 100,
    rotation: 90, texture: { anchorX: 0.5, anchorY: 0.5 }, hidden: true, elevation: 0,
    flags: { 'trap-automator': { trapData: { type: 'trap' }, options: { animation: config } } } };
  scene.tiles.set(tile.id, tile);
  const gmUser = { id: 'gm', isGM: true, active: true, viewedScene: 'scene' };
  const player = { id: 'player', isGM: false, active: true, viewedScene: 'scene' };
  const users = [gmUser, player];
  users.get = id => users.find(x => x.id === id);
  const messages = [], warnings = [], hooks = [], sprites = [], videos = [], resources = [];
  const socket = { onCalls: 0, on(channel, fn) { this.onCalls++; this.fn = fn; }, off() {}, emit(channel, packet) { messages.push(packet); } };
  globalThis.game = { user: gm ? gmUser : player, users, scenes: new Map([[scene.id, scene]]), socket, release: { generation: 14 } };
  globalThis.Hooks = { on(name, fn) { hooks.push([name, fn]); } };
  globalThis.ui = { notifications: { warn(text) { warnings.push(text); } } };
  globalThis.foundry = { utils: { randomID() { return `animation-${++serial}`; } } };
  const layer = { addChild(sprite) { sprites.push(sprite); sprite.parent = this; return sprite; }, removeChild(sprite) { sprite.parent = null; } };
  globalThis.canvas = { ready: true, scene, interface: layer, level: { id: 'level' },
    visibility: { testVisibility() { return visible; } } };
  globalThis.document = { createElement(type) {
    assert.equal(type, 'video');
    const video = { paused: false, removed: false, played: 0, currentTime: 42,
      async play() { this.played++; if (videoError) throw new Error('Autoplay rejected'); },
      pause() { this.paused = true; }, removeAttribute(name) { this.removed = name === 'src'; }, load() {} };
    videos.push(video);return video;
  } };
  globalThis.PIXI = {
    VideoResource: class { constructor(video, options) { this.video = video; this.options = options; resources.push(this); } async load() {} destroy() { this.destroyed = true; } },
    BaseTexture: class { constructor(resource, options) { this.resource = resource; this.options = options; } },
    Texture: class { constructor(baseTexture) { this.baseTexture = baseTexture; } destroy() { this.destroyed = true; this.baseTexture.resource.destroy(); } },
    Sprite: class { constructor(texture) { this.texture = texture; this.anchor = { set: (x,y) => { this.ax=x;this.ay=y; } }; this.position = { set: (x,y) => { this.x=x;this.y=y; } }; }
      destroy() { this.destroyed=true;this.texture.destroy(); } },
    utils: { async detectVideoAlphaMode() { return 1; } }
  };
  return { config, scene, tile, users, gmUser, player, messages, warnings, hooks, sprites, videos, resources, socket };
}

test('media validation accepts local WebM/MP4 and HTTPS direct links only', () => {
  assert.deepEqual(normalizeAnimation(), { src: '', duration: 3 });
  assert.deepEqual(normalizeAnimation({ src: ' https://cdn.test/blast.mp4?token=abc ', duration: '2.5' }),
    { src: 'https://cdn.test/blast.mp4?token=abc', duration: 2.5 });
  assert.equal(normalizeAnimation({ src: '/worlds/effect.webm' }).duration, 3);
  for (const src of ['javascript:effect.webm', 'data:video/mp4,test.mp4', 'http://cdn.test/effect.mp4',
    '//cdn.test/effect.mp4', 'https://user:pass@cdn.test/effect.mp4', 'https://cdn.test/watch?v=x', 'effect.gif', 'C:\\media\\effect.mp4']) {
    assert.throws(() => normalizeAnimation({ src }), src);
  }
  for (const duration of [0, -1, 31, Infinity, 'no']) assert.throws(() => normalizeAnimation({ src: 'effect.webm', duration }));
});

test('current sight ignores hidden tile flags but never uses explored fog', () => {
  const f = fixture({ gm: false, visible: true });
  canvas.fog = { isPointExplored() { throw new Error('Explored fog is not sight'); } };
  assert.equal(hasTrapSight(f.tile), true);
  canvas.visibility.testVisibility = () => false;
  assert.equal(hasTrapSight(f.tile), false);
});

test('rotated footprint samples use world coordinates and can see an edge when center is blocked', () => {
  const f = fixture({ gm: false, visible: false });
  const points=[];
  canvas.visibility.testVisibility = p => {points.push(p);return p.x>540 && p.y<210;};
  assert.equal(hasTrapSight(f.tile), true);
  assert.ok(points.some(p=>p.x>540&&p.y<210));
  assert.ok(points.every(p=>p.elevation===0));
});

test('different scenes, levels and unavailable canvas are excluded', () => {
  const f=fixture();
  canvas.ready=false;assert.equal(hasTrapSight(f.tile),false);
  canvas.ready=true;canvas.scene={id:'other'};assert.equal(hasTrapSight(f.tile),false);
  canvas.scene=f.scene;f.tile.includedInLevel=()=>false;assert.equal(hasTrapSight(f.tile),false);
});

test('a scene without token vision is visible to a viewing player', () => {
  const f=fixture({gm:false,visible:false});f.scene.tokenVision=false;
  assert.equal(hasTrapSight(f.tile),true);
});

test('local playback positions an independent muted video and destroys it at the cap', async () => {
  const f=fixture();const before=JSON.stringify(f.tile.flags);
  assert.equal(await playLocalAnimation(f.tile,f.config),'played');
  const [sprite]=f.sprites,[video]=f.videos;
  assert.deepEqual([sprite.x,sprite.y,sprite.width,sprite.height,sprite.ax,sprite.ay],[500,300,200,100,0.5,0.5]);
  assert.equal(sprite.rotation,Math.PI/2);assert.equal(video.currentTime,0);
  assert.equal(video.muted,true);assert.equal(video.volume,0);assert.equal(video.loop,false);
  assert.equal(video.played,1);assert.equal(video.paused,true);assert.equal(video.removed,true);
  assert.equal(sprite.destroyed,true);assert.equal(f.resources[0].destroyed,true);
  assert.equal(JSON.stringify(f.tile.flags),before);
});

test('out-of-sight recipients never load media or create an overlay', async () => {
  const f=fixture({gm:false,visible:false});
  assert.equal(await playLocalAnimation(f.tile,f.config),'skipped');
  assert.equal(f.videos.length,0);assert.equal(f.sprites.length,0);
});

test('a video error cleans up the private texture', async () => {
  const f=fixture({videoError:true});
  await assert.rejects(playLocalAnimation(f.tile,f.config),/Autoplay rejected/);
  assert.equal(f.videos[0].paused,true);assert.equal(f.resources[0].destroyed,true);
  assert.equal(f.sprites[0].parent,null);
});

test('natural video ending releases the save barrier before its duration cap', async () => {
  const f=fixture();
  const playing=playLocalAnimation(f.tile,{...f.config,duration:3});
  await new Promise(r=>setTimeout(r,5));
  assert.equal(f.videos[0].played,1);
  f.videos[0].onended();
  assert.equal(await playing,'played');
  assert.equal(f.sprites[0].destroyed,true);
});

test('switching scenes removes an active overlay instead of showing it on the next scene', async () => {
  const f=fixture();
  const playing=playLocalAnimation(f.tile,{...f.config,duration:3});
  await new Promise(r=>setTimeout(r,5));
  canvas.scene={id:'other'};
  assert.equal(await playing,'played');
  assert.equal(f.sprites[0].destroyed,true);assert.equal(f.videos[0].paused,true);
});

test('an unresponsive video load times out and aborts its private media resource', async t => {
  const f=fixture();
  PIXI.VideoResource.prototype.load=()=>new Promise(()=>{});
  t.mock.timers.enable({apis:['setTimeout']});
  const playing=playLocalAnimation(f.tile,f.config);
  t.mock.timers.tick(8000);
  await assert.rejects(playing,/loading timed out/);
  assert.equal(f.resources[0].destroyed,true);assert.equal(f.videos[0].removed,true);
  assert.equal(f.sprites.length,0);
});

test('v13 video placement uses the old top-left document position', async () => {
  const f=fixture();game.release.generation=13;
  const playing=playLocalAnimation(f.tile,f.config);
  await new Promise(r=>setTimeout(r,5));f.videos[0].onended();await playing;
  const [sprite]=f.sprites;
  assert.deepEqual([sprite.x,sprite.y,sprite.ax,sprite.ay],[600,350,0.5,0.5]);
});

test('socket playback rejects a non-GM requester and mismatched media configuration', async () => {
  const f=fixture({gm:false});
  const p={type:'playAnimation',id:`socket-${++serial}`,requester:'player',sceneId:'scene',tileId:'tile',recipients:['player'],animation:f.config};
  await handleAnimationMessage(p);assert.equal(f.videos.length,0);
  await handleAnimationMessage({...p,requester:'gm',animation:{...f.config,src:'different.webm'}});assert.equal(f.videos.length,0);
  assert.equal(f.messages.length,0);
});

test('duplicate socket deliveries play once but acknowledge completion again', async () => {
  const f=fixture({gm:false});
  const p={type:'playAnimation',id:`socket-${++serial}`,requester:'gm',sceneId:'scene',tileId:'tile',recipients:['player'],animation:f.config};
  await Promise.all([handleAnimationMessage(p),handleAnimationMessage(p)]);
  assert.equal(f.videos.length,1);assert.equal(f.messages.length,2);
  assert.ok(f.messages.every(m=>m.type==='animationComplete'&&m.result==='played'));
});

test('installation is idempotent on the same socket', () => {
  const f=fixture();assert.equal(installTrapAnimations(),true);assert.equal(installTrapAnimations(),true);
  assert.equal(f.socket.onCalls,1);
});

test('the GM barrier waits for all eligible clients and excludes other scenes/offline clients', async () => {
  const f=fixture();
  f.users.push({id:'elsewhere',active:true,viewedScene:'other'},{id:'offline',active:false,viewedScene:'scene'});
  let remote;
  f.socket.emit=(channel,p)=>{f.messages.push(p);if(p.type==='playAnimation')remote=p;};
  let finished=false;
  const playing=playTrapAnimation(f.tile,f.config).then(r=>{finished=true;return r;});
  await new Promise(r=>setTimeout(r,150));
  assert.equal(finished,false);assert.deepEqual(remote.recipients,['gm','player']);
  await handleAnimationMessage({type:'animationComplete',id:remote.id,requester:'gm',userId:'elsewhere',result:'played'});
  assert.equal(finished,false);
  await handleAnimationMessage({type:'animationComplete',id:remote.id,requester:'gm',userId:'player',result:'skipped'});
  assert.deepEqual(await playing,{played:1,skipped:1,failed:0,timedOut:0});
  assert.ok(!JSON.stringify(remote).includes('DC'));assert.ok(!('trapData' in remote));
});

test('disabled animations return without broadcasting or waiting', async () => {
  const f=fixture();assert.deepEqual(await playTrapAnimation(f.tile,{src:''}),{played:0,failed:0,skipped:0,timedOut:0});
  assert.equal(f.messages.length,0);
});

test('invalid animation configuration and missing GM do not prevent the save caller from continuing', async () => {
  const f=fixture({gm:false});
  assert.equal((await playTrapAnimation(f.tile,{src:'bad.gif'})).failed,1);
  assert.equal((await playTrapAnimation(f.tile,f.config)).failed,1);
  assert.equal(f.messages.length,0);assert.equal(f.warnings.length,2);
});

test('a lost completion acknowledgement has a bounded wait and warns the GM', async t => {
  const f=fixture();
  f.gmUser.viewedScene='other';canvas.scene={id:'other'};
  t.mock.timers.enable({apis:['setTimeout']});
  const playing=playTrapAnimation(f.tile,f.config);
  t.mock.timers.tick(12100);
  const result=await playing;
  assert.equal(result.timedOut,1);assert.equal(f.warnings.length,1);
});
