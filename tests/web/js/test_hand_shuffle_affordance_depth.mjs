import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from '../../../clients/web/lib/three/three.module.min.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

test('hand availability stays behind the actual displayed face throughout known and unknown shuffles',()=>{
  for(const owner of [0,1])for(const viewer of [0,1])for(const known of [false,true])for(const kind of ['activate','summon']) {
    const h=harness({playerId:'observer'}),base=snapshot({hand:0,viewer,animations:true});
    base.players[owner].zones.hand=[{code:known?89631139:0,location:2,sequence:0,position:known?5:10}];
    base.prompt={id:'keep-legal-hand-command',kind:11,actions:[{id:'command',kind,card:{player:owner,location:2,sequence:0}}]};
    try {
      h.scene.update(base);h.tick(1000);
      const record=h.objects(object=>object.userData.kind==='card')[0].userData.record;
      h.scene.update({...base,events:[{id:1,type:'shuffle_hand',player:owner,count:1}]});
      let previous=0;
      for(const elapsed of [0,25,75,140,150,225,300]) {
        h.tick(elapsed-previous);previous=elapsed;record.group.updateMatrixWorld(true);
        const normal=new Vector3(0,1,0).applyQuaternion(record.group.quaternion),
          view=h.scene.camera.position.clone().sub(record.group.position),
          front=normal.dot(view)>0,face=front?record.face:record.reverse,
          depth=(y,z)=>(new Vector3(0,y,z).applyMatrix4(record.group.matrixWorld).project(h.scene.camera).z+1)*.5*16777215,
          context=`owner${owner}/viewer${viewer}/${known?'known':'unknown'}/${kind}/${elapsed}ms`;
        for(const layer of [record.highlight,record.glow]) {
          assert.equal(layer.visible,true,`${context}: commands remain visible`);
          assert.equal(layer.material.depthTest,true);assert.equal(layer.material.depthWrite,false);
          assert.ok(front?layer.position.y<0:layer.position.y>0,`${context}: feedback follows the actual rendered side`);
          for(const z of [-4,-2,0,2,4])assert.ok(depth(layer.position.y,z)-depth(face.position.y,z)>8,
            `${context}: availability must not tear through its displayed card surface`);
        }
        if(known&&elapsed===150)assert.equal(front,false,'the known hand actually displays its back at the gathered centre');
      }
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  }
});
