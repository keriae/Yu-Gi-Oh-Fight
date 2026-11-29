/** Native action IDs restart at zero for every prompt; DOM events can lag it. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,settleDuelUI} from './helpers/client-harness.mjs';

function fixture(){
  const h=harness(),calls=[];
  humanDuel(h,{kind:13,actions:[{id:'0',kind:'yes',label:'是'},{id:'1',kind:'no',label:'否'}]});
  h.override('api',async(path,_method,body)=>{
    calls.push({path,body:copy(body)});
    return {...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:null};
  });
  h.override('layoutCurrentDuelPopup',()=>{});
  return {h,calls};
}

test('an old native action button cannot answer the next prompt that reuses its action ID',async()=>{
  const {h,calls}=fixture(),old=h.node('old-action');old.dataset.actionId='0';
  h.queryLists.set('[data-action-id]',[old]);h.bindDuelActions();
  const queued=old.onclick;
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'next-native-prompt'}});
  await queued({detail:1});await settleDuelUI();
  assert.deepEqual(calls,[]);assert.equal(h.S.duel.prompt.id,'next-native-prompt');
});

test('old confirmation, cancellation and reset controls cannot act on a newly selected prompt',async()=>{
  for(const control of ['[data-submit-actions]','[data-cancel-actions]','[data-reset-actions]']){
    const {h,calls}=fixture();h.S.duel.prompt={...h.S.duel.prompt,kind:15,cancelable:true,min:0,max:2,
      actions:[{id:'0',kind:'select',card:{code:89631139}},{id:'1',kind:'select',card:{code:46986414}}]};
    h.bindDuelActions();
    h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'next-native-prompt'}});
    h.S.choices=['0'];await h.node(control).click();await settleDuelUI();
    assert.deepEqual(calls,[],control);assert.deepEqual(copy(h.S.choices),['0'],control);
  }
});

test('an old Finish button cannot release a newer native card confirmation',async()=>{
  const {h}=fixture();h.S.duelConfirmEvent={id:10,type:'confirm',cards:[]};
  h.bindDuelActions();const next={id:11,type:'confirm',cards:[]};h.S.duelConfirmEvent=next;
  await h.node('[data-finish-confirmation]').click();assert.equal(h.S.duelConfirmEvent,next);
});

test('Finish remains valid for its own confirmation when the engine advances its pending prompt',async()=>{
  const {h}=fixture();h.S.duelConfirmEvent={id:10,type:'confirm',cards:[]};h.bindDuelActions();
  h.S.duel.prompt.id='next-native-prompt';await h.node('[data-finish-confirmation]').click();
  assert.equal(h.S.duelConfirmEvent,null);
});

test('a current native action still submits, and reopening the same prompt under another room epoch invalidates it',async()=>{
  for(const replaced of [false,true]){
    const {h,calls}=fixture(),button=h.node('bound-action');button.dataset.actionId='0';
    h.queryLists.set('[data-action-id]',[button]);h.bindDuelActions();
    if(replaced)h.S.duelEpoch++;
    await button.click();await settleDuelUI();
    assert.equal(calls.length,replaced?0:1);
    if(!replaced)assert.deepEqual(calls[0].body,{prompt_id:'human-p1',action_ids:['0']});
  }
});

test('an obsolete announcement form suppresses browser submission without changing the current prompt',async()=>{
  const {h,calls}=fixture();h.bindDuelActions();h.S.duel.prompt.id='next-native-prompt';let prevented=false;
  await h.node('[data-announce-search]').dispatch('submit',{preventDefault(){prevented=true;}});
  assert.equal(prevented,true);assert.deepEqual(calls,[]);assert.equal(h.S.duel.prompt.id,'next-native-prompt');
});
