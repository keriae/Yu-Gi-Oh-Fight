import test from 'node:test';
import vm from 'node:vm';
import {assert, deferred, harness, settleDuelUI} from './helpers/client-harness.mjs';

const reply = data => ({ok:true,status:200,json:async()=>data});

test('concurrent public card lookups share one download and use normal browser caching',async()=>{
  const h=harness(),pending=deferred(),calls=[];
  h.S.preferences={client_settings:{CardLanguage:'ja-JP'}};
  h.context.fetch=(path,options)=>{calls.push({path,options});return pending.promise;};
  const first=h.api('/api/cards/89631139'),second=h.api('/api/cards/89631139');
  assert.equal(calls.length,1);
  assert.match(calls[0].path,/locale=ja-JP/);
  assert.equal(calls[0].options.cache,'default');
  pending.resolve(reply({code:89631139,name:'青眼の白龍'}));
  assert.equal((await first).code,89631139);
  assert.equal((await second).code,89631139);
  await h.api('/api/cards/89631139');
  assert.equal(calls.length,2,'completed requests must revalidate through the browser rather than an app-wide permanent cache');
});

test('private account and duel requests never share responses or use the public cache',async()=>{
  for(const path of ['/api/decks','/api/preferences','/api/duels/room-A']) {
    const h=harness(),pending=deferred(),calls=[];
    h.context.fetch=(url,options)=>{calls.push({url,options});return pending.promise;};
    const first=h.api(path),second=h.api(path);
    assert.equal(calls.length,2);
    assert.ok(calls.every(call=>call.options.cache==='no-store'));
    pending.resolve(reply({items:[]}));
    await Promise.all([first,second]);
  }
});

test('an abortable public request cannot cancel another caller sharing the same directory',async()=>{
  const h=harness(),pending=deferred(),controller=new AbortController(),calls=[];
  h.context.fetch=(path,options)=>{
    calls.push({path,options});
    if(options.signal)return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>{
      const error=new Error('cancelled');error.name='AbortError';reject(error);
    },{once:true}));
    return pending.promise;
  };
  const shared=h.api('/api/appearance'),controlled=h.api('/api/appearance','GET',undefined,{signal:controller.signal});
  assert.equal(calls.length,2);
  controller.abort();
  await assert.rejects(controlled,error=>error.name==='AbortError');
  pending.resolve(reply({categories:[]}));
  assert.ok(Array.isArray((await shared).categories));
});

test('an incomplete public JSON response is retried with a fresh request',async()=>{
  const h=harness();let requests=0;
  h.context.fetch=async()=>{
    requests++;
    return requests===1?{ok:true,status:200,json:async()=>{throw new SyntaxError('truncated');}}:reply({items:[]});
  };
  await assert.rejects(h.api('/api/academy'),error=>error.name==='ProtocolError');
  assert.ok(Array.isArray((await h.api('/api/academy')).items));
  assert.equal(requests,2);
});

test('small card grids request a locale-specific thumbnail while enlarged readers remain full size',()=>{
  const h=harness();h.S.preferences={client_settings:{CardLanguage:'ja-JP',CardStyle:'RUSH_DUEL'}};
  const markup=vm.runInContext('imageCard(89631139)',h.context);
  assert.match(markup,/\/card-image\/89631139\?locale=ja-JP&style=RUSH_DUEL&width=352/);
  assert.match(markup,/loading="lazy" decoding="async"/);
  assert.equal(vm.runInContext('imageCard(0)',h.context).includes('/card-image/'),false);
});

const revision='a'.repeat(64),sha='b'.repeat(64);
const manifest={revision,assets:{'/assets/brand.webp':sha,'/assets/genshin-journey-v1.webp':sha},
  api_versions:{'/api/academy':sha,'/api/puzzles':sha,'/api/appearance':sha,'/api/settings/resources':sha}};
const catalogReply=path=>path==='/api/academy'?{items:[],recommendations:[]}:path==='/api/puzzles'?{items:[]}:{items:[]};

test('catalog startup waits for the shared manifest then requests versioned public representations',async()=>{
  const h=harness(),pending=deferred(),calls=[];
  h.context.fetch=(path,init)=>{
    calls.push({path,init});const route=new URL(path,'https://local.invalid').pathname;
    return route==='/api/cache-manifest'?pending.promise:Promise.resolve(reply(catalogReply(route)));
  };
  const first=h.context.loadClientCatalogs(),second=h.context.loadClientCatalogs();await settleDuelUI();
  assert.deepEqual(calls.map(call=>call.path),['/api/cache-manifest']);
  pending.resolve(reply(manifest));await first;await second;
  assert.equal(calls.length,6,'concurrent startup shares its manifest and public directory downloads');
  assert.equal(calls.find(call=>call.path.startsWith('/api/config')).path,'/api/config');
  for(const route of ['/api/academy','/api/puzzles','/api/appearance','/api/settings/resources'])
    assert.equal(calls.find(call=>call.path.startsWith(route)).path,`${route}?v=${sha}`);
  assert.ok(calls.every(call=>call.init.cache==='default'));assert.equal(h.S.catalogsReady,true);
});

test('a missing manifest endpoint falls back to legacy public URLs without breaking startup',async()=>{
  const h=harness(),calls=[];
  h.context.fetch=async(path,init)=>{
    calls.push(path);return path==='/api/cache-manifest'?{ok:false,status:404,json:async()=>({error:'older server'})}:reply(catalogReply(path));
  };
  await h.context.loadClientCatalogs();assert.equal(h.S.catalogsReady,true);
  assert.equal(calls.length,6);assert.ok(calls.every(path=>!path.includes('rv=') && !path.includes('v=')));
});

test('guest startup discovers versions alongside session lookup without downloading game catalogs',async()=>{
  const h=harness(),calls=[];
  h.context.fetch=async(path,init)=>{
    calls.push({path,init});return reply(path==='/api/cache-manifest'?manifest:{user:null});
  };
  await h.init();assert.equal(h.S.route,'login');assert.equal(h.S.user,null);
  assert.deepEqual(calls.map(call=>call.path),['/api/session','/api/cache-manifest']);
  assert.equal(calls[0].init.cache,'no-store');assert.equal(calls[1].init.cache,'default');
  const markup=h.context.renderLoginScreen();assert.match(markup,new RegExp(`/assets/genshin-journey-v1.webp\\?v=${sha}`));
  assert.match(markup,new RegExp(`/assets/brand.webp\\?v=${sha}`));
});

test('versioned card and banlist lookups retain their query variants while private requests remain uncached',async()=>{
  const h=harness(),calls=[];h.context.configureResourceCache(manifest);h.S.preferences={client_settings:{CardLanguage:'ja-JP'}};
  h.context.fetch=async(path,init)=>{calls.push({path,init});return reply({items:[]});};
  await h.api('/api/cards/89631139');await h.api('/api/banlist?name=2026.10');await h.api('/api/preferences');
  assert.equal(calls[0].path,`/api/cards/89631139?locale=ja-JP&rv=${revision}`);
  assert.equal(calls[1].path,`/api/banlist?name=2026.10&rv=${revision}`);
  assert.equal(calls[2].path,'/api/preferences');assert.equal(calls[2].init.cache,'no-store');
  assert.ok(calls.slice(0,2).every(call=>call.init.cache==='default'));
});

test('homepage and card grid markup use versioned sources on their first render',()=>{
  const h=harness();h.context.configureResourceCache(manifest,{cardLanguage:'ja-JP',cardStyle:'RUSH_DUEL'});
  h.S.preferences={client_settings:{CardLanguage:'ja-JP',CardStyle:'RUSH_DUEL'}};h.S.theme='light';
  h.S.decks=[{id:'d',name:'deck',main:[89631139],extra:[],side:[]}];h.S.selectedDeck='d';
  const home=h.homePage();assert.match(home,new RegExp(`/assets/genshin-journey-v1.webp\\?v=${sha}`));
  assert.match(home,new RegExp(`/card-art/89631139\\?width=352&rv=${revision}`));
  const grid=vm.runInContext('imageCard(89631139)',h.context);
  assert.match(grid,new RegExp(`/card-image/89631139\\?locale=ja-JP&style=RUSH_DUEL&width=352&rv=${revision}`));
});

test('clearing account state retains only reusable public versions and private GETs still reach the server',async()=>{
  const h=harness(),calls=[];h.context.configureResourceCache(manifest);
  h.clearAccountState();h.S.user={id:'B'};
  h.context.fetch=async(path,init)=>{calls.push({path,init});return reply({items:[]});};
  await h.api('/api/academy');await h.api('/api/decks');await h.api('/api/decks');
  assert.equal(calls[0].path,`/api/academy?v=${sha}`);assert.equal(calls.length,3);
  assert.ok(calls.slice(1).every(call=>call.path==='/api/decks' && call.init.cache==='no-store'));
});
