/** FightDuelMenu keeps its live attached-effects list and selected card. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,duelOverlayDOM,deferred,settleDuelUI} from './helpers/client-harness.mjs';

function fixture() {
  const h=harness(),ui=duelOverlayDOM(h),buttons=[1,2,3].map((code,index)=>{
    const button=h.node(`effect-${code}`);button.dataset.effectIndex=String(index);button.dataset.effectCode=String(code);return button;
  });
  humanDuel(h,{actions:[]});
  h.S.duel.attached_effects=[{code:1,owner:1},{code:2,owner:2}];
  for(const code of [1,2,3])h.S.cards.set(code,{code,name:`效果卡 ${code}`,desc:`效果卡 ${code} 的说明`,type:1,atk:1000,def:1000});
  h.queryLists.set('[data-effect-index]',buttons);h.queryLists.set('[data-effect-code]',buttons);
  h.override('applyClientResourceSettings',()=>{});
  const update=async effects=>{
    h.applyState({...copy(h.S.duel),revision:h.S.duel.revision+1,attached_effects:effects});
    await settleDuelUI();
  };
  return {h,ui,buttons,update};
}

test('an open effects list updates added, removed and owner-changed effects while retaining selection and scroll',async()=>{
  const {h,ui,buttons,update}=fixture();await h.context.openDuelEffects();
  const modal=ui.root.firstChild,view=ui.root.duelEffectsInspection,list=h.node('.native-effects-list'),reader=h.node('.native-effect-reader');
  buttons[1].onclick();assert.equal(view.selectedCode,2);assert.match(reader.innerHTML,/效果卡 2 的说明/);
  list.scrollTop=74;reader.scrollTop=55;
  await update([{code:2,owner:1},{code:3,owner:3}]);
  assert.equal(ui.root.firstChild,modal);assert.equal(ui.root.duelEffectsInspection,view);
  assert.equal(view.selectedCode,2);assert.equal(list.scrollTop,74);assert.equal(reader.scrollTop,55);
  assert.match(list.innerHTML,/效果卡 2<\/strong><small>我方/);assert.match(list.innerHTML,/效果卡 3<\/strong><small>双方/);
  assert.doesNotMatch(list.innerHTML,/效果卡 1/);
  await update([{code:3,owner:2}]);
  assert.equal(view.selectedCode,3);assert.equal(reader.scrollTop,0);assert.match(reader.innerHTML,/效果卡 3 的说明/);
  await update([]);
  assert.equal(view.selectedCode,undefined);assert.match(list.innerHTML,/暂无附加效果/);
  assert.doesNotMatch(reader.innerHTML,/效果卡/);
});

test('the effects control toggles its current window and restores its normal HUD state on close',async()=>{
  const {h,ui}=fixture(),control=h.node('[data-duel-effects]');
  await h.context.openDuelEffects();assert.ok(ui.root.firstChild);assert.equal(control.classList.contains('latched'),true);
  assert.equal(control['aria-pressed'],'true');
  await h.context.openDuelEffects();
  assert.equal(ui.root.firstChild,null);assert.equal(ui.root.duelEffectsInspection,null);
  assert.equal(h.node('#app').inert,false);assert.equal(control.classList.contains('latched'),false);
  assert.equal(control['aria-pressed'],'false');
});

test('a loading effects window opens the current effect set instead of its earlier snapshot',async()=>{
  const {h,ui,update}=fixture(),pending=deferred();h.S.cards.delete(1);
  h.override('api',path=>{assert.equal(path,'/api/cards/1');return pending.promise;});
  const opening=h.context.openDuelEffects();
  await update([{code:2,owner:3}]);
  pending.resolve({code:1,name:'过期效果卡',type:1,desc:'过期说明'});await opening;
  assert.match(ui.root.innerHTML,/效果卡 2/);assert.match(ui.root.innerHTML,/双方/);
  assert.doesNotMatch(ui.root.innerHTML,/过期效果卡/);
});

test('a late refresh cannot restore an expired effect after a newer list has already loaded',async()=>{
  const {h,ui,update}=fixture(),pending=deferred();await h.context.openDuelEffects();h.S.cards.delete(3);
  h.override('api',path=>{assert.equal(path,'/api/cards/3');return pending.promise;});
  await update([{code:3,owner:1}]);
  await update([{code:2,owner:3}]);
  pending.resolve({code:3,name:'过期效果卡',type:1,desc:'过期说明'});await settleDuelUI();
  assert.deepEqual(copy(ui.root.duelEffectsInspection.effects),[{code:2,owner:3}]);
  assert.match(h.node('.native-effects-list').innerHTML,/效果卡 2/);
  assert.doesNotMatch(h.node('.native-effects-list').innerHTML,/过期效果卡/);
});

test('a canceled opener and an old room epoch cannot reopen a later modal',async()=>{
  for(const change of ['cancel','epoch']) {
    const {h,ui}=fixture(),pending=deferred();h.S.cards.delete(1);
    h.override('api',()=>pending.promise);const opening=h.context.openDuelEffects();
    if(change==='cancel')h.closeModal();else h.S.duelEpoch++;
    pending.resolve({code:1,name:'旧效果',type:1,desc:'旧说明'});await opening;
    assert.equal(ui.root.firstChild,null);assert.equal(ui.root.duelEffectsInspection,undefined);
  }
});

test('a card-language change during opening cannot publish the earlier translation to the card cache',async()=>{
  const {h,ui}=fixture(),pending=deferred();h.S.cards.delete(1);let oldRequest=true;
  h.override('api',path=>{
    if(oldRequest){oldRequest=false;return pending.promise;}
    const code=Number(path.split('/').at(-1));return Promise.resolve({code,name:`English effect ${code}`,type:1,desc:'English text'});
  });
  const opening=h.context.openDuelEffects();
  h.S.preferences={client_settings:{CardLanguage:'en-US'}};h.S.cards.clear();
  pending.resolve({code:1,name:'旧语言卡名',type:1,desc:'旧语言说明'});await opening;
  assert.match(ui.root.innerHTML,/English effect 1/);assert.match(ui.root.innerHTML,/English effect 2/);
  assert.doesNotMatch(ui.root.innerHTML,/旧语言/);assert.equal(h.S.cards.get(1).name,'English effect 1');
});

test('detached effect rows cannot change the selected card after their list refreshes or closes',async()=>{
  const {h,ui,buttons,update}=fixture();await h.context.openDuelEffects();
  const queued=buttons[0].onclick;buttons[1].onclick();
  await update([{code:2,owner:1}]);queued();
  assert.equal(ui.root.duelEffectsInspection.selectedCode,2);
  const queuedCurrent=buttons[1].onclick;h.context.modal('新窗口','保持新窗口');
  const reader=h.node('.native-effect-reader').innerHTML;queuedCurrent();
  assert.match(ui.root.innerHTML,/保持新窗口/);assert.equal(h.node('.native-effect-reader').innerHTML,reader);
});
