/** User-visible constraints distinguish one core response from role-specific
 * material substeps, and include materials already required by the core. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeDuelPickerItems,nativeDuelSelectionSummary,nativeDuelSelectionStatus} from '../../../clients/web/duel-ui.js';

const actions=Array.from({length:5},(_,sequence)=>({id:String(sequence),kind:'select',card:{player:0,location:2,sequence,code:89631139,name:'青眼白龙'}}));

test('selection requirements distinguish exact, optional maximum and bounded ranges',()=>{
  for(const [min,max,requirement] of [[2,2,'恰好选择 2 张'],[0,3,'最多选择 3 张'],[1,3,'选择 1–3 张']]) {
    const prompt={kind:15,min,max,actions},summary=nativeDuelSelectionSummary(prompt,['0']);
    assert.equal(summary.requirement,requirement);
    assert.equal(summary.progress,'已选 1 张');
    assert.equal(nativeDuelSelectionStatus(prompt,['0']).valid,min<=1);
  }
});

test('iterative material progress counts prior and pending cards without treating raw limits as a total recipe',()=>{
  const prompt={kind:26,min:1,max:1,overall_min:2,overall_max:4,finishable:false,
    actions:[{...actions[0],selected:true},{...actions[1],selected:true},actions[2],actions[3]]};
  const summary=nativeDuelSelectionSummary(prompt,['2']);
  assert.equal(summary.requirement,'逐张选择素材');
  assert.equal(summary.progress,'已选 3 张');
  assert.doesNotMatch(summary.requirement,/恰好选择 1/,'the one-card response is not the total fusion constraint');
  assert.equal(nativeDuelSelectionSummary({...prompt,overall_min:3,overall_max:3},[]).requirement,'逐张选择素材');
  assert.equal(nativeDuelSelectionSummary({...prompt,overall_min:0},[]).requirement,'逐张选择素材');
  assert.match(nativeDuelSelectionSummary({...prompt,finishable:true},[]).detail,/可完成/);
  assert.deepEqual([prompt.overall_min,prompt.overall_max],[2,4],'raw protocol limits remain available without reinterpretation');
});

test('a one-card role substep may retain two prior materials and never claims a one-card overall recipe',()=>{
  const prompt={kind:26,min:1,max:1,overall_min:1,overall_max:1,finishable:false,
    actions:[{...actions[0],selected:true},{...actions[1],selected:true},actions[2]]};
  const summary=nativeDuelSelectionSummary(prompt,[]);
  assert.equal(summary.progress,'已选 2 张');
  assert.equal(summary.requirement,'逐张选择素材');
  assert.doesNotMatch(summary.requirement,/恰好|最多|至少|1 张/);
  assert.equal(nativeDuelSelectionSummary(prompt,['2']).progress,'已选 3 张');
  assert.equal(nativeDuelSelectionSummary(prompt,['2']).detail,'每次选择一张素材');
});

test('sum feedback includes locked materials and preserves alternative native values',()=>{
  const mandatory={...actions[0].card,values:[2,4]},optional=[
    {...actions[1],id:'optional',values:[4,0]},
    {...actions[2],id:'other',values:[1,0]},
  ],prompt={kind:23,min:1,max:2,target:8,exact:true,mandatory:[mandatory],actions:optional};
  const initial=nativeDuelSelectionSummary(prompt,[]),selected=nativeDuelSelectionSummary(prompt,['optional']);
  assert.equal(initial.progress,'已选 1 张');
  assert.equal(selected.progress,'已选 2 张');
  assert.equal(selected.detail,'素材总值 6–8 / 8');
  assert.equal(nativeDuelSelectionStatus(prompt,['optional']).valid,true,'one optional response combines with the locked material');
  assert.equal(nativeDuelSelectionStatus(prompt,['other']).valid,false);
});

test('mandatory materials precede optional picker items as a locked selected group without response IDs',()=>{
  const mandatory={...actions[0].card,values:[2,0]},prompt={kind:23,min:1,max:1,target:5,exact:true,mandatory:[mandatory],actions:[{...actions[1],values:[3,0]}]};
  const items=nativeDuelPickerItems(prompt,{selectedIds:[]});
  assert.equal(items.length,2);
  assert.equal(items[0].mandatory,true);assert.equal(items[0].selected,true);
  assert.equal(items[0].action.id,undefined,'the locked item has no protocol response ID');
  assert.deepEqual(items[0].action.card,mandatory);
  assert.equal(items[1].mandatory,false);assert.equal(items[1].selected,false);
  assert.equal(items[1].groupStart,true);assert.notEqual(items[1].group,items[0].group);
});
