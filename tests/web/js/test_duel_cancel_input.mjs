/** Native cancel input is separate from card activation and inspection. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

function field(options={}) {
  const h=harness(options);
  h.scene.update(snapshot({hand:1}));h.tick();
  const record=h.objects(object=>object.userData.kind==='card' && object.userData.record.zone==='hand')[0].userData.record;
  return {h,record,point:h.point(record.group.position.toArray())};
}

test('canvas Escape forwards one native cancel and clears the appealed card',()=>{
  const canceled=[],{h,record,point}=field({onCancel:ui=>canceled.push(ui)});
  try {
    h.scene.canvas.dispatch('click',point);
    assert.equal(record.active,true);assert.equal(record.appealed,true);
    assert.equal(h.scene.canvas.dispatch('keydown',{key:'Escape',target:h.scene.canvas}),true);
    assert.equal(canceled.length,1);assert.equal(canceled[0].source,'keyboard');
    assert.equal(record.active,false);assert.equal(record.appealed,false);
    assert.equal(h.callbacks.background.length,0);
    assert.equal(h.callbacks.card.length,1,'cancel never activates a card');
  } finally {h.scene.dispose();}
});

test('right context input preserves inspection and forwards one cancel without activation',()=>{
  const canceled=[],{h,record,point}=field({onCancel:ui=>canceled.push(ui)});
  try {
    record.active=true;record.appealed=true;
    assert.equal(h.scene.canvas.dispatch('contextmenu',{...point,button:2}),true);
    assert.equal(h.callbacks.context.length,1);
    assert.equal(h.callbacks.context[0][0].code,record.card.code);
    assert.equal(canceled.length,1);assert.equal(canceled[0].button,2);
    assert.equal(canceled[0].source,'pointer');
    assert.equal(canceled[0],h.callbacks.context[0][2]);
    assert.equal(record.active,false);assert.equal(record.appealed,false);
    assert.equal(h.callbacks.card.length,0);
    assert.equal(h.callbacks.background.length,0);
  } finally {h.scene.dispose();}
});

test('Escape retains the background fallback when no native cancel callback is supplied',()=>{
  const {h,record,point}=field();
  try {
    h.scene.canvas.dispatch('click',point);
    assert.equal(h.scene.canvas.dispatch('keydown',{key:'Escape'}),true);
    assert.equal(h.callbacks.background.length,1);
    assert.equal(h.callbacks.background[0][0].source,'keyboard');
    assert.equal(record.active,false);assert.equal(record.appealed,false);
    h.scene.canvas.dispatch('contextmenu',{...point,button:2});
    assert.equal(h.callbacks.context.length,1);
    assert.equal(h.callbacks.background.length,1,'legacy context input does not become a background click');
  } finally {h.scene.dispose();}
});

test('modified keyboard commands and text controls keep their input without canceling or activating',()=>{
  const canceled=[],{h}=field({onCancel:ui=>canceled.push(ui)});
  try {
    for(const modifier of ['ctrlKey','metaKey','altKey'])for(const key of ['Escape','Enter','ArrowRight'])
      assert.equal(h.scene.canvas.dispatch('keydown',{key,[modifier]:true,target:h.scene.canvas}),false);
    for(const target of [{tagName:'INPUT'},{tagName:'TEXTAREA'},{isContentEditable:true}])
      for(const key of ['Escape','Enter','ArrowRight'])
        assert.equal(h.scene.canvas.dispatch('keydown',{key,target}),false);
    assert.equal(canceled.length,0);
    assert.equal(h.callbacks.card.length,0);
    assert.equal(h.callbacks.background.length,0);
    assert.equal(h.callbacks.hover.length,0);
  } finally {h.scene.dispose();}
});
