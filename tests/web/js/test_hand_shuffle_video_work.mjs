/** Native shuffle owns its face while expensive Web video compositing waits. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const A=89631139,B=14558127;
for(const drawn of [false,true])test(`${drawn?'DRAW history':'existing hand'} resumes its dynamic face after the native shuffle without composing unused video frames`,()=>{
  let composites=0;const videos=[];
  const h=harness({onElement(node){
    if(node.tag==='video'){node.readyState=2;node.currentTime=0;node.videoWidth=node.videoHeight=512;node.play=()=>Promise.resolve();videos.push(node);}
    if(node.tag==='canvas'){
      const context=node.getContext();
      node.getContext=()=>({...context,drawImage(...args){if(node.width===512&&node.height===745)composites++;context.drawImage(...args);}});
    }
  }}),base=snapshot({hand:1,animations:true});
  base.revision=1;base.video_card=true;base.dynamic_cards=[A];
  base.players[0].zones.hand[0].code=drawn?B:A;
  try {
    h.scene.update(base);for(const request of h.requests)request.finish();h.tick(1000);
    const next=structuredClone(base);next.revision=2;
    if(drawn){
      next.players[0].zones.hand.push({...next.players[0].zones.hand[0],code:A,sequence:1});
      next.players[0].zones.deck.length--;
      next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:A}]},
        {id:2,type:'shuffle_hand',player:0,count:2}];
    } else next.events=[{id:1,type:'shuffle_hand',player:0,count:1,cards:next.players[0].zones.hand}];
    h.scene.update(next);for(const request of h.requests)request.finish();h.tick(drawn?700:0);
    const shuffled=h.objects(object=>['card','presentation-card'].includes(object.userData.kind))
      .map(object=>object.userData.record).find(record=>record.shuffle&&record.shuffle.textureCard.code===A);
    assert.ok(shuffled,'the real scene reaches a native shuffle with a dynamic face');
    for(const request of h.requests)request.finish();
    const before=composites;
    for(let frame=0;frame<17;frame++){
      for(const video of videos)video.currentTime+=1/60;
      h.tick(16);
      assert.equal(composites,before,'a shuffle cannot repaint a video texture whose binding is held');
    }
    for(const video of videos)video.currentTime+=1/60;
    h.tick(28);h.tick(1);
    assert.ok(composites>before,'the next visible face catches up to current video time after the shuffle');
    assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});
