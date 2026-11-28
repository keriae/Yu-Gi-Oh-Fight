/** Exercise the shipping controls for exact/up-to selection and the core's
 * incremental material responses; readonly materials never become actions. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,settleDuelUI,nativeCard} from './helpers/client-harness.mjs';

const cards=(count=3)=>Array.from({length:count},(_,sequence)=>({id:String(sequence),kind:'select',label:`素材 ${sequence}`,card:nativeCard(0,2,sequence)}));
const button=(markup,id)=>markup.match(new RegExp(`<button\\b[^>]*data-action-id="${id}"[^>]*>`))?.[0]||'';

function captureResponses(h) {
  const requests=[];
  h.override('api',async(_path,_method,body)=>{
    requests.push(copy(body));
    return {...copy(h.S.duel),revision:2,prompt:null};
  });
  return requests;
}

test('up-to selection can confirm zero, a partial count or the maximum without canceling',async()=>{
  for(const count of [0,1,2]) {
    const h=harness();humanDuel(h,{kind:15,min:0,max:2,cancelable:true,title:'请选择卡片',actions:[...cards(),{id:'cancel',kind:'cancel',label:'取消'}]});
    const requests=captureResponses(h);
    assert.match(h.actionPanel(),/最多选择 2 张/);
    for(let index=0;index<count;index++)h.chooseDuelAction(String(index),{source:'keyboard',inspect:false});
    assert.equal(requests.length,0,'popup selection remains reviewable until confirmation');
    assert.deepEqual(copy(h.S.choices),Array.from({length:count},(_,index)=>String(index)));
    h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:Array.from({length:count},(_,index)=>String(index))}]);
  }
  const h=harness();humanDuel(h,{kind:15,min:0,max:2,cancelable:true,actions:[...cards(),{id:'cancel',kind:'cancel',label:'取消'}]});
  const requests=captureResponses(h);h.bindDuelActions();
  h.node('[data-skip-duel-action]').dataset.skipDuelAction='cancel';
  await h.node('[data-skip-duel-action]').click();await settleDuelUI();
  assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['cancel']}],'cancel retains the core sentinel rather than an empty confirmed selection');
});

test('exact selections remain unconfirmable below the count and full selections dim other candidates',async()=>{
  const h=harness();humanDuel(h,{kind:15,min:2,max:2,title:'选择素材',actions:cards()});
  const requests=captureResponses(h);
  assert.match(h.actionPanel(),/恰好选择 2 张/);
  h.chooseDuelAction('0',{source:'keyboard',inspect:false});
  assert.match(h.actionPanel(),/data-submit-actions[^>]*disabled/);
  h.confirmDuelActions();await settleDuelUI();assert.equal(requests.length,0);
  h.chooseDuelAction('1',{source:'keyboard',inspect:false});
  assert.match(button(h.actionPanel(),'2'),/aria-disabled="true"|\bdisabled\b/);
  assert.doesNotMatch(button(h.actionPanel(),'0'),/aria-disabled="true"|\bdisabled\b/,'selected materials remain removable');
  h.chooseDuelAction('2',{source:'keyboard',inspect:false});assert.deepEqual(copy(h.S.choices),['0','1']);
  h.chooseDuelAction('0',{source:'keyboard',inspect:false});
  assert.deepEqual(copy(h.S.choices),['1']);
  assert.doesNotMatch(button(h.actionPanel(),'2'),/aria-disabled="true"|\bdisabled\b/,'removing a material reopens the remaining choices');
  h.chooseDuelAction('2',{source:'keyboard',inspect:false});
  h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['1','2']}]);
});

test('mandatory sum materials are visibly selected readonly cards and never enter the response',async()=>{
  const h=harness(),mandatory={...nativeCard(0,2,0),name:'必选素材',values:[2,0]},optional={id:'optional',kind:'select',label:'可选素材',card:{...nativeCard(0,2,1),name:'可选素材'},values:[3,0]};
  humanDuel(h,{kind:23,min:1,max:1,target:5,exact:true,title:'选择素材',mandatory:[mandatory],actions:[optional]});
  const requests=captureResponses(h),html=h.actionPanel(),locked=html.match(/<button\b[^>]*data-mandatory-material[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.ok(locked,'the core mandatory card is present in the popup');
  assert.match(locked,/必选素材/);assert.match(locked,/\bselected\b/);
  assert.doesNotMatch(locked,/data-action-id/,'readonly materials do not own core response IDs');
  assert.match(html,/已选 1 张/);
  h.chooseDuelAction('mandatory-0',{source:'keyboard',inspect:false});assert.deepEqual(copy(h.S.choices),[]);
  h.chooseDuelAction('optional',{source:'keyboard',inspect:false});
  assert.match(h.actionPanel(),/已选 2 张/);assert.equal(requests.length,0);
  h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['optional']}]);
});

test('iterative completion submits finish only without a pending material; pending confirmation selects that material',async()=>{
  for(const pending of [false,true]) {
    const h=harness(),candidate=cards(1)[0];humanDuel(h,{kind:26,min:1,max:1,overall_min:1,overall_max:3,finishable:true,title:'选择融合素材',
      actions:[{...cards(2)[1],id:'prior',selected:true},candidate,{id:'finish',kind:'cancel',label:'完成选择'}]});
    const requests=captureResponses(h);
    if(pending)h.chooseDuelAction(candidate.id,{source:'keyboard',inspect:false});
    assert.match(h.actionPanel(),new RegExp(`已选 ${pending?2:1} 张`));
    h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:[pending?candidate.id:'finish']}]);
  }
});

test('finishable material prompts do not offer cancellation when the core only permits finishing',async()=>{
  const h=harness();humanDuel(h,{kind:26,min:1,max:1,overall_min:1,overall_max:3,cancelable:true,can_cancel:false,finishable:true,
    actions:[{...cards(1)[0],selected:true},{id:'finish',kind:'cancel',label:'完成选择'}]});
  const requests=captureResponses(h),html=h.actionPanel();
  assert.match(html,/data-submit-actions[^>]*>完成选择</);
  assert.doesNotMatch(html,/data-skip-duel-action|data-cancel-actions|>取消<|>不可取消</,'the aggregate cancelable flag must not turn finish into cancel');
  h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['finish']}]);
});

test('single-card dimming permits replacing a choice without immediately submitting it',async()=>{
  const h=harness();humanDuel(h,{kind:15,min:1,max:1,actions:cards(2)});
  const requests=captureResponses(h);
  h.chooseDuelAction('0',{source:'keyboard',inspect:false});
  assert.match(button(h.actionPanel(),'1'),/data-selection-dimmed="true"/);
  assert.doesNotMatch(button(h.actionPanel(),'1'),/aria-disabled="true"|\bdisabled\b/);
  h.chooseDuelAction('1',{source:'keyboard',inspect:false});
  assert.deepEqual(copy(h.S.choices),['1']);assert.equal(requests.length,0);
  h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['1']}]);
});

test('iterative role limits do not become an overall one-card instruction after earlier materials were selected',()=>{
  const h=harness();humanDuel(h,{kind:26,min:1,max:1,overall_min:1,overall_max:1,finishable:false,title:'请选择要作为同调素材的卡',
    actions:[...cards(2).map(action=>({...action,selected:true})),cards(3)[2]]});
  const html=h.actionPanel();
  assert.match(html,/请选择要作为同调素材的卡/);
  assert.match(html,/逐张选择素材 · 已选 2 张/);
  assert.doesNotMatch(html,/恰好选择 1 张|最多选择 1 张|至少选择 1 张/);
  h.chooseDuelAction('2',{source:'keyboard',inspect:false});
  assert.match(h.actionPanel(),/逐张选择素材 · 已选 3 张/);
  assert.deepEqual([h.S.duel.prompt.overall_min,h.S.duel.prompt.overall_max],[1,1]);
});
