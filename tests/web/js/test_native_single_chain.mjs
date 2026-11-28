import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeChainPlaybackDuration,nativeChainResolveSpec} from '../../../clients/web/native-chain-resolve.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const overlays=h=>h.objects(object=>['native-chain-stack','native-chain-resolve'].includes(object.userData.kind));
const spots=h=>h.objects(object=>object.userData.kind==='native-chain-spot');
function fixture(viewer=0) {
  const state=snapshot({hand:0,monster:true,viewer,animations:true});
  state.players[1].zones.monster=[{...state.players[0].zones.monster[0],code:14558127}];
  return state;
}
const link=(state,owner,number=1)=>({number,controller:owner,chain_count:number,
  at:{player:owner,location:4,sequence:0},card:state.players[owner].zones.monster[0]});

// MDPro3 ShowChainStack/ShowChainResolve return for a total of one link.
// AnimationActivate and AddChain still run; ChainSpot only mutes its first SE.
test('a complete single chain retains activation and its field number without fullscreen animation, chain audio or resolve delay',()=>{
  for(const viewer of [0,1])for(const owner of [0,1]) {
    const h=harness(),base=fixture(viewer),entry=link(base,owner);
    try {
      h.scene.update(base);h.tick(1000);
      const next={...structuredClone(base),revision:1,chains:[entry],events:[
        {id:1,type:'chain',...entry},
        {id:2,type:'chain_chained',...entry},
      ]};
      h.scene.update(next);h.tick(0);
      const card=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.player===owner)[0].userData.record;
      assert.ok(card.activation&&!card.activation.negated,'normal card activation still plays');
      assert.equal(card.activation.duration,550);
      assert.equal(h.scene.pendingPublicEventCount,1);
      h.tick(549);assert.equal(h.scene.pendingPublicEventCount,1,'only the native card activation waits');
      h.tick(1);assert.equal(card.activation,null);assert.equal(spots(h).length,1);
      assert.ok(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,
        'MDPro3 keeps the field number even for a single link');
      assert.equal(overlays(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);
      h.scene.update({...next,revision:2,chains:[],events:[...next.events,
        {id:3,type:'chain_resolving',...entry,links:[entry]},
        {id:4,type:'chain_solved',number:1},
        {id:5,type:'chain_end'},
      ]});
      h.tick(0);
      assert.equal(overlays(h).length,0);
      assert.equal(h.scene.pendingPresentationDuration,0,'single resolve adds no director wait');
      assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(spots(h).length,0);
      h.tick(1);assert.equal(spots(h).length,0,'a finished chain cannot recreate its field marker');
      assert.equal(h.callbacks.sound.filter(([name])=>name==='activate').length,1);
      assert.equal(h.callbacks.sound.some(([name])=>name==='chain'||/^SE_DUELCHAIN_|^SE_DUEL_CHAIN_NUMEFF_/.test(name)),false);
    } finally {h.scene.dispose();}
  }
});

test('a two-link chain still resolves its final number one with the native director after the live snapshot empties',()=>{
  const h=harness(),base=fixture(),links=[link(base,0,1),link(base,1,2)].map(entry=>({...entry,chain_count:2}));
  try {
    h.scene.update({...base,chains:links});h.tick(1000);
    const next={...structuredClone(base),revision:1,chains:[],events:[
      {id:1,type:'chain_resolving',...links[1],links},
      {id:2,type:'chain_solved',number:2},
      {id:3,type:'chain_resolving',...links[0],links:[links[0]]},
      {id:4,type:'chain_solved',number:1},
      {id:5,type:'chain_end'},
    ]};
    h.scene.update(next);h.tick(0);
    assert.equal(overlays(h)[0].userData.variant,'DuelChainResolve02');
    h.tick(nativeChainPlaybackDuration(nativeChainResolveSpec(next.events[0]).duration)+.01);
    h.tick(0);
    assert.equal(overlays(h).length,1);
    assert.equal(overlays(h)[0].userData.variant,'DuelChainResolve01','number one is not the same as a single-link chain');
    const finalDuration=nativeChainPlaybackDuration(950);
    assert.ok(h.scene.pendingPresentationDuration>finalDuration-1);
    h.tick(finalDuration-1);assert.equal(overlays(h).length,1);
    h.tick(1.01);h.tick(0);
    assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(overlays(h).length,0);assert.equal(spots(h).length,0);
  } finally {h.scene.dispose();}
});

test('single-link resolution skips fullscreen animation while retaining a real effect negation exactly once',()=>{
  const h=harness(),base=fixture(),entry=link(base,0);
  base.players[0].zones.monster[0].status=1;
  try {
    h.scene.update({...base,chains:[entry]});h.tick(1000);
    const next={...structuredClone(base),revision:1,chains:[],events:[
      {id:1,type:'chain_resolving',...entry,links:[entry],resolving_negation:true,
        card_changed:false,activation_negated:false,disabled_in_chain:false,effect_disabled:true},
      {id:2,type:'chain_negated',...entry,native_message:76,repeated:true},
      {id:3,type:'chain_solved',number:1},
      {id:4,type:'chain_end'},
    ]};
    h.scene.update(next);h.tick(0);h.tick(0);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.player===0)[0].userData.record;
    assert.equal(overlays(h).length,0);assert.equal(record.activation?.negated,true);
    assert.equal(record.activation.duration,500);assert.equal(h.scene.pendingPresentationDuration,500);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
    h.tick(499);assert.ok(record.activation);h.tick(1);
    assert.equal(record.activation,null);assert.equal(h.scene.pendingPresentationDuration,0);
    h.tick(0);h.tick(0);h.tick(1);
    assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(spots(h).length,0);assert.equal(overlays(h).length,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
    assert.equal(record.monochrome.value,1,'a genuinely disabled field card remains monochrome');
  } finally {h.scene.dispose();}
});
