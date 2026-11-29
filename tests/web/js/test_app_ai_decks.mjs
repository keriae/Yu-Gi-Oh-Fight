/** Both AI seats keep independent decks, even when they share one model profile. */
import test from 'node:test';
import {assert,copy,deferred,harness,localConfig,flushMicrotasks} from './helpers/client-harness.mjs';

const deck=(id,name,code)=>({id,name,cover:code,main:[code],extra:[],side:[]});
function prepared(h) {
  h.S.route='battle';h.S.battleMode='ai-vs-ai';h.S.battleProfileA='default';h.S.profileId='default';
  h.S.decks=[deck('starter','分身默认卡组',89631139),deck('alpha','左侧青眼卡组',89631139),deck('beta','右侧黑魔导卡组',46986414)];
  h.S.selectedDeck='starter';
  return h;
}
function picker(h,side,id) {
  const button=h.node(`deck-button-${side}`),choice=h.node(`deck-choice-${side}-${id}`);
  button.dataset.battleDeck=side;choice.dataset.deckDetail=id;
  h.queryLists.set('[data-battle-deck]',[button]);h.queryLists.set('#modal-root [data-deck-detail]',[choice]);
  h.bindMacPage();
  return {button,choice};
}
async function choose(h,side,id) {
  const {button,choice}=picker(h,side,id);await button.click();await choice.click();await flushMicrotasks();
}
const preferenceAPI=(h,calls)=>async(path,method,body)=>{
  calls.push(copy({path,method,body}));
  return path==='/api/preferences'?{...h.S.preferences,...body}:{duel_id:'watch-room',state:{mode:'ai-vs-ai'}};
};

test('one AI profile can independently select two decks without changing its default or browser credentials',async()=>{
  const h=prepared(harness()),calls=[];h.storage.set('ygo.A.ai.default',JSON.stringify(localConfig()));
  h.override('api',preferenceAPI(h,calls));
  await choose(h,'a','alpha');await choose(h,'b','beta');
  assert.equal(h.S.battleDeckA,'alpha');assert.equal(h.S.battleDeckB,'beta');
  assert.equal(h.S.profiles[0].deck_id,'starter');assert.equal(h.S.selectedDeck,'starter');
  assert.deepEqual(calls,[
    {path:'/api/preferences',method:'PUT',body:{battle_deck_a_id:'alpha'}},
    {path:'/api/preferences',method:'PUT',body:{battle_deck_b_id:'beta'}},
  ]);
  assert.equal(h.S.preferences.battle_deck_a_id,'alpha');assert.equal(h.S.preferences.battle_deck_b_id,'beta');
  assert.equal(h.storage.size,1);assert.doesNotMatch(JSON.stringify(calls),/private-key|model-A.invalid|persona|base_url/);
});

test('AI setup covers, construction details and launch all use the two independently chosen decks',async()=>{
  const h=prepared(harness()),calls=[],opened=[];
  h.S.battleDeckA='alpha';h.S.battleDeckB='beta';h.storage.set('ygo.A.ai.default',JSON.stringify(localConfig()));
  const html=h.context.battleSetupPage();
  assert.match(html,/data-battle-deck="a"[^>]*><img src="\/card-art\/89631139\?width=352"[^]*?左侧青眼卡组/);
  assert.match(html,/data-battle-deck="b"[^>]*><img src="\/card-art\/46986414\?width=352"[^]*?右侧黑魔导卡组/);
  assert.doesNotMatch(html,/分身默认卡组/);
  for(const [side,name] of [['a','左侧青眼卡组'],['b','右侧黑魔导卡组']]) {
    const button=h.node(`inspect-${side}`);button.dataset.battleInspect=side;
    h.queryLists.set('[data-battle-inspect]',[button]);h.bindMacPage();await button.click();
    assert.match(h.node('#modal-root').innerHTML,new RegExp(`<h2 id="dialog-title">${name}</h2>`));
  }
  h.override('api',preferenceAPI(h,calls));h.override('openDuel',async(...args)=>opened.push(args));
  await h.context.launchBattle();
  assert.deepEqual(calls,[{path:'/api/duels',method:'POST',body:{
    deck_id:'starter',presentation_sync:true,loading_resources:true,mode:'ai-vs-ai',deck_a_id:'alpha',deck_b_id:'beta',settings:{},
    profile_id:'default',ai_local:true,profile_a_id:'default',ai_local_a:true,
  }}]);
  assert.equal(opened.length,1);assert.deepEqual(copy(h.S.duelProfiles),{a:'default',b:'default'});
  assert.doesNotMatch(JSON.stringify(calls),/private-key|model-A.invalid/);
});

test('player and matching setup portraits follow saved account cosmetics while AI seats keep their own',()=>{
  const h=prepared(harness());
  h.S.appearance={defaults:{face:'1010001',frame:'1030001'},categories:[
    {id:'face',items:[1,2,3].map(i=>({id:`101000${i}`,image:`/face-${i}.png`}))},
    {id:'frame',items:[1,2,3].map(i=>({id:`103000${i}`,image:`/frame-${i}.png`}))},
  ]};
  h.S.preferences={appearance:{face:'1010001',frame:'1030001'},saved_fields:['appearance','appearance_slots'],appearance_slots:{Duel:{'0':{face:'1010002',frame:'1030002'}}}};
  h.S.profiles[0].appearance={face:'1010003',frame:'1030003'};
  const original=copy(h.S.preferences);
  for(const theme of ['light','classic'])for(const mode of ['player-ai','match','cpu','ai-vs-ai']) {
    h.S.theme=theme;h.S.battleMode=mode;
    const html=h.context.battleSetupPage(),left=html.match(/<button class="battle-player" data-battle-player="a">([\s\S]*?)<\/button>/)[1];
    assert.match(left,new RegExp(`/face-${mode==='ai-vs-ai'?3:2}\\.png`));
    assert.match(left,new RegExp(`/frame-${mode==='ai-vs-ai'?3:2}\\.png`));
    if(mode==='player-ai' || mode==='ai-vs-ai') {
      const right=html.match(/<button class="battle-player" data-battle-player="b">([\s\S]*?)<\/button>/)[1];
      assert.match(right,/\/face-3\.png/);assert.match(right,/\/frame-3\.png/);
      assert.doesNotMatch(right,/\/face-2\.png|\/frame-2\.png/);
    } else if(mode==='match') {
      assert.match(html,/class="panel battle-deck matching-deck"/);
      assert.equal((html.match(/\/face-2\.png/g)||[]).length,1,'the unmatched seat never copies the player portrait');
    }
  }
  assert.deepEqual(copy(h.S.preferences),original);
});

test('live player portraits keep remote cosmetics separate from the viewer account fallback',()=>{
  const h=prepared(harness());
  h.S.appearance={defaults:{face:'1010001',frame:'1030001'},categories:[
    {id:'face',items:[1,2,3].map(i=>({id:`101000${i}`,image:`/face-${i}.png`}))},
    {id:'frame',items:[1,2,3].map(i=>({id:`103000${i}`,image:`/frame-${i}.png`}))},
  ]};
  h.S.preferences={appearance_slots:{Duel:{'0':{face:'1010002',frame:'1030002'}}}};
  assert.match(h.context.playerPortrait({id:'A',name:'我'}),/\/face-2\.png/);
  const remote=h.context.playerPortrait({id:'B',name:'对手'});
  assert.match(remote,/\/face-1\.png/);assert.doesNotMatch(remote,/\/face-2\.png|\/frame-2\.png/);
  for(const appearance of [{face:{id:'1010003',image:'/remote-face.png'},frame:{id:'1030003',image:'/remote-frame.png'}},{face:'1010003',frame:'1030003'}]) {
    const html=h.context.playerPortrait({id:'B',name:'对手',appearance});
    assert.match(html,/\/remote-face\.png|\/face-3\.png/);
    assert.match(html,/\/remote-frame\.png|\/frame-3\.png/);
    assert.doesNotMatch(html,/\/face-2\.png|\/frame-2\.png/);
  }
  assert.match(h.context.playerPortrait({id:'AI',name:'AI',appearance:{frame:{image:'/ai-frame.png'}}}),/\/ai-frame\.png/);
});

test('AI deck defaults follow each profile until a seat has explicitly selected its own deck',async()=>{
  const h=prepared(harness()),calls=[];
  h.S.profiles.push({...copy(h.S.profiles[0]),id:'other',name:'另一分身',deck_id:'beta'});h.S.profileId='other';
  assert.equal(h.context.battleDeck('a').id,'starter');assert.equal(h.context.battleDeck('b').id,'beta');
  h.override('api',preferenceAPI(h,calls));await choose(h,'a','alpha');
  h.context.rememberProfile('other','a');await flushMicrotasks();
  assert.equal(h.context.battleDeck('a').id,'alpha');assert.equal(h.context.battleDeck('b').id,'beta');
  h.S.battleMode='player-ai';assert.equal(h.context.battleDeck('a').id,'starter');assert.equal(h.context.battleDeck('b').id,'beta');
});

test('fresh login restores separate AI deck choices from server preferences and clears them on logout',async()=>{
  const h=prepared(harness());
  h.override('api',async()=>({battle_mode:'ai-vs-ai',battle_deck_a_id:'alpha',battle_deck_b_id:'beta'}));
  await h.loadPreferences();
  assert.equal(h.S.battleDeckA,'alpha');assert.equal(h.S.battleDeckB,'beta');assert.equal(h.storage.size,0);
  h.clearAccountState();assert.equal(h.S.battleDeckA,null);assert.equal(h.S.battleDeckB,null);
  h.switchAccount('B');h.S.decks=[deck('other-account','另一账号卡组',89631139)];
  assert.equal(h.context.battleDeck('a').id,'other-account');
});

test('deleted or stale AI deck references fall back to surviving profile decks after account data refresh',async()=>{
  const h=prepared(harness());h.S.battleDeckA='alpha';h.S.battleDeckB='beta';
  h.override('api',async path=>{
    if(path==='/api/decks')return{items:[h.S.decks[0],h.S.decks[2]]};
    if(path==='/api/profiles')return{items:h.S.profiles};
    if(path==='/api/player')return{};
    return{items:[]};
  });
  await h.loadUserData();
  assert.equal(h.S.battleDeckA,null);assert.equal(h.S.battleDeckB,'beta');
  assert.equal(h.context.battleDeck('a').id,'starter');assert.equal(h.context.battleDeck('b').id,'beta');
  h.override('api',async()=>({battle_mode:'ai-vs-ai',battle_deck_a_id:'missing',battle_deck_b_id:'beta'}));
  await h.loadPreferences();assert.equal(h.S.battleDeckA,null);assert.equal(h.S.battleDeckB,'beta');
});

test('stale AI deck pickers cannot mutate another account or a changed preparation page',async()=>{
  for(const change of [h=>h.switchAccount('B'),h=>h.S.battleMode='cpu',h=>h.S.pageToken++,h=>h.S.route='home']) {
    const h=prepared(harness()),calls=[],{button,choice}=picker(h,'a','alpha');
    h.override('api',preferenceAPI(h,calls));await button.click();change(h);await choice.click();
    assert.equal(calls.length,0);assert.equal(h.S.battleDeckA,null);
  }
});

test('a late successful AI deck save preserves a newer dialog and never updates a different account',async()=>{
  for(const accountChange of [false,true]) {
    const h=prepared(harness()),reply=deferred(),{button,choice}=picker(h,'a','alpha');
    h.override('api',()=>reply.promise);await button.click();const work=choice.click();await flushMicrotasks();
    if(accountChange){h.clearAccountState();h.switchAccount('B');h.S.battleDeckA='B-deck';}
    h.context.modal('新对话框','保持当前内容');
    reply.resolve({battle_deck_a_id:'alpha'});await work;
    assert.match(h.node('#modal-root').innerHTML,/新对话框/);
    assert.equal(h.S.battleDeckA,accountChange?'B-deck':'alpha');
    assert.equal(h.messages.length,0);
  }
});

test('failed AI deck saves preserve the last valid selection and keep the picker open',async()=>{
  const h=prepared(harness());h.S.battleDeckA='starter';
  h.override('api',async()=>{throw new Error('服务器保存失败');});await choose(h,'a','alpha');
  assert.equal(h.S.battleDeckA,'starter');assert.equal(h.S.profiles[0].deck_id,'starter');
  assert.match(h.node('#modal-root').innerHTML,/选择卡组/);assert.deepEqual(h.messages,['服务器保存失败']);
});
