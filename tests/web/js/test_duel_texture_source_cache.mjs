import test from 'node:test';
import assert from 'node:assert/strict';
import {createDuelTextureSourceCache, publicDuelTextureSource} from '../../../clients/web/duel-texture-source-cache.js';
import {harness, snapshot} from './helpers/duel-scene-harness.mjs';
import {setResourceURLResolver} from '../../../clients/web/resource-cache.js';

const image = (width = 10, height = 10) => ({width, height});
const cardMesh = h => h.objects(object => object.userData.kind === 'card' && object.userData.record.zone === 'hand')[0];
const cardRequest = h => h.requests.find(request => request.url.startsWith('/card-image/'));

test('decoded public images have an LRU byte and entry budget, and fixed maximum age', () => {
  let time = 0;
  const cache = createDuelTextureSourceCache({maxEntries: 3, maxBytes: 800, maxAge: 100, now: () => time});
  const a = cache.begin('/card-image/1'), b = cache.begin('/card-image/2');
  const liveImage = image();
  cache.complete(a, liveImage); cache.complete(b, image());
  assert.equal(cache.bytes, 800);
  assert.equal(cache.lookup(a.url).image, liveImage);
  const c = cache.begin('/card-image/3'); cache.complete(c, image());
  assert.equal(cache.lookup(b.url), null, 'least recently used pixels are released first');
  assert.equal(cache.lookup(a.url).image, liveImage, 'eviction cannot alter an image used by a live scene');
  assert.equal(cache.bytes, 800);
  const large = cache.begin('/assets/large.png'); cache.complete(large, image(100, 100));
  assert.equal(cache.lookup(large.url), null, 'oversized images are delivered without being retained');
  time = 99; assert.equal(cache.lookup(a.url).image, liveImage);
  time = 100; assert.equal(cache.lookup(a.url), null, 'frequent reuse must not extend stale resource lifetime');
  cache.begin('/assets/one.png'); cache.begin('/assets/two.png'); cache.begin('/assets/three.png'); cache.begin('/assets/four.png');
  assert.equal(cache.size, 3, 'unfinished requests also obey the entry bound');
});

test('failures and explicit invalidation do not preserve placeholders or refill stale requests', () => {
  const cache = createDuelTextureSourceCache();
  const failed = cache.begin('/card-image/1');
  let errors = 0; cache.subscribe(failed, () => assert.fail('failed image was delivered'), () => errors++);
  cache.fail(failed, new Error('missing image'));
  assert.equal(errors, 1); assert.equal(cache.lookup(failed.url), null);
  const old = cache.begin('/card-image/2');
  let delivered = 0; cache.subscribe(old, () => {delivered++;});
  cache.clear();
  const fresh = cache.begin(old.url);
  cache.complete(old, image());
  assert.equal(delivered, 1, 'active consumers still finish after invalidation');
  assert.equal(cache.lookup(old.url), fresh, 'an old completion cannot repopulate cleared resources');
  assert.equal(fresh.image, null);
  const canceled = cache.subscribe(fresh, () => assert.fail('disposed consumer was retained'));
  canceled(); cache.complete(fresh, image());
  assert.equal(cache.size, 1);
});

test('repeated starts share the image and cannot leak the decoded byte budget', () => {
  const cache = createDuelTextureSourceCache({maxBytes: 400, maxEntries: 2});
  const first = cache.begin('/card-image/1');
  assert.equal(cache.begin(first.url), first, 'pending requests retain their listeners and identity');
  cache.complete(first, image());
  assert.equal(cache.begin(first.url), first, 'a warm start reuses the ready image');
  const second = cache.begin('/card-image/2');
  assert.doesNotThrow(() => cache.complete(second, image()));
  assert.equal(cache.lookup(first.url), null);
  assert.equal(cache.bytes, 400);
  cache.clear();
  assert.equal(cache.bytes, 0);
});

test('only public texture namespaces are shared and rendering variants stay separate', () => {
  const cache = createDuelTextureSourceCache();
  for (const url of ['/appearance/custom.png', '/api/profile', '/card-image/0', 'https://outside/image.png',
    '//outside/image.png', '/assets/../api/private', '/assets/%2e%2e/private', '/assets/a\\b.png', '/assets/a.png#fragment']) {
    assert.equal(publicDuelTextureSource(url), false, url);
    assert.equal(cache.begin(url), null, url);
  }
  const a = cache.begin('/card-image/89631139?locale=zh-CN&style=OCG');
  const b = cache.begin('/card-image/89631139?locale=en-US&style=OCG');
  cache.complete(a, image()); cache.complete(b, image());
  assert.notEqual(cache.lookup(a.url).image, cache.lookup(b.url).image);
});

test('a second field reuses decoded artwork with its own disposable GPU texture', async () => {
  const cache = createDuelTextureSourceCache();
  const first = harness({textureSources: cache});
  first.scene.update(snapshot()); first.tick();
  const source = image(704, 1024), request = cardRequest(first);
  assert.equal(request.url, '/card-image/89631139?width=352');
  request.finish(source);
  let disposed = 0; request.texture.addEventListener('dispose', () => disposed++);
  first.scene.dispose(); assert.equal(disposed, 1);
  const second = harness({textureSources: cache});
  second.scene.update(snapshot()); second.tick();
  assert.equal(cardRequest(second), undefined, 'no new Image request or decode is needed');
  const texture = cardMesh(second).material.map;
  assert.notEqual(texture, request.texture);
  assert.equal(texture.image, source);
  assert.equal(texture.userData.assetReady, false, 'a warm mount keeps asynchronous image completion');
  await Promise.resolve();
  assert.equal(texture.userData.assetReady, true);
  assert.ok(texture.version > 0);
  second.scene.dispose(); assert.equal(disposed, 1, 'the cached source is not another renderer\'s GPU texture');
});

test('persistent Blob card faces reuse decoded pixels while replacement Blobs get fresh textures',async t=>{
  let blob='blob:public-card-first';
  setResourceURLResolver(url=>url.startsWith('/card-image/')?blob:url,url=>url.startsWith('blob:public-card-')?'/card-image/89631139?width=352':url);
  t.after(()=>setResourceURLResolver(null,null));
  const cache=createDuelTextureSourceCache(),first=harness({textureSources:cache});
  first.scene.update(snapshot());first.tick();
  const request=first.requests.find(request=>request.url===blob),decoded=image(352,512);
  assert.ok(request);request.finish(decoded);first.scene.dispose();
  const second=harness({textureSources:cache});second.scene.update(snapshot());second.tick();
  assert.ok(!second.requests.some(request=>request.url===blob));
  assert.equal(cardMesh(second).material.map.image,decoded);second.scene.dispose();
  blob='blob:public-card-replaced';
  const third=harness({textureSources:cache});third.scene.update(snapshot());third.tick();
  assert.ok(third.requests.some(request=>request.url===blob),'a changed Blob must not reuse stale pixels');third.scene.dispose();
});

test('a pending decoded source survives its first renderer disposal and independently completes another field', () => {
  const cache = createDuelTextureSourceCache();
  const first = harness({textureSources: cache, onError() {}});
  first.scene.update(snapshot()); first.tick();
  const request = cardRequest(first);
  request.texture.addEventListener('dispose', () => {throw new Error('old GPU cleanup failed');});
  const second = harness({textureSources: cache});
  second.scene.update(snapshot()); second.tick();
  assert.equal(cardRequest(second), undefined, 'in-flight image requests are coalesced');
  const texture = cardMesh(second).material.map;
  assert.notEqual(texture, request.texture);
  first.scene.dispose();
  const source = image(704, 1024);
  assert.doesNotThrow(() => request.finish(source));
  assert.equal(texture.image, source); assert.equal(texture.userData.assetReady, true);
  second.scene.dispose();
});

test('unknown hands and set cards never request faces, and context restoration reuses owned images', () => {
  const h = harness({onError() {}});
  const state = snapshot({hand: 0});
  state.players[0].zones.spell = [{code: 46986414, position: 2, location: 8, sequence: 0}];
  state.players[1].zones.hand = [{code: 0, location: 2, sequence: 0}];
  state.players[1].zones.monster = [{code: 0, position: 2, location: 4, sequence: 0}];
  h.scene.update(state); h.tick();
  assert.equal(h.requests.filter(request => request.url.startsWith('/card-image/')).length, 0);
  state.players[0].zones.hand = snapshot().players[0].zones.hand;
  h.scene.update({...state, revision: 2}); h.tick();
  const request = cardRequest(h); request.finish(image(704, 1024));
  const count = h.requests.length;
  h.scene.canvas.dispatch('webglcontextlost'); h.scene.canvas.dispatch('webglcontextrestored'); h.tick();
  assert.equal(h.requests.length, count, 'GPU recovery does not restart public image downloads');
  assert.equal(h.scene.contextLost, false); h.scene.dispose();
});
