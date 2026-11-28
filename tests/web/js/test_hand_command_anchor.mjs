import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutDuelPopup} from '../../../clients/web/duel-ui.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

test('clicked hand commands use one stable anchor throughout the actual card lift',()=>{
  for(const viewer of [0,1])for(const sceneId of ['classic','light-court']) {
    const h=harness({playerId:viewer?'B':'A',width:1280,height:803,
      rect:{width:4072,height:2550}}),state=snapshot({viewer,hand:3,animations:true});
    state.scene_id=sceneId;state.scene_enabled=sceneId!=='classic';
    if(viewer)state.players[1].zones.hand=state.players[0].zones.hand.map(card=>({...card}));
    try {
      h.scene.update(state);h.tick(1000);
      const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand'&&
        object.userData.record.card.player===viewer&&object.userData.record.card.sequence===0)[0].userData.record,
        ref={player:viewer,location:2,sequence:0},before=h.scene.project(ref);
      h.scene.canvas.dispatch('click',h.point(record.group.position.toArray()));
      assert.equal(record.appealed,true,'a real raycast selects the hand card');
      const clicked=h.callbacks.card.at(-1)[2],anchor=h.scene.project(ref);
      assert.ok(anchor.anchorY<before.anchorY,'the command anchor already includes the pending lift');
      assert.equal(clicked.anchorX,anchor.anchorX);assert.equal(clicked.anchorY,anchor.anchorY);
      const actions=[{id:'summon',kind:'summon',card:ref},{id:'set',kind:'set',card:ref}],
        buttons=actions.map(action=>({dataset:{actionId:action.id,nativeCommand:action.kind}})),
        panel={dataset:{mode:'context'},style:{setProperty(){}},querySelector:()=>null,
          querySelectorAll:selector=>selector==='.native-card-command'?buttons:[]},
        layout=layoutDuelPopup(panel,h.host,{anchor,contextRef:ref,player:viewer,mode:'context',
          prompt:{id:'idle',kind:11,actions},scene:sceneId});
      for(let frame=0;frame<10;frame++) {
        h.tick(100);
        const current=h.scene.project(ref);
        assert.ok(Math.abs(current.anchorX-anchor.anchorX)<1e-8);
        assert.ok(Math.abs(current.anchorY-anchor.anchorY)<1e-8);
        assert.ok(layout.bottom<=current.bounds.top,'the stationary commands never cover the lifting card');
      }
      assert.ok(Math.abs((layout.left+layout.right)/2-anchor.anchorX)<1e-8,
        'the command row stays centred on the selected card');
      const settled=h.point(record.group.position.toArray());
      assert.ok(Math.abs(settled.clientY-(h.rect.top+clicked.anchorY/803*h.rect.height))<.01,
        'the click callback projected the final rendered centre');
    } finally {h.scene.dispose();}
  }
});
