import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicResourceCache} from '../../../clients/web/resource-cache.js';

const revision='a'.repeat(64),sha='b'.repeat(64),nextRevision='c'.repeat(64),nextSha='d'.repeat(64);
const manifest=()=>({revision,assets:{'/assets/hero.webp':sha},api_versions:{'/api/academy':sha}});
const query=url=>new URL(url,'https://local.invalid').searchParams;

test('an unavailable manifest retains legacy resource URLs and optional thumbnail sizes',()=>{
  const cache=createPublicResourceCache();
  for(const path of ['/assets/hero.webp','/card-art/123','/api/academy','/api/catalog?q=blue'])assert.equal(cache.publicResourceURL(path),path);
  assert.equal(cache.cardImageURL(123),'/card-image/123');assert.equal(cache.cardImageURL(123,{width:352}),'/card-image/123?width=352');
  cache.configure({revision:'invalid',assets:{'/assets/hero.webp':sha}});assert.equal(cache.publicResourceURL('/assets/hero.webp'),'/assets/hero.webp');
});

test('verified asset hashes use long-lived URLs while other public resources use the resource revision',()=>{
  const cache=createPublicResourceCache();cache.configure(manifest());
  assert.equal(cache.publicResourceURL('/assets/hero.webp'),`/assets/hero.webp?v=${sha}`);
  for(const path of ['/assets/other.webp','/card-art/123','/card-image/123','/card-video/123','/appearance/face/1.png','/settings-resource/background/custom'])
    assert.equal(cache.publicResourceURL(path),`${path}?rv=${revision}`);
});

test('exact public catalog representations use their hash and query variants use the short freshness revision',()=>{
  const cache=createPublicResourceCache();cache.configure(manifest());
  assert.equal(cache.publicResourceURL('/api/academy'),`/api/academy?v=${sha}`);
  assert.equal(cache.publicResourceURL(`/api/academy?rv=${nextRevision}`),`/api/academy?v=${sha}`);
  assert.equal(cache.publicResourceURL(`/api/academy?locale=ja-JP&v=${sha}`),`/api/academy?locale=ja-JP&rv=${revision}`);
  for(const path of ['/api/puzzles','/api/appearance','/api/settings/resources','/api/catalog?q=blue','/api/cards/123?locale=ja-JP','/api/banlist?name=2026.10'])
    assert.equal(query(cache.publicResourceURL(path)).get('rv'),revision);
});

test('configuration and revision discovery always revalidate through their unversioned URLs',()=>{
  const cache=createPublicResourceCache();cache.configure(manifest());
  for(const path of ['/api/config','/api/cache-manifest'])
    assert.equal(cache.publicResourceURL(`${path}?rv=${revision}&v=${sha}&locale=ja-JP`),`${path}?locale=ja-JP`);
});

test('private data, external URLs and unrecognized paths never receive public cache versions',()=>{
  const cache=createPublicResourceCache();cache.configure({revision,assets:{'/api/session':sha},api_versions:{'/api/preferences':sha}});
  for(const path of ['/api/session','/api/preferences','/api/decks','/api/profiles','/api/duels/room-A','/api/replays','/api/friends',
    '/app.js','/style.css','/private.png','https://example.com/assets/hero.webp','//example.com/assets/hero.webp','/\\example.com/assets/hero.webp'])
    assert.equal(cache.publicResourceURL(path),path);
});

test('public versioning preserves locale, style, width, other query values and fragments',()=>{
  const cache=createPublicResourceCache();cache.configure(manifest());
  const path='/card-image/123?locale=ja-JP&style=RUSH_DUEL&width=352&other=one&other=two#face',versioned=cache.publicResourceURL(path);
  assert.equal(versioned,`/card-image/123?locale=ja-JP&style=RUSH_DUEL&width=352&other=one&other=two&rv=${revision}#face`);
  assert.equal(cache.publicResourceURL(versioned),versioned);
});

test('existing content versions survive an unchanged card variant and never acquire a redundant revision',()=>{
  const cache=createPublicResourceCache();cache.configure(manifest(),{cardLanguage:'ja-JP',cardStyle:'RUSH_DUEL'});
  const path=`/card-image/123?locale=ja-JP&style=RUSH_DUEL&width=352&v=${sha}`;
  assert.equal(cache.cardImageURL(path),path);assert.equal(cache.cardImageURL(path,{width:352}),path);
  assert.equal(cache.cardImageURL(path,{locale:'ja-JP',style:'RUSH_DUEL'}),path);
});

test('changing language, style or size drops the old content version and selects the current revision',()=>{
  const cache=createPublicResourceCache();cache.configure(manifest());
  const path=`/card-image/123?locale=zh-CN&style=OCG_TCG&width=352&v=${sha}&other=kept`;
  for(const options of [{locale:'ja-JP'},{style:'RUSH_DUEL'},{width:704}]) {
    const result=cache.cardImageURL(path,options);assert.equal(query(result).has('v'),false);
    assert.equal(query(result).get('rv'),revision);assert.equal(query(result).get('other'),'kept');
  }
});

test('card render settings can change without resetting the public resource manifest',()=>{
  const cache=createPublicResourceCache();cache.configure(manifest(),{cardLanguage:'ja-JP',cardStyle:'RUSH_DUEL'});
  assert.equal(cache.cardImageURL(123,{width:352}),`/card-image/123?locale=ja-JP&style=RUSH_DUEL&width=352&rv=${revision}`);
  cache.configure(undefined,{cardLanguage:'zh-CN',cardStyle:'OCG_TCG'});
  assert.equal(cache.cardImageURL(123),`/card-image/123?locale=zh-CN&style=OCG_TCG&rv=${revision}`);
  assert.equal(cache.publicResourceURL('/assets/hero.webp'),`/assets/hero.webp?v=${sha}`);
});

test('manifest updates replace old short revisions and asset hashes, while input mutation cannot corrupt the stored map',()=>{
  const cache=createPublicResourceCache(),first=manifest();cache.configure(first);
  first.assets['/assets/hero.webp']=nextSha;first.api_versions['/api/academy']=nextSha;
  assert.equal(query(cache.publicResourceURL('/assets/hero.webp')).get('v'),sha);
  assert.equal(query(cache.publicResourceURL('/api/academy')).get('v'),sha);
  cache.configure({revision:nextRevision,assets:{'/assets/hero.webp':nextSha}});
  assert.equal(cache.publicResourceURL(`/assets/hero.webp?v=${sha}`),`/assets/hero.webp?v=${nextSha}`);
  assert.equal(cache.publicResourceURL(`/card-art/123?rv=${revision}`),`/card-art/123?rv=${nextRevision}`);
});

test('invalid content tokens and manifest entries cannot grant strong cache URLs',()=>{
  const cache=createPublicResourceCache();cache.configure({revision,assets:{'/assets/hero.webp':'release1','/assets/other.webp?locale=ja-JP':sha},
    api_versions:{'/api/academy':'invalid','/api/catalog':sha}});
  assert.equal(cache.publicResourceURL('/assets/hero.webp?v=release1'),`/assets/hero.webp?rv=${revision}`);
  assert.equal(query(cache.publicResourceURL('/api/catalog')).get('rv'),revision);
  assert.equal(query(cache.publicResourceURL('/assets/other.webp')).get('rv'),revision);
});
