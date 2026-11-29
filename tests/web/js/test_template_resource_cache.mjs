import test from 'node:test';
import assert from 'node:assert/strict';
import {configureResourceCache} from '../../../clients/web/resource-cache.js';
import {renderLightHome} from '../../../clients/web/light-home.js';
import {renderLoginScreen} from '../../../clients/web/login-view.js';
import {renderAcademyTile,renderAcademyPreview,renderAcademyTutorial} from '../../../clients/web/academy-view.js';
import {renderNativeDeckDetail,renderNativeCardDialog} from '../../../clients/web/native-deck-detail.js';

const revision='a'.repeat(64),journey='b'.repeat(64),brand='c'.repeat(64);
const manifest={revision,assets:{'/assets/genshin-journey-v1.webp':journey,'/assets/brand.webp':brand,
  '/assets/light-academy-v1.webp':'d'.repeat(64),'/assets/light-decks-v1.webp':'e'.repeat(64),
  '/assets/light-challenge-v1.webp':'f'.repeat(64)}};
const deck={id:'blue-eyes',name:'青眼',cover:89631139,main:[89631139,89631139],extra:[],side:[],
  starter_hand:[89631139],steps:[]};
const card={code:89631139,name:'青眼白龙',type:0x11,desc:'完整卡文'};
const home=()=>renderLightHome({deck,esc:String,icon:()=>''});
const images=html=>[...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(match=>new URL(match[1].replaceAll('&amp;','&'),'https://game.invalid/'));
const path=(html,route)=>images(html).find(url=>url.pathname===route);

test('unconfigured views keep their existing full and thumbnail resource addresses',t=>{
  configureResourceCache(null,{cardLanguage:null,cardStyle:null});t.after(()=>configureResourceCache(null,{cardLanguage:null,cardStyle:null}));
  assert.equal(path(renderLoginScreen(),'/assets/brand.webp').search,'');
  assert.equal(path(home(),'/card-art/89631139').search,'?width=352');
  const rendered=renderNativeDeckDetail(deck,{card});
  assert.ok(images(rendered).some(url=>url.pathname==='/card-image/89631139'&&url.search==='?width=352'));
  assert.ok(images(rendered).some(url=>url.pathname==='/card-image/89631139'&&url.search===''));
});

test('home and login reuse the same content-addressed public artwork without changing navigation',t=>{
  configureResourceCache(manifest);t.after(()=>configureResourceCache(null,{cardLanguage:null,cardStyle:null}));
  const login=renderLoginScreen(),homepage=home();
  assert.equal(path(login,'/assets/genshin-journey-v1.webp').href,path(homepage,'/assets/genshin-journey-v1.webp').href);
  assert.ok(journey.startsWith(path(login,'/assets/genshin-journey-v1.webp').searchParams.get('v')));
  assert.ok(brand.startsWith(path(login,'/assets/brand.webp').searchParams.get('v')));
  for(const url of images(homepage).filter(url=>url.pathname.startsWith('/assets/')))
    assert.ok(url.searchParams.get('v'),url.href);
  assert.match(homepage,/data-blue-practice/);assert.match(homepage,/data-nav="academy"/);
  assert.equal(path(homepage,'/card-art/89631139').searchParams.get('rv'),revision);
});

test('academy covers and default thumbnails follow the current card resource revision and rendering settings',t=>{
  configureResourceCache(manifest,{cardLanguage:'ja-JP',cardStyle:'RUSH_DUEL'});
  t.after(()=>configureResourceCache(null,{cardLanguage:null,cardStyle:null}));
  for(const markup of [renderAcademyTile(deck),renderAcademyPreview(deck),renderAcademyTutorial(deck)])
    assert.equal(path(markup,'/card-art/89631139').searchParams.get('rv'),revision);
  const preview=renderAcademyPreview(deck),thumbnail=path(preview,'/card-image/89631139');
  assert.equal(thumbnail.searchParams.get('width'),'352');
  assert.equal(thumbnail.searchParams.get('locale'),'ja-JP');
  assert.equal(thumbnail.searchParams.get('style'),'RUSH_DUEL');
  assert.equal(thumbnail.searchParams.get('rv'),revision);
  assert.match(preview,/loading="lazy" decoding="async"/);
});

test('native detail keeps full reading images separate from bounded thumbnails when card settings change',t=>{
  configureResourceCache(manifest,{cardLanguage:'ja-JP',cardStyle:'RUSH_DUEL'});
  t.after(()=>configureResourceCache(null,{cardLanguage:null,cardStyle:null}));
  const rendered=renderNativeDeckDetail(deck,{card}),faces=images(rendered).filter(url=>url.pathname==='/card-image/89631139');
  assert.ok(faces.some(url=>url.searchParams.get('width')==='352'));
  const full=faces.find(url=>!url.searchParams.has('width'));
  assert.ok(full);assert.equal(full.searchParams.get('locale'),'ja-JP');assert.equal(full.searchParams.get('rv'),revision);
  assert.equal(path(renderNativeCardDialog(card),'/card-image/89631139').href,full.href);
  configureResourceCache(manifest,{cardLanguage:'de-DE',cardStyle:'OCG_TCG'});
  const updated=path(renderNativeCardDialog(card),'/card-image/89631139');
  assert.equal(updated.searchParams.get('locale'),'de-DE');assert.equal(updated.searchParams.get('style'),'OCG_TCG');
  assert.notEqual(updated.href,full.href);assert.ok(!updated.searchParams.has('width'));
});
