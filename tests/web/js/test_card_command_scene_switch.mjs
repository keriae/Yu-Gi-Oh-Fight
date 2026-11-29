/** Bridge real hand raycasts into the shipping application command handler.
 * A card with no legal response still replaces the appealed card and menu. */
import test from 'node:test';
import {assert,copy,harness as clientHarness,humanDuel} from './helpers/client-harness.mjs';
import {harness as sceneHarness,snapshot} from './helpers/duel-scene-harness.mjs';

test('hand raycasts replace the prior command menu through an inactive card and then another legal card',async()=>{
  for(const sceneId of ['classic','light-court']) {
    const client=clientHarness();client.override('updateActionPanel',client.updateActionPanel);
    const state=snapshot({hand:3,animations:true});
    state.scene_id=sceneId;state.scene_enabled=sceneId!=='classic';state.revision=1;
    state.players[0].zones.hand.forEach((card,sequence)=>Object.assign(card,{player:0,code:[89631139,38517737,97268402][sequence]}));
    const [first,inactive,last]=state.players[0].zones.hand,
      command=(id,kind,card)=>({id,kind,label:kind,card:{...card}}),
      actions=[command('first-summon','summon',first),command('first-set','set',first),command('last-effect','activate',last)];
    humanDuel(client,{actions});
    state.id=client.S.duel.id;state.prompt=copy(client.S.duel.prompt);
    client.S.duel={...copy(client.S.duel),...copy(state)};
    const scene=sceneHarness({playerId:'A',width:1280,height:803});
    try {
      scene.scene.update(state);for(const request of scene.requests)request.finish();scene.tick(1000);
      const records=scene.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand')
        .map(object=>object.userData.record).sort((a,b)=>a.card.sequence-b.card.sequence);
      const click=async sequence=>{
        const before=scene.callbacks.card.length;
        scene.scene.canvas.dispatch('click',scene.point(records[sequence].group.position.toArray()));
        assert.equal(scene.callbacks.card.length,before+1,`${sceneId}: raycast emits exactly one card callback`);
        const [card,zone,ui]=scene.callbacks.card.at(-1);
        assert.equal(card.sequence,sequence,`${sceneId}: the callback belongs to the clicked physical card`);
        assert.equal(zone.sequence,sequence);assert.equal(zone.location,2);
        await client.selectSceneCard(card,zone,ui);
        scene.tick(200);
      };
      await click(0);
      assert.equal(records[0].appealed,true);
      assert.deepEqual(copy(client.S.contextActions),['first-summon','first-set']);
      assert.match(client.actionPanel(),/data-action-id="first-summon"/);
      assert.equal(client.node('#action-panel').hidden,false);

      await click(1);
      assert.equal(records[1].card.code,inactive.code);assert.equal(records[1].appealed,true);
      assert.equal(records[0].appealed,false,'the scene lowers the previously clicked card');
      assert.deepEqual(copy(scene.callbacks.card.at(-1)[1].actions),[],'the new physical card has no summon or effect response');
      assert.equal(client.S.contextActions,null);assert.equal(client.S.contextRef,null);
      assert.equal(client.S.actionOpen,false);assert.equal(client.node('#action-panel').hidden,true);

      await click(2);
      assert.equal(records[2].appealed,true);assert.equal(records[1].appealed,false);
      assert.deepEqual(copy(client.S.contextActions),['last-effect']);
      assert.equal(client.S.contextRef.sequence,2);assert.equal(client.S.contextRef.location,2);
      assert.equal(client.node('#action-panel').hidden,false);
      assert.match(client.actionPanel(),/data-action-id="last-effect"/);
      assert.doesNotMatch(client.actionPanel(),/data-action-id="first-(?:summon|set)"/);
    }finally{scene.scene.dispose();}
  }
});
