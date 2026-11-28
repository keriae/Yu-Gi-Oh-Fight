/** Slow catalog reads must never leave another selected card's details visible. */
import test from 'node:test';
import {assert, harness, humanDuel, nativeCard, deferred, copy, settleDuelUI} from './helpers/client-harness.mjs';

const veiler={...nativeCard(),code:97268402,name:'效果遮蔽者',type:33,attribute:16,level:1,atk:0,def:0,desc:'效果遮蔽者的完整卡文'},
  trade={...nativeCard(0,2,1),code:38120068,name:'抵价购物',type:2,desc:'抵价购物的完整卡文'};

function inspectorDuel() {
  const h=harness();humanDuel(h,{kind:11,actions:[{id:'activate-trade',kind:'activate',label:'发动抵价购物',card:trade}]});
  h.S.duel.mode='custom';h.S.duel.players.forEach(player=>player.ai=false);
  h.S.duel.players[0].zones={hand:[copy(veiler),{...trade,desc:'场景快照不是完整卡文'}],monster:[],grave:[]};
  h.S.cards.set(veiler.code,copy(veiler));
  h.override('inspectSceneCard',h.inspectSceneCard);h.override('layoutCurrentDuelPopup',()=>{});
  h.override('playDuelSound',()=>{});
  return h;
}

test('clicking an uncached Trade-In immediately replaces Effect Veiler details while legal commands remain available',async()=>{
  const h=inspectorDuel(),pending=deferred(),requests=[],info=h.node('#native-card-info');
  await h.inspectSceneCard(veiler.code,false,veiler);assert.match(info.innerHTML,/效果遮蔽者的完整卡文/);
  h.override('api',path=>{requests.push(path);return pending.promise;});
  await h.selectSceneCard(h.S.duel.players[0].zones.hand[1],{...trade,zone:'hand'});
  assert.equal(h.S.duelInspector.code,trade.code);assert.match(info.innerHTML,/<h3[^>]*>抵价购物<\/h3>/);
  assert.match(info.innerHTML,/\/card-image\/38120068/);assert.match(info.innerHTML,/正在读取卡片详情/);
  assert.doesNotMatch(info.innerHTML,/效果遮蔽者|97268402|完整卡文|场景快照/);
  assert.deepEqual(copy(h.S.contextActions),['activate-trade']);assert.equal(h.S.actionOpen,true);
  assert.equal(h.S.cards.has(trade.code),false);assert.deepEqual(requests,[`/api/cards/${trade.code}`]);
  pending.resolve(copy(trade));await settleDuelUI();
  assert.match(info.innerHTML,/抵价购物的完整卡文/);assert.doesNotMatch(info.innerHTML,/正在读取|场景快照/);
  assert.deepEqual(copy(h.S.cards.get(trade.code)),trade);
});

test('a failed selected-card read retains its own face and offers a working retry',async()=>{
  const h=inspectorDuel(),first=deferred(),second=deferred(),info=h.node('#native-card-info');let requests=0;
  await h.inspectSceneCard(veiler.code,false,veiler);
  h.override('api',()=>++requests===1?first.promise:second.promise);
  const failed=h.inspectSceneCard(trade.code,false,trade);
  first.reject(new Error('详情网络暂不可用'));await assert.rejects(failed,/详情网络暂不可用/);
  assert.match(info.innerHTML,/抵价购物/);assert.match(info.innerHTML,/详情网络暂不可用/);
  assert.match(info.innerHTML,/data-retry-duel-inspector/);assert.doesNotMatch(info.innerHTML,/效果遮蔽者/);
  const retried=h.node('[data-retry-duel-inspector]').click();
  assert.match(info.innerHTML,/正在读取卡片详情/);assert.doesNotMatch(info.innerHTML,/详情网络暂不可用/);
  second.resolve(copy(trade));await retried;
  assert.equal(requests,2);assert.match(info.innerHTML,/抵价购物的完整卡文/);
  assert.doesNotMatch(info.innerHTML,/data-retry-duel-inspector|正在读取/);
});

for(const result of ['success','failure'])test(`an old pending-card ${result} cannot replace a newer selected card or refill its cache`,async()=>{
  const h=inspectorDuel(),pending=deferred(),info=h.node('#native-card-info');
  h.override('api',()=>pending.promise);
  const old=h.inspectSceneCard(trade.code,false,trade);assert.match(info.innerHTML,/抵价购物/);
  await h.inspectSceneCard(veiler.code,false,veiler);assert.match(info.innerHTML,/效果遮蔽者的完整卡文/);
  if(result==='success')pending.resolve(copy(trade));else pending.reject(new Error('旧卡片失败'));
  await old;
  assert.equal(h.S.duelInspector.code,veiler.code);assert.equal(h.S.cards.has(trade.code),false);
  assert.match(info.innerHTML,/效果遮蔽者的完整卡文/);assert.doesNotMatch(info.innerHTML,/抵价购物|旧卡片失败|data-retry-duel-inspector/);
});

test('a detached retry cannot request or overwrite another selected card',async()=>{
  const h=inspectorDuel(),info=h.node('#native-card-info');let requests=0;
  h.override('api',async()=>{requests++;throw new Error('详情失败');});
  await assert.rejects(h.inspectSceneCard(trade.code,false,trade),/详情失败/);
  const retry=h.node('[data-retry-duel-inspector]');
  await h.inspectSceneCard(veiler.code,false,veiler);await retry.click();
  assert.equal(requests,1);assert.equal(h.S.duelInspector.code,veiler.code);
  assert.match(info.innerHTML,/效果遮蔽者的完整卡文/);
});

test('an already known same-card language reload preserves correct details and scroll until new metadata arrives',async()=>{
  const h=inspectorDuel(),pending=deferred(),info=h.node('#native-card-info');
  await h.inspectSceneCard(veiler.code,false,veiler);info.scrollTop=93;
  h.S.cards.clear();h.S.preferences.client_settings={CardLanguage:'en-US'};
  h.override('api',()=>pending.promise);h.context.refreshDuelInspector();
  assert.match(info.innerHTML,/效果遮蔽者的完整卡文/);assert.doesNotMatch(info.innerHTML,/正在读取/);assert.equal(info.scrollTop,93);
  pending.resolve({...veiler,name:'Effect Veiler',desc:'Current English text'});await settleDuelUI();
  assert.match(info.innerHTML,/Effect Veiler|Current English text/);assert.equal(info.scrollTop,93);
});

test('reselecting the same known instance preserves its details during a cache reload',async()=>{
  const h=inspectorDuel(),pending=deferred(),info=h.node('#native-card-info');
  await h.inspectSceneCard(veiler.code,false,veiler);info.scrollTop=42;h.S.cards.clear();
  h.override('api',()=>pending.promise);const work=h.inspectSceneCard(veiler.code,false,veiler);
  assert.match(info.innerHTML,/效果遮蔽者的完整卡文/);assert.doesNotMatch(info.innerHTML,/正在读取/);assert.equal(info.scrollTop,42);
  pending.resolve(copy(veiler));await work;assert.equal(info.scrollTop,42);
});

test('selecting another instance of the same uncached code removes previous live statistics',async()=>{
  const h=inspectorDuel(),pending=deferred(),info=h.node('#native-card-info'),field={...veiler,location:4,sequence:0,position:1,atk:5000};
  h.S.duel.players[0].zones.monster=[field];
  await h.inspectSceneCard(veiler.code,false,field);assert.match(info.innerHTML,/>5000</);
  h.S.cards.clear();h.override('api',()=>pending.promise);const work=h.inspectSceneCard(veiler.code,false,veiler);
  assert.match(info.innerHTML,/效果遮蔽者/);assert.match(info.innerHTML,/正在读取卡片详情/);assert.doesNotMatch(info.innerHTML,/5000|完整卡文/);
  pending.resolve(copy(veiler));await work;assert.doesNotMatch(info.innerHTML,/5000/);assert.match(info.innerHTML,/ATK[^<]*<span[^>]*>0</);
});
