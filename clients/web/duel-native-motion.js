/** Motion timings and paths from GameCard.MoveAsync / DuelMessage.
 * Coordinates are agnostic to Unity/Three's reflected Z axis. */
import { NATIVE_SUMMON_LANDING } from './assets/mac-duel-effects/summon-landing-data.js';
export const NATIVE_DUEL_TIMING = Object.freeze({
  drawNear: 500, drawFar: 250, handReturn: 200, move: 400,
  position: 200, summon: 1000, dice: 2000, coin: 3000,
});
/** Effect cues run at twice their native tempo. Keep their authored curves
 * in source time and shorten only the corresponding presentation waits. */
export const NATIVE_EFFECT_PLAYBACK_SPEED=2;
export function nativeEffectPlaybackTime(elapsed,replayRate=1) {
  return elapsed*replayRate*NATIVE_EFFECT_PLAYBACK_SPEED;
}
export function nativeEffectPlaybackDuration(duration,replayRate=1) {
  return duration/(replayRate*NATIVE_EFFECT_PLAYBACK_SPEED);
}
export function nativeActivationDuration(negated=false) {
  return nativeEffectPlaybackDuration(negated?1000:1100);
}
export const NATIVE_LP_COLORS=Object.freeze({damage:'#E29387',recover:'#D2F7FF'});

/** OcgCore.AnimationLpChange: 1080-high centered popup canvas, then the
 * native LP label anchors. This popup continues after the 500ms message wait. */
export function nativeLifePointPopupPose(side,delta,elapsed,width,height,sceneFeedback=true) {
  const out=t=>1-(1-Math.max(0,Math.min(1,t)))**2,scale=height/1080,uiWidth=width/scale;
  const near=side===0,targetX=near?-(uiWidth/2-325):uiWidth/2-225,
    initialY=near?-400:400,targetY=near?-490:450,moveX=out((elapsed-700)/200),moveY=out((elapsed-900)/200),
    font=(sceneFeedback?72:120)+(40-(sceneFeedback?72:120))*moveX;
  return {x:width/2+targetX*moveX*scale,y:height/2-(initialY+(targetY-initialY)*moveY)*scale,
    fontSize:Math.trunc(font)*scale,scale:out(elapsed/100),opacity:1-out((elapsed-900)/200),
    text:(sceneFeedback?(delta>0?'+':delta<0?'-':''):'')+Math.abs(delta),
    color:delta>0?NATIVE_LP_COLORS.recover:NATIVE_LP_COLORS.damage,visible:elapsed>=0&&elapsed<1100};
}

export function nativeMoveSpec(fromZone, toZone, side, kind = "move") {
  if(kind==='xyz_material')return {duration:200,height:0,appeal:false};
  if(kind==='token_in'||kind==='token_out')return {duration:kind==='token_in'?500:200,height:0,appeal:false};
  if (kind === "draw") return { duration: side === 0 ? 500 : 250, height: 5, appeal: side === 0 };
  if(fromZone===toZone&&['deck','grave','banished','extra'].includes(toZone))return {duration:0,height:0,appeal:false};
  if (["position","swap","shuffle_set"].includes(kind)) return { duration: 200, height: 10, appeal: false };
  const field = (zone) => zone === "monster" || zone === "spell";
  return {
    duration: toZone === "hand" && side === 0 ? 500 : 400,
    height: !field(fromZone) && field(toZone) ? 40 : fromZone !== "deck" && toZone === "deck" ? 30 : 20,
    appeal: toZone === "hand" && side === 0,
  };
}

/** GameCard.MoveAsync replaces field materials with XYZTrailFieldCard01
 * at their source position while the Xyz host still resides in Extra.
 * Location 64 names that host; it is not a material's travel destination. */
export function nativeXyzMaterialSpec(event={}) {
  if(!event)return null;
  if((Number(event.from?.location)&0x7f)!==4||event.from_overlay||(Number(event.from?.location)&0x80)||
    (Number(event.to?.location)&0x7f)!==64||
    !(event.to_overlay||(Number(event.to?.location)&0x80)))return null;
  return {duration:200,height:0,appeal:false,prefab:'XYZTrailFieldCard01',sound:'SE_SUMMON_XYZ_MATERIAL'};
}

/** GameCard.MoveAsync wraps its travel in the original grave/remove dummy
 * timelines. Keep this separate from nativeMoveSpec: its duration describes
 * only the path, and callers can supply a nativeSummonSpec instead.
 * pileIndex is the concurrently moving-card count, never the pile size. */
export function nativeMovementTimelineSpec(fromZone,toZone,travel,event={},pileIndex=1) {
  const xyz=nativeXyzMaterialSpec(event);
  if(xyz)return {skip:false,prelude:0,move:xyz.duration,appeal:0,tail:0,duration:xyz.duration,fromPrefab:null,toPrefab:null};
  const fromOverlay=Boolean(event.from_overlay||(Number(event.from?.location)&0x80)),
    toOverlay=Boolean(event.to_overlay||(Number(event.to?.location)&0x80)),
    modeled=toZone==='hand'||!toOverlay&&(toZone==='monster'||toZone==='spell'),
    skip=fromZone===toZone&&fromOverlay===toOverlay&&!modeled||fromOverlay&&(toZone==='extra'||Boolean(Number(event.reason)&0x400)),
    fromPile=!fromOverlay&&(fromZone==='grave'||fromZone==='banished'),
    toPile=!toOverlay&&(toZone==='grave'||toZone==='banished'),
    index=Math.max(1,Math.min(5,Math.trunc(Number(pileIndex)||1))),
    prelude=skip?0:fromPile?35000/60:0,tail=skip?0:toPile?500:0,
    move=skip?0:Math.max(0,Number(travel?.duration)||0),appeal=skip?0:travel?.appeal?NATIVE_DUEL_TIMING.handReturn:0;
  return {skip,prelude,move,appeal,tail,duration:prelude+move+appeal+tail,
    fromPrefab:skip||!fromPile?null:fromZone==='grave'?'DuelFromGrave01':'DuelFromExclude01',
    toPrefab:skip||!toPile?null:`DuelTo${toZone==='grave'?'Grave':'Exclude'}0${index}`};
}

const clamp01=t=>Math.max(0,Math.min(1,t));
const outQuad=t=>1-(1-clamp01(t))**2;
const outCubic=t=>1-(1-clamp01(t))**3;
const inOutSine=t=>(1-Math.cos(Math.PI*clamp01(t)))/2;
const inOutQuart=t=>{t=clamp01(t);return t<.5?8*t**4:1-(-2*t+2)**4/2;};
const highLevel=card=>{
  const type=Number(card.type)||0,level=Number(card.level)||0;
  let arrows=card.link_marker===undefined?Number(card.link??card.level)||0:0;
  if(card.link_marker!==undefined)for(let bit=0;bit<9;bit++)if(bit!==4&&(Number(card.link_marker)>>bit)&1)arrows++;
  return Boolean(type&0x4000000&&arrows>2||type&0x800000&&Number(card.rank??card.level)>3||level>6);
};

/** GameCard.MoveAsync's independent hand-arrival child tweens. The plane
 * takes half the travel time; fan/pivot take a quarter; Turn takes 60%.
 * Values use native local axes: turnAngle is degrees around Unity +Z, which
 * stays Three +Z after reflecting world Z. Appeal is Turn's local +Z distance
 * (Three -Z), composed through the current plane and fan, never world Y.
 * Face-down flags select geometry only; callers still control card secrecy. */
export function nativeHandArrivalPose(elapsed, duration = 500, {
  side = 0,
  fromFaceDown = true,
  toFaceDown = side !== 0,
  appeal = side === 0,
} = {}) {
  const travel = Math.max(1, Number(duration) || 500),
    handAppeal = side === 0 && Boolean(appeal),
    turnProgress = (handAppeal ? outCubic : outQuad)(elapsed / (travel * .6)),
    fromAngle = fromFaceDown ? 180 : 0,
    toAngle = toFaceDown ? 180 : 0,
    returnTime = NATIVE_DUEL_TIMING.handReturn,
    extension = elapsed < travel
      ? outCubic(elapsed / travel)
      : 1 - clamp01((elapsed - travel) / returnTime) ** 3;
  return {
    planeProgress: outQuad(elapsed / (travel * .5)),
    fanProgress: outQuad(elapsed / (travel * .25)),
    turnAngle: fromAngle + (toAngle - fromAngle) * turnProgress,
    appeal: handAppeal ? 10 * extension : 0,
    duration: travel + (handAppeal ? returnTime : 0),
  };
}

/** GameCard.AnimationShuffle gathers root X, Pivot depth and Offset fan
 * while turning backs up in 150ms, then AnimationHandDefault unfolds them
 * over another 150ms. DuelMessage waits 140+160ms before its next message. */
export function nativeHandShufflePose(elapsed, {fromFaceDown=false,toFaceDown=false}={}) {
  const gather=outQuad(elapsed/150),spread=outQuad((elapsed-150)/150);
  return {gather,spread,fan:elapsed<150?1-gather:spread,
    turnAngle:elapsed<150?(fromFaceDown?180:180*gather):180+(toFaceDown?0:-180)*spread,
    duration:300,visible:elapsed>=0&&elapsed<300};
}

/** DuelMessage.GameMessage_Set creates this publisher prefab at lastMoveCard
 * and destroys it after3s without inserting a message wait. */
export function nativeSetSpec() {
  return {duration:0,family:'Set',variant:'Set',effectPrefab:'fxp_som_mgctrpfld_001',impactPrefab:null,
    sound:'SE_LAND_MT_SET',lifetime:3000,layers:NATIVE_SUMMON_LANDING.categories.Set,geometries:NATIVE_SUMMON_LANDING.geometries};
}

/** GameCard.MoveAsync selects these sequences for face-up hand summons and
 * SPSUMMON moves from outside the monster zone. Set cards keep the curve. */
export function nativeSummonSpec(fromZone,toZone,card={},event={}) {
  if(Number(card.type)&0x4000||toZone!=='monster'||event.to_overlay||fromZone==='monster'||
    !(Number(event.reason)&0x800)&&!(fromZone==='hand'&&(Number(event.to_position??card.position)&5)))return null;
  const high=highLevel(card);
  return {duration:high?800:600,height:0,appeal:false,summon:true,high};
}

/** DuelMessage normal/extra landing waits and GameCard's distance-delayed
 * field bounces. A flip has its position change, and tokens skip landing. */
export function nativeSummonLandingSpec(card={},kind='normal',cutin=false,context={}) {
  const type=Number(card.type)||0,level=Number(card.level)||0,high=highLevel(card),
    skipped=kind==='flip'||kind==='special'&&Boolean(type&0x4000);
  if(skipped)return {duration:200,shakeLevel:0,landing:false};
  // Extra-deck *types* do not prove a material summon. Revivals use Special;
  // DuelMessage checks materialCards before inPendulumSummon, then type.
  let family=kind==='normal'?(level>4?'Advance':'Hand'):'Special';
  if(kind==='special'&&Number(context.materialCount)>0)
    family=type&0x4000000?'Link':type&0x40?'Fusion':type&0x2000?'Synchro':type&0x800000?'Xyz':type&0x80?'Ritual':'Special';
  else if(kind==='special'&&context.pendulum)family='Pendulum';
  const strong=kind==='normal'?level>6:high,variant=family==='Hand'?'Hand':family+(strong?'_s2':'_s1'),
    stage=strong?'S2':'S1',defence=Boolean(Number(context.position??card.position)&12),
    sound=family==='Hand'?'SE_LAND_NORMAL':family==='Special'?`SE_LAND_NORMAL_${strong?'HIGH':'MIDDLE'}`:`SE_LAND_${family.toUpperCase()}_${strong?'HIGH':'MIDDLE'}`,
    layers=NATIVE_SUMMON_LANDING.categories[variant].filter(layer=>family!=='Hand'||layer.transforms.some(node=>node.name===(defence?'Root_DEF':'Root_ATK')));
  return {duration:1000,shakeLevel:kind==='normal'?level>6?2:level>4?1:cutin?1:0:high?2:cutin?1:0,landing:true,
    family,variant,defence,effectRotation:kind==='special'&&defence?Math.PI/2:0,impactRotation:defence?Math.PI/2:0,
    effectPrefab:family==='Hand'?'fxp_somldg_Hand_001':`fxp_somldg_${family}_${stage}_001`,
    impactPrefab:family==='Hand'?null:`fxp_somldg_${family}_${stage}imp_001`,sound,
    cameraShake:kind==='special'||level>4?{duration:strong?400:200,strength:strong?5:.5,vibrato:strong?100:50}:null,
    lifetime:kind==='normal'&&level>4&&level<=6?10000:5000,layers,geometries:NATIVE_SUMMON_LANDING.geometries};
}

/** Rebuild only public native presentation state; a missing material history
 * deliberately falls back to Special. No hidden card catalog is queried. */
export function nativeSummonEventContext(context,event,state={}) {
  const key=ref=>`${ref.player}:${Number(ref.location)&0x7f}:${ref.sequence}`;
  context.cards??=new Map();context.materialCount??=0;context.chains??=0;
  const turn=Number(state.turn)||0;
  if(context.turn!==turn){context.turn=turn;context.pendulum=false;context.materialCount=0;}
  if(event.type==='phase')context.phase=Number(event.phase_code);
  if(event.type==='chain'||event.type==='chain_chained')context.chains=Math.max(context.chains,Number(event.number)||1);
  if(event.type==='chain_solved'||event.type==='chain_end')context.materialCount=0;
  if(event.type==='chain_end')context.chains=0;
  if(event.type==='move'&&event.from&&event.to) {
    if(Number(event.reason)&0x8&&!event.from_overlay&&Number(event.from.location)!==Number(event.to.location)+(event.to_overlay?0x80:0))context.materialCount++;
    const card=event.card||context.cards.get(key(event.from));context.cards.delete(key(event.from));
    if(card&&!event.to_overlay)context.cards.set(key(event.to),{...card,...event.to,position:event.to_position??card.position});
  }
  if(event.type==='position'&&event.at) {
    const card=event.card||context.cards.get(key(event.at));if(card)context.cards.set(key(event.at),{...card,...event.at,position:event.position});
  }
  if(event.type==='targets'&&(!event.native_message||Number(event.native_message)===83)&&[4,256].includes(context.phase)&&!context.chains&&event.targets?.length===2) {
    const [a,b]=event.targets,sequences=Number(state.settings?.master_rule??5)>3?[0,4]:[6,7],
      pendulum=ref=>{const card=context.cards.get(key(ref))||state.players?.[ref.player]?.zones?.spell?.find(card=>card.sequence===ref.sequence);return Number(ref.location)===8&&sequences.includes(Number(ref.sequence))&&Boolean(Number(card?.type)&0x1000000)&&Boolean(Number(card?.position)&5);};
    if(a.player===b.player&&pendulum(a)&&pendulum(b))context.pendulum=true;
  }
  if(event.type!=='summon')return null;
  const captured={materialCount:context.materialCount,pendulum:Boolean(context.pendulum),position:event.position??event.card?.position};
  context.materialCount=0;
  if(event.card&&event.at)context.cards.set(key(event.at),{...event.card,...event.at,position:event.position??event.card.position});
  return captured;
}

/** Source particle curves were sampled from Unity's weighted curves by the
 * reproducible exporter. Render time stays on the scene presentation clock. */
export function nativeSummonLayerPose(layer,elapsed) {
  const time=elapsed-layer.delay,t=clamp01(time/Math.max(1,layer.lifetime)),index=t*32,lo=Math.floor(index),hi=Math.min(32,lo+1),fraction=index-lo,
    sample=values=>values[lo].map((value,axis)=>value+(values[hi][axis]-value)*fraction),
    rotation=layer.rotation.slice(),velocity=layer.angular_velocity,stepSeconds=Math.max(1,layer.lifetime)/32000;
  // RotationOverLifetime stores angular velocity, so deceleration accumulates
  // angle rather than returning toward the initial rotation as velocity falls.
  for(let segment=0;segment<lo;segment++)for(let axis=0;axis<3;axis++)
    rotation[axis]+=(velocity[segment][axis]+velocity[segment+1][axis])*.5*stepSeconds;
  for(let axis=0;axis<3;axis++)
    rotation[axis]+=(velocity[lo][axis]*fraction+
      (velocity[hi][axis]-velocity[lo][axis])*fraction*fraction*.5)*stepSeconds;
  return {visible:time>=0&&time<layer.lifetime,scale:sample(layer.scales),color:sample(layer.colors),
    particleColor:sample(layer.particle_colors||layer.colors),
    rotation};
}

export function nativeLandingBounce(distance,elapsed,level=1) {
  const times=level===2?[400,200,133,133,67,67]:[200,133,133,67],
    delay=Math.max(0,distance-8.6)*10,duration=delay+times.reduce((sum,time)=>sum+time,0);
  let time=elapsed-delay;
  for(const [index,bounce] of times.entries()) {
    if(time<bounce) {
      const amplitude=time<0?0:time<bounce/2?outQuad(time/(bounce/2)):1-clamp01((time-bounce/2)/(bounce/2))**2,
        decay=.7**index;
      return {y:(level===2?5:3)*decay*amplitude,angle:(level===2?50:10)*decay,amplitude,reverse:index%2===1,duration};
    }
    time-=bounce;
  }
  return {y:0,angle:0,amplitude:0,reverse:false,duration};
}

/** GameCard.SequenceNormalSummon / SequenceStrongSummon parent and pivot
 * tweens. Tilt is Unity's local X angle, reflected when composed in Three. */
export function nativeSummonPose(from,to,elapsed,high=false) {
  const travel=high?400:300,pivotAt=high?260:160,pivotTime=high?400:300,
    landAt=high?660:460,duration=landAt+140,height=high?15:10,
    progress=inOutSine(elapsed/travel),landing=clamp01((elapsed-landAt)/140)**4,
    lift=(high?10:5)*inOutQuart((elapsed-pivotAt)/pivotTime)*(1-landing),
    tilt=(high?-35:-15)*inOutQuart((elapsed-pivotAt)/pivotTime)*(1-landing),
    position=from.map((value,axis)=>value+((axis===1?height:to[axis])-value)*progress);
  if(elapsed>=landAt)position[1]=height+(to[1]-height)*landing;
  position[1]+=lift;
  if(elapsed>=duration)position.splice(0,position.length,...to);
  return {position,tilt,planeProgress:progress,rotationProgress:progress,turnProgress:inOutSine(elapsed/(high?200:100)),duration};
}

/** GameCard.AnimationActivate (200/700/200 ms) and AnimationNegate
 * (100/700/200 ms), including CameraManager.BlackInOut's .75-alpha fade.
 * Offsets use the native local axes; the scene reflects local Z. */
export function nativeActivationPose(zone,elapsed,baseScale=1,negated=false) {
  const riseTime=negated?100:200,returnAt=riseTime+700,duration=returnAt+200,
    ease=negated?outQuad:outCubic,rise=ease(elapsed/riseTime),
    drift=(zone==='hand'?outQuad:ease)((elapsed-riseTime)/700),
    back=outQuad((elapsed-returnAt)/200),hand=zone==='hand',pile=zone==='grave'||zone==='banished',
    startY=pile?(negated?-2:-1):0,height=hand?1:pile?(negated?0:5):zone==='deck'||zone==='extra'?5:10,
    peakY=height+(hand?(negated?.2:.1):negated?0:height*.1)*drift,
    y=(startY+(peakY-startY)*rise)*(1-back)+startY*back,
    z=hand?(5+(negated?.5:.1)*drift)*rise*(1-back):0,
    scaleTarget=hand?(negated?1.2:1.1):1,startScale=pile?.5:baseScale,
    scaleRise=hand?(negated?outQuad(elapsed/200):outCubic(elapsed/150)):rise,
    scale=(startScale+(scaleTarget-startScale)*scaleRise)*(1-back)+startScale*back,
    fadeIn=negated?100:300,fadeOut=negated?800:700,fadeTime=negated?200:300,
    backdrop=.75*outQuad(elapsed/fadeIn)*(1-outQuad((elapsed-fadeOut)/fadeTime));
  return {y,z,scale,flatten:rise*(1-back),monochrome:negated?rise*(1-back):0,backdrop,duration,visible:elapsed>=0&&elapsed<duration};
}

/** GameCard.AnimationConfirm: Offset moves to (0,2,3) in 100 ms,
 * holds for 800 ms, then returns in 100 ms. Grave/remove use local Z=0. */
export function nativeConfirmPose(zone,elapsed) {
  const rise=outQuad(elapsed/100),back=outQuad((elapsed-900)/100),progress=rise*(1-back);
  return {y:2*progress,z:zone==='grave'||zone==='banished'?0:3*progress,reveal:progress,duration:1000,visible:elapsed>=0&&elapsed<1000};
}

/** CONFIRM_DECKTOP uses a separate Turn tween at the current deck top for
 * every card, not AnimationConfirm's Offset lift. Card views start together
 * with their own one-second stagger while the camera takes250ms each way. */
export function nativeDecktopConfirmSpec(count=1) {
  const cards=Math.max(0,Math.min(255,Math.trunc(Number(count)||0)));
  return {duration:cards*1000+500,interval:1000,cardDuration:1000,cameraDuration:250,
    effectAt:200,effectLifetime:1000,effectPrefab:'fxp_card_decide_deck_001'};
}

export function nativeDecktopConfirmPose(elapsed,index=0) {
  const height=.1*(Math.max(0,Math.min(254,Math.trunc(Number(index)||0)))+1),
    rise=outQuad(elapsed/100),settle=outQuad((elapsed-100)/100),
    lift=outQuad((elapsed-800)/100),back=outQuad((elapsed-900)/100),
    y=elapsed<100?2*rise:elapsed<800?2+(height-2)*settle:(height+(2-height)*lift)*(1-back),
    turnAngle=180*(1-rise+lift),reveal=1-turnAngle/180;
  return {y,z:0,turnAngle,reveal,duration:1000,visible:elapsed>=0&&elapsed<1000};
}

/** Local Z is authored in Unity's axes (-3 near / +6 far); the renderer
 * reflects it together with the ordinary BattleCameraPosition. */
export function nativeDecktopCameraPose(side,elapsed,count=1) {
  const spec=nativeDecktopConfirmSpec(count),returnAt=spec.duration-250,
    progress=outQuad(elapsed/250)*(1-outQuad((elapsed-returnAt)/250));
  return {z:progress?(side===0?-3:6)*progress:0,progress,duration:spec.duration,visible:elapsed>=0&&elapsed<spec.duration};
}

/** DuelMessage.BecomeTarget awaits each AnimationTarget for 500 ms;
 * GameCard destroys the independent decide particle after one second. */
export function nativeTargetSpec(count=1) {
  return {duration:Math.max(0,Number(count)||0)*500,interval:500,lifetime:1000};
}

/** Native GenerateCurvePath samples sqrt(t) at ten points, with the control
 * point 90% toward the endpoint. DOTween PathType.Linear traverses these
 * segments by distance; a sine arc does not follow the same trajectory. */
export function nativeCurvePath(from, to, height = 20) {
  const control = from.map((value, axis) => value * .1 + to[axis] * .9 + (axis === 1 ? height : 0));
  return Array.from({length: 10}, (_, i) => {
    const t = Math.sqrt(i / 9), u = 1 - t;
    return from.map((value, axis) => u * u * value + 2 * u * t * control[axis] + t * t * to[axis]);
  });
}

export function nativePathPoint(path, progress) {
  const lengths = path.slice(1).map((point, i) => Math.hypot(...point.map((value, axis) => value - path[i][axis])));
  let remaining = Math.max(0, Math.min(1, progress)) * lengths.reduce((sum, length) => sum + length, 0);
  for (let i = 0; i < lengths.length; i++) {
    if (remaining <= lengths[i] || i === lengths.length - 1) {
      const t = lengths[i] ? Math.min(1, remaining / lengths[i]) : 1;
      return path[i].map((value, axis) => value + (path[i + 1][axis] - value) * t);
    }
    remaining -= lengths[i];
  }
  return path.at(-1).slice();
}

/** Native low/high ATK attack: pull back and rise, rush to 80% of target,
 * hold the impact 300ms, then return 300ms. */
export function nativeAttackOffset(vector, elapsed, high = false) {
  const windup = high ? 500 : 300, rush = high ? 150 : 100;
  const duration = windup + rush + 600;
  const back = vector.map((value, axis) => axis === 1 ? 10 : -value * (high ? .4 : .3));
  const hit = vector.map(value => value * .8);
  const mix = (a, b, t) => a.map((value, axis) => value + (b[axis] - value) * t);
  const cubic = (t) => t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
  if (elapsed < windup) return { offset: back.map(value => value * cubic(Math.max(0, elapsed / windup)) || 0), duration, impact: false };
  if (elapsed < windup + rush) return { offset: mix(back, hit, 1 - Math.cos((elapsed - windup) / rush * Math.PI / 2)), duration, impact: false };
  if (elapsed < windup + rush + 300) return { offset: hit, duration, impact: true };
  const t = Math.min(1, (elapsed - windup - rush - 300) / 300);
  return { offset: hit.map(value => value * (1 - t * t) || 0), duration, impact: true };
}

/** Battle tilts the CardPlane during windup, faces its target for the rush,
 * then restores the authored card rotation during the 300ms return. */
export function nativeAttackRotation(elapsed, high = false) {
  const windup=high?500:300,rush=high?150:100,impact=windup+rush,
    cubic=t=>t<.5?4*t**3:1-(-2*t+2)**3/2,
    lift=elapsed<windup?cubic(Math.max(0,elapsed/windup)):elapsed<impact?1-(elapsed-windup)/rush:0,
    facing=elapsed<windup?cubic(Math.max(0,elapsed/windup)):elapsed<impact+300?1:1-Math.min(1,Math.max(0,(elapsed-impact-300)/300))**2;
  return {roll:(high?30:20)*lift,tilt:high?45*lift:0,facing,tailVisible:elapsed>=(high?400:300)&&elapsed<impact+300};
}

/** DuelBGManager.ShowAttackLine's nine authored, piecewise-linear points. */
export function nativeAttackLinePoints(attacker, target) {
  const heights=[5,5.8,6.3,6.5,6.5,6.5,6.3,5.8,5];
  // The native method is called with (attacker, target) despite naming its
  // parameters (end, start); retain that ordering for the arrow geometry.
  return heights.map((height,index)=>index===0?[target[0],height,target[2]]:index===8?[attacker[0],height,attacker[2]]:[
    target[0]+(attacker[0]-target[0])*index/8,height,
    target[2]+(attacker[2]-target[2])*index/8,
  ]);
}

/** Battle uses damage-calculation stats, including defence-position guards. */
export function nativeBattleSpec(event, attacker={}, defender={}) {
  const source=event?.attacker||attacker,target=event?.defender||defender,
    high=Number(source.atk)>=2000,direct=!event?.to,
    guard=!direct&&Number(Number(target.position)&12?target.def:target.atk)>=Number(source.atk);
  return {high,direct,guard,duration:high?1250:1000,impactAt:high?650:400};
}

export function presentationEnabled(state, key) {
  return state?.animations_enabled !== false && state?.presentation?.[key] !== false;
}
