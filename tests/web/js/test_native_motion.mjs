import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeMoveSpec,nativeMovementTimelineSpec,nativeHandArrivalPose,nativeSummonSpec,nativeSummonPose,nativeSummonLandingSpec,nativeSummonLayerPose,nativeLandingBounce,nativeActivationPose,nativeConfirmPose,nativeDecktopConfirmSpec,nativeDecktopConfirmPose,nativeDecktopCameraPose,nativeCurvePath,nativePathPoint,nativeAttackOffset,nativeAttackRotation,nativeAttackLinePoints,nativeBattleSpec,nativeLifePointPopupPose} from '../../../clients/web/duel-native-motion.js';
import {NATIVE_SUMMON_LANDING} from '../../../clients/web/assets/mac-duel-effects/summon-landing-data.js';

test('confirmed cards lift in 100ms, remain visible800ms and return in100ms with native local pile axes',()=>{
  assert.deepEqual(nativeConfirmPose('hand',0),{y:0,z:0,reveal:0,duration:1000,visible:true});
  assert.equal(nativeConfirmPose('hand',50).y,1.5);assert.equal(nativeConfirmPose('hand',100).z,3);
  assert.equal(nativeConfirmPose('hand',899).y,2);assert.equal(nativeConfirmPose('hand',950).y,.5);
  assert.equal(nativeConfirmPose('grave',100).z,0);assert.equal(nativeConfirmPose('banished',100).z,0);
  assert.equal(nativeConfirmPose('spell',100).z,3);assert.equal(nativeConfirmPose('hand',1000).visible,false);
});

test('confirmed deck tops use the native two-stage vertical turn instead of the ordinary forward lift',()=>{
  const start=nativeDecktopConfirmPose(0,0);
  assert.deepEqual(start,{y:0,z:0,turnAngle:180,reveal:0,duration:1000,visible:true});
  assert.equal(nativeDecktopConfirmPose(-100).visible,false);
  assert.equal(nativeDecktopConfirmPose(50).y,1.5);
  assert.equal(nativeDecktopConfirmPose(50).turnAngle,45);
  assert.equal(nativeDecktopConfirmPose(100).y,2);
  assert.equal(nativeDecktopConfirmPose(100).turnAngle,0);
  assert.ok(Math.abs(nativeDecktopConfirmPose(150).y-.575)<1e-12);
  assert.ok(Math.abs(nativeDecktopConfirmPose(200).y-.1)<1e-12);
  assert.ok(Math.abs(nativeDecktopConfirmPose(500,2).y-.3)<1e-12,'each later reveal rests .1 above the prior one');
  assert.ok(Math.abs(nativeDecktopConfirmPose(800).y-.1)<1e-12);
  assert.ok(Math.abs(nativeDecktopConfirmPose(850).y-1.525)<1e-12);
  assert.equal(nativeDecktopConfirmPose(850).turnAngle,135);
  assert.equal(nativeDecktopConfirmPose(900).y,2);
  assert.equal(nativeDecktopConfirmPose(950).y,.5);
  assert.deepEqual(nativeDecktopConfirmPose(1000),{y:0,z:0,turnAngle:180,reveal:0,duration:1000,visible:false});
});

test('deck top confirmations hold the camera for count seconds between the native250ms moves',()=>{
  const spec=nativeDecktopConfirmSpec(2);
  assert.equal(spec.duration,2500);assert.equal(spec.interval,1000);assert.equal(spec.cardDuration,1000);
  assert.equal(spec.effectAt,200);assert.equal(spec.effectLifetime,1000);
  assert.equal(spec.effectPrefab,'fxp_card_decide_deck_001');
  assert.equal(nativeDecktopCameraPose(0,0,2).z,0);
  assert.equal(nativeDecktopCameraPose(0,125,2).z,-2.25);
  assert.equal(nativeDecktopCameraPose(0,250,2).z,-3);
  assert.equal(nativeDecktopCameraPose(0,2250,2).z,-3,'return starts after the full two-second hold');
  assert.equal(nativeDecktopCameraPose(0,2375,2).z,-.75);
  assert.equal(nativeDecktopCameraPose(1,250,2).z,6);
  assert.equal(nativeDecktopCameraPose(1,2500,2).z,0);
  assert.equal(nativeDecktopCameraPose(1,2500,2).visible,false);
});

test('native landing shakes propagate by distance with alternating, decaying four/six bounces',()=>{
  assert.equal(nativeSummonLandingSpec({level:5}).shakeLevel,1);assert.equal(nativeSummonLandingSpec({level:7}).shakeLevel,2);
  assert.equal(nativeSummonLandingSpec({level:4},'special').shakeLevel,0);assert.equal(nativeSummonLandingSpec({type:0x4000000,level:3},'special').shakeLevel,2);
  assert.deepEqual(nativeSummonLandingSpec({level:8},'flip'),{duration:200,shakeLevel:0,landing:false});
  assert.deepEqual(nativeSummonLandingSpec({type:0x4000},'special'),{duration:200,shakeLevel:0,landing:false});
  assert.equal(nativeLandingBounce(8.6,100).y,3);assert.equal(nativeLandingBounce(18.6,100).y,0);
  assert.equal(nativeLandingBounce(8.6,200).y,0);assert.equal(nativeLandingBounce(8.6,266.5).y,2.0999999999999996);assert.equal(nativeLandingBounce(8.6,266.5).reverse,true);
  assert.equal(nativeLandingBounce(8.6,200,2).y,5);assert.equal(nativeLandingBounce(8.6,1000,2).y,0);assert.equal(nativeLandingBounce(18.6,0,2).duration,1100);
});

const particleFixture=angularVelocity=>({delay:100,lifetime:2000,rotation:[.25,-.5,1],
  scales:Array.from({length:33},()=>[1,1,1]),colors:Array.from({length:33},()=>[1,1,1,.5]),
  particle_colors:Array.from({length:33},()=>[.2,.4,.6,.8]),
  angular_velocity:Array.from({length:33},(_,index)=>angularVelocity(index/32))});

test('landing rotation integrates linear deceleration through partial sample segments',()=>{
  const speed=[4,-2,1],layer=particleFixture(t=>speed.map(value=>value*(1-t))),time=.813,
    pose=nativeSummonLayerPose(layer,layer.delay+time*1000),angle=time-time*time/4;
  for(let axis=0;axis<3;axis++)assert.ok(Math.abs(pose.rotation[axis]-layer.rotation[axis]-speed[axis]*angle)<1e-12);
  assert.deepEqual(nativeSummonLayerPose(layer,layer.delay-1).rotation,layer.rotation);
  const end=nativeSummonLayerPose(layer,layer.delay+layer.lifetime);
  for(let axis=0;axis<3;axis++)assert.ok(Math.abs(end.rotation[axis]-layer.rotation[axis]-speed[axis])<1e-12);
  assert.deepEqual(pose.particleColor,[.2,.4,.6,.8],'raw particle RGBA remains independent of legacy material colours');
  assert.equal(end.visible,false);
});

test('landing rotation keeps constant velocity until particle lifetime ends',()=>{
  const speed=[2,-1,.75],layer=particleFixture(()=>speed),time=.373,
    pose=nativeSummonLayerPose(layer,layer.delay+time*1000);
  for(let axis=0;axis<3;axis++)assert.ok(Math.abs(pose.rotation[axis]-layer.rotation[axis]-speed[axis]*time)<1e-12);
  assert.deepEqual(nativeSummonLayerPose(layer,layer.delay+layer.lifetime+1000).rotation,
    nativeSummonLayerPose(layer,layer.delay+layer.lifetime).rotation);
});

test('publisher XYZ dot particles accumulate rotation while their angular velocity decelerates to zero',()=>{
  for(const variant of ['Xyz_s1','Xyz_s2'])for(const name of ['ring_dot_small','ring_dot_big']) {
    const layer=NATIVE_SUMMON_LANDING.categories[variant].find(layer=>layer.name===name),
      poses=[0,.25,.5,.75,.99,1].map(t=>nativeSummonLayerPose(layer,layer.delay+layer.lifetime*t));
    assert.equal(layer.angular_velocity[32][2],0);
    for(let index=1;index<poses.length;index++)assert.ok(poses[index].rotation[2]>poses[index-1].rotation[2],`${variant}/${name} must keep accumulated rotation`);
    const displacement=poses.at(-1).rotation[2]-layer.rotation[2],
      quadraticIntegral=layer.angular_velocity[0][2]*layer.lifetime/3000;
    assert.ok(Math.abs(displacement-quadraticIntegral)<.002,'sampled quadratic deceleration should retain its full integrated angle');
  }
});

test('summon moves retain the native normal/strong pivot phases while set cards retain normal movement',()=>{
  assert.equal(nativeSummonSpec('hand','monster',{position:1,level:4}).duration,600);
  assert.equal(nativeSummonSpec('hand','monster',{position:1,level:8}).duration,800);
  assert.equal(nativeSummonSpec('extra','monster',{position:1,type:0x4000000,level:3},{reason:0x800}).high,true);
  assert.equal(nativeSummonSpec('extra','monster',{position:1,type:0x4000000,level:3,link_marker:0b100010001},{reason:0x800}).high,false,'native link count excludes the centre marker');
  assert.equal(nativeSummonSpec('extra','monster',{position:1,type:0x800000,level:4},{reason:0x800}).high,true);
  assert.equal(nativeSummonSpec('hand','monster',{position:8}),null);
  assert.equal(nativeSummonSpec('monster','monster',{position:1},{reason:0x800}),null);
  const from=[-8,15,30],to=[0,.2,9.48];
  assert.deepEqual(nativeSummonPose(from,to,0).position,from);
  const raised=nativeSummonPose(from,to,460);assert.equal(raised.position[1],15);assert.equal(raised.tilt,-15);
  assert.deepEqual(nativeSummonPose(from,to,600).position,to);
  const strong=nativeSummonPose(from,to,660,true);assert.equal(strong.position[1],25);assert.equal(strong.tilt,-35);
  assert.deepEqual(nativeSummonPose(from,to,800,true).position,to);
});

test('summons straighten their hand fan over the full300/400ms parent travel',()=>{
  const from=[-8,15,30],to=[0,.2,9.48],normal=nativeSummonPose(from,to,150),strong=nativeSummonPose(from,to,200,true);
  assert.ok(Math.abs(normal.rotationProgress-.5)<1e-12);
  assert.ok(Math.abs(strong.rotationProgress-.5)<1e-12);
  assert.equal(normal.rotationProgress,normal.planeProgress,'Offset joins the300ms CardPlane tween');
  assert.equal(strong.rotationProgress,strong.planeProgress,'strong Offset joins the400ms CardPlane tween');
  assert.ok(nativeSummonPose(from,to,160).rotationProgress<1,'only Pivot has completed its160ms reset');
  assert.equal(nativeSummonPose(from,to,300).rotationProgress,1);
  assert.equal(nativeSummonPose(from,to,400,true).rotationProgress,1);
});

test('activation and negate use the native location heights, scale, cubic rise and black transition',()=>{
  const field=nativeActivationPose('spell',100,.8);assert.equal(field.y,8.75);assert.equal(field.scale,.975);assert.equal(field.duration,1100);
  assert.equal(nativeActivationPose('monster',200).y,10);
  assert.equal(nativeActivationPose('monster',900).y,11);
  assert.equal(nativeActivationPose('deck',200).y,5);
  const hand=nativeActivationPose('hand',200);assert.equal(hand.y,1);assert.equal(hand.z,5);assert.equal(hand.scale,1.1);assert.equal(hand.flatten,1);
  assert.equal(nativeActivationPose('grave',0).y,-1);assert.equal(nativeActivationPose('grave',0).scale,.5);
  assert.equal(nativeActivationPose('grave',200).y,5);assert.equal(nativeActivationPose('grave',900).y,5.5);
  assert.equal(nativeActivationPose('monster',300).backdrop,.75);assert.equal(nativeActivationPose('monster',700).backdrop,.75);assert.equal(nativeActivationPose('monster',1000).backdrop,0);
  const negated=nativeActivationPose('hand',100,1,true);assert.equal(negated.duration,1000);assert.equal(negated.y,1);assert.equal(negated.monochrome,1);
  assert.equal(nativeActivationPose('hand',200,1,true).scale,1.2);assert.equal(nativeActivationPose('grave',100,1,true).y,0);
  assert.equal(nativeActivationPose('monster',800,1,true).backdrop,.75);assert.equal(nativeActivationPose('monster',1000,1,true).visible,false);
  assert.equal(nativeActivationPose('hand',1100).scale,1);assert.equal(nativeActivationPose('hand',1100).flatten,0);
});

test('draws and on-field moves retain native timings and curve heights',()=>{
  assert.deepEqual(nativeMoveSpec('deck','hand',0,'draw'),{duration:500,height:5,appeal:true});
  assert.deepEqual(nativeMoveSpec('deck','hand',1,'draw'),{duration:250,height:5,appeal:false});
  assert.equal(nativeMoveSpec('hand','monster',0).height,40);
  assert.equal(nativeMoveSpec('monster','grave',0).height,20);
  assert.equal(nativeMoveSpec('monster','monster',0,'position').duration,200);
});

test('grave/remove movement surrounds the native travel with35/60s source and30/60s target dummy timelines',()=>{
  const recovery=nativeMovementTimelineSpec('grave','hand',nativeMoveSpec('grave','hand',0));
  assert.equal(recovery.prelude,35000/60);assert.equal(recovery.move,500);assert.equal(recovery.appeal,200);
  assert.equal(recovery.tail,0);assert.equal(recovery.duration,35000/60+700);
  assert.equal(recovery.fromPrefab,'DuelFromGrave01');assert.equal(recovery.toPrefab,null);
  const remove=nativeMovementTimelineSpec('monster','banished',nativeMoveSpec('monster','banished',0),{},3);
  assert.equal(remove.prelude,0);assert.equal(remove.move,400);assert.equal(remove.tail,500);assert.equal(remove.duration,900);
  assert.equal(remove.toPrefab,'DuelToExclude03');
  const relocate=nativeMovementTimelineSpec('banished','grave',nativeMoveSpec('banished','grave',0),{},12);
  assert.equal(relocate.fromPrefab,'DuelFromExclude01');assert.equal(relocate.toPrefab,'DuelToGrave05');
  assert.equal(relocate.duration,35000/60+900);
  const revive=nativeMovementTimelineSpec('grave','monster',nativeSummonSpec('grave','monster',{level:8},{reason:0x800}));
  assert.equal(revive.move,800,'the wrapper preserves the selected strong summon sequence');
  assert.equal(revive.duration,35000/60+800);
  const draw=nativeMovementTimelineSpec('deck','hand',nativeMoveSpec('deck','hand',0,'draw'));
  assert.equal(draw.duration,700);assert.equal(draw.prelude,0);assert.equal(draw.tail,0);
});

test('native movement skips model-free same-location piles and overlay rule/extra relocations',()=>{
  for(const zone of ['deck','grave','banished','extra']) {
    const spec=nativeMovementTimelineSpec(zone,zone,nativeMoveSpec(zone,zone,0));
    assert.equal(spec.skip,true);assert.equal(spec.duration,0);assert.equal(spec.fromPrefab,null);assert.equal(spec.toPrefab,null);
  }
  assert.equal(nativeMovementTimelineSpec('monster','monster',nativeMoveSpec('monster','monster',0,'swap')).skip,false);
  assert.equal(nativeMovementTimelineSpec('monster','monster',{duration:400},{from_overlay:true,to_overlay:true}).skip,true);
  assert.equal(nativeMovementTimelineSpec('monster','extra',{duration:400},{from:{location:132}}).skip,true);
  assert.equal(nativeMovementTimelineSpec('monster','grave',{duration:400},{from_overlay:true,reason:0x400}).skip,true);
  const detached=nativeMovementTimelineSpec('monster','grave',{duration:400},{from_overlay:true,reason:0x40});
  assert.equal(detached.skip,false);assert.equal(detached.prelude,0);assert.equal(detached.tail,500);
});

test('owner hand arrivals finish fan, plane and face turnover on separate native clocks',()=>{
  assert.deepEqual(nativeHandArrivalPose(0),{planeProgress:0,fanProgress:0,turnAngle:180,appeal:0,duration:700});
  assert.deepEqual(nativeHandArrivalPose(-10),nativeHandArrivalPose(0));
  const middle=nativeHandArrivalPose(150);
  assert.equal(middle.fanProgress,1,'the fan is already arranged at 125ms');
  assert.ok(Math.abs(middle.planeProgress-.84)<1e-12,'the plane still tilts until 250ms');
  assert.equal(middle.turnAngle,22.5,'the local Z flip follows OutCubic until 300ms');
  assert.ok(Math.abs(middle.appeal-6.57)<1e-12,'the card continues to extend after its fan is arranged');
  const quarterFan=nativeHandArrivalPose(62.5);
  assert.equal(quarterFan.fanProgress,.75);
  assert.equal(quarterFan.planeProgress,.4375);
  const unfolded=nativeHandArrivalPose(300);
  assert.equal(unfolded.planeProgress,1);assert.equal(unfolded.fanProgress,1);assert.equal(unfolded.turnAngle,0);
  assert.ok(Math.abs(unfolded.appeal-9.36)<1e-12);
});

test('hand appeal reaches ten local depth units then returns with the native 200ms InCubic tail',()=>{
  assert.equal(nativeHandArrivalPose(500).appeal,10);
  assert.equal(nativeHandArrivalPose(600).appeal,8.75,'halfway through return is not a linear halfway pose');
  assert.equal(nativeHandArrivalPose(650).appeal,5.78125);
  assert.equal(nativeHandArrivalPose(700).appeal,0);
  assert.deepEqual(nativeHandArrivalPose(900),nativeHandArrivalPose(700));
  const visible=nativeHandArrivalPose(150,500,{fromFaceDown:false,toFaceDown:false});
  assert.equal(visible.turnAngle,0,'a face-up source must not acquire a deck flip');
  assert.equal(visible.appeal, nativeHandArrivalPose(150).appeal);
});

test('opponent hand arrivals keep hidden backs and use the native OutQuad turnover only when revealed',()=>{
  const hidden=nativeHandArrivalPose(75,250,{side:1});
  assert.equal(hidden.duration,250);assert.equal(hidden.appeal,0);assert.equal(hidden.turnAngle,180);
  assert.equal(hidden.fanProgress,1);assert.ok(Math.abs(hidden.planeProgress-.84)<1e-12);
  const revealed=nativeHandArrivalPose(75,250,{side:1,toFaceDown:false});
  assert.equal(revealed.turnAngle,45,'the rival turn is OutQuad rather than the owner OutCubic');
  assert.equal(nativeHandArrivalPose(150,250,{side:1,toFaceDown:false}).turnAngle,0);
  const searched=nativeHandArrivalPose(120,400,{side:1,toFaceDown:false});
  assert.equal(searched.duration,400);assert.equal(searched.turnAngle,45);assert.equal(searched.appeal,0);
  assert.deepEqual(nativeHandArrivalPose(250,250,{side:1}),{planeProgress:1,fanProgress:1,turnAngle:180,appeal:0,duration:250});
});

test('native ten-point path has exact endpoints and follows the end-biased curve',()=>{
  const from=[0,0,0],to=[10,0,0],path=nativeCurvePath(from,to,5);
  assert.equal(path.length,10);
  assert.deepEqual(path[0],from);assert.deepEqual(path.at(-1),to);
  assert.deepEqual(nativePathPoint(path,0),from);assert.deepEqual(nativePathPoint(path,1),to);
  const expected=from.map((v,i)=>4/9*v+4/9*[9,5,0][i]+1/9*to[i]);
  expected.forEach((value,i)=>assert.ok(Math.abs(path[1][i]-value)<1e-12));
  const middle=nativePathPoint(path,.5);assert.ok(middle[0]>0&&middle[0]<10);assert.ok(middle[1]>0);
});

test('native attack winds up, reaches 80 percent, holds impact and returns home',()=>{
  const vector=[0,0,-30];
  assert.deepEqual(nativeAttackOffset(vector,0).offset,[0,0,0]);
  const windup=nativeAttackOffset(vector,300);assert.deepEqual(windup.offset,[0,10,9]);
  const hit=nativeAttackOffset(vector,400);assert.deepEqual(hit.offset,[0,0,-24]);assert.equal(hit.impact,true);
  assert.deepEqual(nativeAttackOffset(vector,600).offset,hit.offset);
  assert.deepEqual(nativeAttackOffset(vector,1000).offset,[0,0,0]);
  assert.equal(nativeAttackOffset(vector,0,true).duration,1250);
});

test('native declaration follows the exact nine line points without any attacking motion',()=>{
  const attacker=[-17.2,.2,9.48],target=[0,3,-28],points=nativeAttackLinePoints(attacker,target);
  assert.deepEqual(points.map(point=>point[1]),[5,5.8,6.3,6.5,6.5,6.5,6.3,5.8,5]);
  assert.deepEqual(points[0],[0,5,-28]);assert.deepEqual(points.at(-1),[-17.2,5,9.48]);
  for(let index=0;index<9;index++)assert.ok(Math.abs(points[index][0]-attacker[0]*index/8)<1e-12);
});

test('native battle chooses windup and guard from calculated stats instead of later field values',()=>{
  const low={to:{player:1,location:4,sequence:0},attacker:{atk:1700},defender:{position:4,atk:0,def:1800}};
  assert.deepEqual(nativeBattleSpec(low,{atk:3000}),{high:false,direct:false,guard:true,duration:1000,impactAt:400});
  assert.deepEqual(nativeBattleSpec({...low,attacker:{atk:2000}}),{high:true,direct:false,guard:false,duration:1250,impactAt:650});
  assert.equal(nativeBattleSpec({...low,defender:{position:1,atk:1700,def:0}}).guard,true);
  assert.equal(nativeBattleSpec({...low,to:null}).guard,false);
  assert.deepEqual(nativeAttackOffset([0,8,-30],300).offset,[0,10,9]);
  assert.deepEqual(nativeAttackOffset([0,8,-30],400).offset,[0,6.4,-24]);
});

test('LP deltas keep the native 1080 canvas anchors, scale-in, 600ms hold and exact 1100ms transport',()=>{
  const opening=nativeLifePointPopupPose(0,-1000,0,1920,1080);
  assert.equal(opening.x,960);assert.equal(opening.y,940);assert.equal(opening.scale,0);assert.equal(opening.text,'-1000');
  const hold=nativeLifePointPopupPose(0,-1000,700,1920,1080);assert.equal(hold.x,960);assert.equal(hold.scale,1);assert.equal(hold.fontSize,72);
  const arrived=nativeLifePointPopupPose(0,-1000,900,1920,1080);assert.equal(arrived.x,325);assert.equal(arrived.y,940);assert.equal(arrived.fontSize,40);assert.equal(arrived.opacity,1);
  const finished=nativeLifePointPopupPose(0,-1000,1100,1920,1080);assert.equal(finished.y,1030);assert.equal(finished.visible,false);assert.equal(finished.opacity,0);
  const rival=nativeLifePointPopupPose(1,500,1100,1920,1080);assert.equal(rival.x,1695);assert.equal(rival.y,90);assert.equal(rival.text,'+500');assert.equal(rival.color,'#D2F7FF');
  const classic=nativeLifePointPopupPose(0,-1000,100,1280,720,false);assert.equal(classic.text,'1000');assert.equal(classic.fontSize,80);
});


test('native Battle tilts its attacking plane and turns on the tail at the original low/high cue',()=>{
  for(const high of [false,true]) {
    const windup=high?500:300,rush=high?150:100,pose=nativeAttackRotation(windup,high);
    assert.equal(pose.roll,high?30:20);assert.equal(pose.tilt,high?45:0);assert.equal(pose.facing,1);
    assert.equal(nativeAttackRotation(high?399:299,high).tailVisible,false);
    assert.equal(nativeAttackRotation(high?400:300,high).tailVisible,true);
    assert.equal(nativeAttackRotation(windup+rush,high).roll,0);
    assert.equal(nativeAttackRotation(windup+rush+300,high).tailVisible,false);
    assert.equal(nativeAttackRotation(windup+rush+600,high).facing,0);
  }
});
