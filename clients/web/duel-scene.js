/**
 * Browser port of the owned, programmatic DuelCity field, not a Unity player.
 * Source: CameraManager.BattleCamera*, GameCard.GetCardPosition/Rotation,
 * DuelSceneCourtMarkings, DuelSceneFieldInstruments and DuelSceneFieldProps.
 * Unity coordinates are reflected across Z for Three.js' camera convention.
 */
import * as THREE from "./lib/three/three.module.min.js";
import { measureDuelViewport, duelClientPoint, nativeCardSelectionPrompt, nativeDuelCardCounters } from "./duel-ui.js";
import { nativeMoveSpec, nativeMovementTimelineSpec, nativeXyzMaterialSpec, nativeHandArrivalPose, nativeHandShufflePose, nativeSetSpec, nativeSummonSpec, nativeSummonPose, nativeSummonLandingSpec, nativeSummonEventContext, nativeSummonLayerPose, nativeLandingBounce, nativeActivationPose, nativeActivationDuration, nativeEffectPlaybackTime, nativeConfirmPose, nativeDecktopConfirmSpec, nativeDecktopConfirmPose, nativeDecktopCameraPose, nativeTargetSpec, nativeCurvePath, nativePathPoint, nativeAttackOffset, nativeAttackRotation, nativeAttackLinePoints, nativeBattleSpec, presentationEnabled, nativeLifePointPopupPose, NATIVE_LP_COLORS } from "./duel-native-motion.js";
import { mountNativeDuelAppearance, nativeCardBackImage } from "./duel-appearance.js";
import { mountNativeDuelAntialias } from "./native-duel-antialias.js";
import { createLightDuelCourt, LIGHT_DUEL_COURT } from "./light-duel-court.js";
import { createLightDuelInstrument } from "./light-duel-instruments.js";
import { nativeMovementEvents, reconcileHandOrigins, nativeMovementSkip, nativeMovementMessageSpec } from "./duel-movement.js";
import { createNativeChainResolve, nativeChainResolveSpec, nativeChainStackSpec, nativeChainPlaybackDuration, createNativeNegationEffect } from './native-chain-resolve.js';
import { createNativeChainSpot } from './native-chain-spot.js';
import { createNativeCardActivation, createNativeDeckConfirmEffect } from './native-card-activation.js';
import { createNativePileTimeline } from './native-pile-timeline.js';
import { NATIVE_XYZ_MATERIAL } from './assets/mac-duel-effects/xyz-material-data.js';
import { nativeAttackAttributeSpec, nativeAttackImpactSpec, createNativeAttackImpact } from './native-attack-impact.js';
import { createNativeEffectApplied } from './native-effect-applied.js';
import { nativeSummonRingSupported, configureNativeSummonMaterial } from './native-summon-material.js';
import { configureNativeSummonTexture } from './native-summon-texture.js';
import { createDuelTextureSourceCache } from './duel-texture-source-cache.js';
import { publicResourceURL, originalResourceURL } from './resource-cache.js';

const DUEL_TEXTURE_SOURCES = createDuelTextureSourceCache();
export function clearDuelTextureSources() { DUEL_TEXTURE_SOURCES.clear(); }

export const FIELD_LOCATIONS = Object.freeze({
  deck: 1,
  hand: 2,
  monster: 4,
  spell: 8,
  grave: 16,
  banished: 32,
  extra: 64,
});
export const DUEL_CITY_CAMERA = Object.freeze({
  position: [0, 88, -47],
  angle: 62,
  fov: 38,
});
/** PlaceSelector.SetDisabled uses absolute engine sides, independently of
 * the camera/player view, and omits the two shared extra monster zones. */
export function nativeDuelFieldDisabled(mask, player, location, sequence) {
  if(![4,8].includes(Number(location)) || Number(location)===4 && Number(sequence)>=5)return false;
  const bit=Number(player)*16+(Number(location)===8?8:0)+Number(sequence);
  return bit>=0 && bit<32 && !!((Number(mask)>>>bit)&1);
}
export function nativeHeldCardIcons(card,zone) {
  if(!card?.code||!['monster','spell'].includes(zone)||(Number(card.position)&5)===0)return [];
  const type=Number(card.type)||0,attributes={1:'Earth',2:'Water',4:'Fire',8:'Wind',16:'Light',32:'Dark',64:'Divine'},
    attribute=type&2?'Spell':type&4?'Trap':attributes[card.attribute],
    magicType=type&2||type&4?(type&0x20000?'Continuous':type&0x40000?'Equip':type&0x80000?'Field':type&0x10000?'QuickPlay':type&0x100000?'Counter':type&0x80?'Ritual':'None'):type&0x4000000?'Link':type&0x800000?'Rank':'Level';
  return [attribute&&`/assets/mac-card-templates/attribute${attribute}.png`,magicType&&`/assets/mac-card-templates/type${magicType}.png`].filter(Boolean);
}
/** MDPro3 GameCard.CreateButtons: effects and special summons are yellow;
 * ordinary commands are blue. Both authored particle layers sit behind the
 * face, so a hand card occludes its neighbours' glow instead of stacking UI
 * rectangles over their artwork. */
export function nativeCardAffordance(actions = [], selected = false) {
  const effect = actions.some(action => ['activate','special','pendulum','set_pendulum'].includes(action.kind));
  return {effect, color:selected ? 0xe8c881 : effect ? 0xf5b44e : 0x005aff,
    size:effect ? [10.2,10.5,11.02] : [9.8,9.9,10.296], offset:-.05};
}
export function nativeAttackAttribute(card = {}) {
  return nativeAttackAttributeSpec(card);
}
/** GameCard.RefreshLabel: the active battle value is full size, while the
 * inactive value uses 75% and a darker tint. Link monsters have no DEF. */
export function nativeCardBattleValueSegments(card, stats = card) {
  const attack = Boolean(Number(card?.position) & 1), link = Boolean(Number(card?.type) & 0x4000000),
    color = (value, base, active) => value > base ? active ? '#00ffff' : '#009999'
      : value < base ? active ? '#ff0000' : '#990000' : active ? '#ffffff' : '#999999',
    value = key => Number.isFinite(Number(stats?.[key])) ? Number(stats[key]) : 0,
    segment = (key, active) => ({text:String(value(key)),size:active ? 1 : .75,
      color:color(value(key),Math.max(0,Number(card?.[`base_${key}`] ?? card?.[key]) || 0),active)});
  if(link) return [segment('atk',true)];
  return [segment('atk',attack),{text:'/',size:1,color:'#ffffff'},segment('def',!attack)];
}

/** CardPlane * StatusLabelRoot * DefaultShow, without the card's defense
 * Turn. Closeup changes the far labels' anchors, never the card artwork. */
export function nativeCardStatusPose(side, offset = [0,0,-4.7], {
  closeup = false, city = false, cameraAngle = 70,
} = {}) {
  const far=side===1,plane=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),far?Math.PI:0),
    show=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),far&&closeup?Math.PI:0),
    position=world([0,.2,-3]).add(world([0,0,3])).add(world(offset).applyQuaternion(show)).applyQuaternion(plane),
    quaternion=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),city?(70-cameraAngle)*Math.PI/180:0);
  return {position:position.toArray(),quaternion:quaternion.toArray()};
}
const DEG = Math.PI / 180;
const CARD_WIDTH = 6.2,
  CARD_HEIGHT = 9.03;
const DEFAULT_BACK = "/assets/mac-appearance/sleeve/1070001.png";
const SCENES = {
  classic: { image: null, fov: 30 },
  "duel-city": { image: "duel-city-ai-battle-v3.png", fov: 38 },
  "battle-academy": { image: "battle-academy-court-v3.png", fov: 36 },
  "ancient-egypt": { image: "ancient-egypt-court-v3.png", fov: 38 },
  skyscraper: { image: "skyscraper-court-v3.png", fov: 36 },
  "light-court": { image: LIGHT_DUEL_COURT.background, fov: 38 },
};

export function duelSceneBackgroundURL(id) {
  const image = SCENES[id]?.image;
  return image ? image.startsWith('/') ? image : `/assets/duel-scenes/${image}` : null;
}

/** Integrated courts own their entire battlefield presentation. Preserve
 * account/deck appearance data and only omit mates from this scene's view. */
export function nativeDuelSceneAppearanceState(state, {
  enabled = state?.scene_enabled !== false,
  sceneId = state?.scene_id || "duel-city",
} = {}) {
  if (!enabled || !SCENES[sceneId]?.image) return state;
  return { ...state, players: (state?.players || []).map(player => ({
    ...player, appearance: { ...player.appearance, mate: null },
  })) };
}

/** Exact native card anchors, in Unity world coordinates. */
export function cardPosition(
  side,
  zone,
  sequence = 0,
  count = 1,
  city = true,
  masterRule = 5,
) {
  const near = side === 0,
    sign = near ? 1 : -1;
  if (zone === "hand") {
    const x = sequence * 4 - (count - 1) * 2;
    return [near ? x : -x, 15, near ? (city ? -30.75 : -28) : 17];
  }
  if (zone === "deck" || zone === "extra")
    return [
      (zone === "deck" ? 26.6 : -26.6) * sign,
      1.5 + sequence * 0.11,
      -23.5 * sign,
    ];
  if (zone === "grave" || zone === "banished")
    return [34 * sign, 0.025, (zone === "grave" ? -16 : -6) * sign];
  if (zone === "monster") {
    const index = near
      ? sequence
      : sequence < 5
        ? 4 - sequence
        : sequence === 5
          ? 6
          : 5;
    return [
      index < 5 ? (index - 2) * 8.6 : index === 5 ? -8.6 : 8.6,
      0.2,
      index >= 5 ? 0 : near ? -9.48 : 9.51,
    ];
  }
  if (zone === "spell") {
    if (sequence === 5) return [-25 * sign, 0.1, -10 * sign];
    if (masterRule <= 3 && (sequence === 6 || sequence === 7))
      return [(sequence === 6 ? -30 : 30) * sign, 10, near ? -15 : 10];
    const index = near
      ? sequence
      : sequence < 5
        ? 4 - sequence
        : sequence === 6
          ? 7
          : 6;
    return [
      index < 5 ? (index - 2) * 8.6 : index === 6 ? -8.6 : 8.6,
      0.2,
      -18 * sign,
    ];
  }
  return [0, 0.2, 0];
}

/** Never select a hidden card's artwork, including an owner's set field card. */
export function cardFaceVisible(card, zone) {
  return (
    Number(card?.code) > 0 &&
    (zone === "hand" || Boolean(Number(card.position) & (5 | 0x80)))
  );
}

/** Native plane * pivot * fan transform, reflected into the browser world. */
export function cardPose(
  side,
  zone,
  sequence = 0,
  count = 1,
  {
    city = true,
    fov = 38,
    position = 1,
    appealed = false,
    hovered = false,
    masterRule = 5,
    handLayout = null,
    handOffset = 0,
    faceDown = false,
  } = {},
) {
  const anchor = cardPosition(side, zone, sequence, count, city, masterRule),
    point = world(anchor),
    near = side === 0;
  const pileYaw = zone === "deck" ? 19.5 * DEG
    : zone === "extra" ? -19.5 * DEG
    : zone === "banished" ? -Math.PI / 2 : 0;
  let quaternion = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0, (near ? 0 : Math.PI) + pileYaw, 0),
  );
  if (zone === "monster" && Number(position) & 12)
    quaternion.multiply(
      new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        Math.PI / 2,
      ),
    );
  if (zone === "hand") {
    if (!city) point.z += (near ? 1 : -1) * Math.max(0, fov - 30) * 0.7;
    const plane = new THREE.Quaternion().setFromEuler(
      new THREE.Euler((near ? 20 : -20) * DEG, near ? 0 : Math.PI, 0, "YXZ"),
    );
    const x = anchor[0] + (near ? handOffset : 0),
      abs = Math.abs(x),
      arc = abs * (abs * 0.0055 + 0.08);
    point.x = near
      ? x * (handLayout?.scale ?? 1) + (handLayout?.shift ?? 0)
      : x;
    // Native Pivot moves in local depth, not entirely down the world Y axis.
    if (!appealed)
      point.add(new THREE.Vector3(0, 0, arc).applyQuaternion(plane));
    if (appealed) point.add(new THREE.Vector3(0, 2, -3).applyQuaternion(plane));
    else if (hovered)
      point.add(new THREE.Vector3(0, 2, -1).applyQuaternion(plane));
    const fan = appealed
      ? new THREE.Quaternion()
      : new THREE.Quaternion().setFromEuler(
          new THREE.Euler(0, -x * (abs * -0.006 + 1.2) * (near ? 1 : -1) * DEG, -10 * DEG, "XYZ"),
        );
    quaternion = plane.multiply(fan);
    // Native hand cards use Turn for their actual two-sided geometry, even
    // when their identity is unknown. A back texture alone cannot replace it.
    if (faceDown) quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 0, 1), Math.PI,
    ));
  }
  return {
    position: point.toArray(),
    quaternion: quaternion.toArray(),
    scale: zone === "spell" ? 0.8 : zone === "deck" || zone === "extra" ? 0.9 : 1,
  };
}

/** Keep engine references for shared physical extra zones, without picking
 * a farther card through a nearer fixture or pile. Occupied place candidates
 * route to their matching selector; hand artwork cannot block a legal slot. */
export function resolveSceneHit(hits) {
  const ordered = hits
    .filter((hit) => {
      if (!hit?.object?.userData) return false;
      for (let parent = hit.object; parent; parent = parent.parent)
        if (parent.visible === false) return false;
      return true;
    })
    .map(hit=>hit.object.userData.kind==='card-back'
      ? {...hit,object:hit.object.userData.cardFace}:hit)
    .slice()
    .sort((a, b) => a.distance - b.distance);
  const first = ordered[0]?.object;
  if (first?.userData.kind === "card") {
    const card = first.userData.record?.card;
    const selector = ordered.find((hit) => {
      const data = hit.object.userData;
      return (
        data.kind === "zone" &&
        data.placeSelection &&
        data.selectable &&
        Number(data.player) === Number(card?.player) &&
        (Number(data.location) & 0x7f) === (Number(card?.location) & 0x7f) &&
        Number(data.sequence) === Number(card?.sequence)
      );
    });
    if (selector) return selector.object;
    if ((Number(card?.location) & 0x7f) === FIELD_LOCATIONS.hand) {
      const place = ordered.find(
        (hit) =>
          hit.object.userData.kind === "zone" &&
          hit.object.userData.placeSelection &&
          hit.object.userData.selectable,
      );
      if (place) return place.object;
    }
  }
  return first || null;
}

/** Card stack body is grounded; native y=1.5 remains a movement anchor only. */
export function cardStackHeight(count) {
  const total = Math.max(0, Math.floor(Number(count) || 0));
  return {
    base: 0.035,
    height: total ? Math.max(0.09, (total - 1) * 0.11 + 0.09) : 0,
  };
}

export function sceneCameraSettings(
  sceneId = "duel-city",
  aspect = 16 / 9,
  enabled = true,
) {
  aspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const city = enabled && ["duel-city", "light-court"].includes(sceneId) && aspect >= 1.4;
  const nativeFov = authoredFieldOfView(sceneId, aspect, enabled);
  return {
    position: city ? [0, 88, -47] : [0, 95, -37],
    angle: city ? 62 : 70,
    // Desktop follows CameraManager.BattleFieldOfView, including its native
    // lower-edge hand crop. Only narrow browser layouts need a fit adjustment.
    fov:
      aspect >= 1.4
        ? nativeFov
        : (Math.atan((Math.tan((nativeFov * DEG) / 2) * (16 / 9)) / aspect) *
            2) /
          DEG,
    city,
  };
}
function authoredFieldOfView(sceneId, aspect, enabled) {
  const basis = enabled ? SCENES[sceneId]?.fov || 38 : 30;
  return (
    basis +
    THREE.MathUtils.clamp((aspect - 16 / 9) / (32 / 9 - 16 / 9), 0, 1) *
      (basis === 30 ? 3 : 2)
  );
}

function world(position) {
  return new THREE.Vector3(position[0], position[1], -position[2]);
}
function zoneKey(player, location, sequence) {
  return `${player}:${location & 0x7f}:${sequence}`;
}
function ease(t) {
  return 1 - Math.pow(1 - t, 3);
}

// The same bevel profile and baked directional shading as DuelSceneGeometry.
const CITY_INSTRUMENT_BUFFERS = new Map();
let instrumentLoading=null;
async function preloadNativeInstruments(fetcher) {
  if(instrumentLoading)return instrumentLoading;
  instrumentLoading=(async()=>{
    const metadataResponse=await fetcher('/assets/duel-scenes/native-instruments.json',{credentials:'same-origin'});
    if(!metadataResponse.ok)throw new Error('原生场地仪器数据无法载入');
    const metadata=await metadataResponse.json();
    if(metadata.schema!==1||!Array.isArray(metadata.parts))throw new Error('原生场地仪器格式不受支持');
    const response=await fetcher('/assets/duel-scenes/native-instruments.bin',{credentials:'same-origin'});
    if(!response.ok)throw new Error('原生场地仪器顶点无法载入');
    const buffer=await response.arrayBuffer();if(buffer.byteLength>64000000)throw new Error('原生场地仪器数据过大');
    const decoded=new Map();
    for(const part of metadata.parts) {
      if(!Number.isInteger(part.kind)||part.kind<0||part.kind>3)throw new Error('原生场地仪器类别无效');
      const attributes={};
      for(const [name,data] of Object.entries(part.attributes)) {
        if(!Number.isInteger(data.offset)||data.offset<0||data.offset%4||!Number.isInteger(data.length)||data.length<0||data.offset+data.length*4>buffer.byteLength)throw new Error('原生场地仪器顶点无效');
        attributes[name]={array:new Float32Array(buffer,data.offset,data.length),itemSize:data.itemSize};
      }
      if(!decoded.has(part.kind))decoded.set(part.kind,[]);
      decoded.get(part.kind).push({name:part.name,attributes,boundingSphere:new THREE.Sphere(new THREE.Vector3(...part.sphere.center),part.sphere.radius)});
    }
    for(const [kind,parts] of decoded)CITY_INSTRUMENT_BUFFERS.set(kind,parts);
  })();return instrumentLoading;
}
class Surface {
  constructor(tint, cell, emissive = false, glint = 0) {
    this.positions = [];
    this.colors = [];
    this.uvs = [];
    this.normals = [];
    this.tint = new THREE.Color(...tint);
    this.cell = cell;
    this.emissive = emissive;
    this.glint = glint;
  }
  quad(a, b, c, d, weights = [1, 1, 1, 1]) {
    // The field has thousands of bevel quads. Compute the same baked normal
    // once per quad without allocating seven temporary Vector3 objects.
    const v = [a, b, c, d],
      abx=b[0]-a[0], aby=b[1]-a[1], abz=b[2]-a[2],
      acx=c[0]-a[0], acy=c[1]-a[1], acz=c[2]-a[2],
      nx=aby*acz-abz*acy, ny=abz*acx-abx*acz, nz=abx*acy-aby*acx,
      normalLength=Math.hypot(nx,ny,nz)||1,
      normal=[nx/normalLength,ny/normalLength,nz/normalLength],
      light=Math.max(0,(-.3*normal[0]+normal[1]-.35*normal[2])/Math.hypot(-.3,1,-.35)),
      specular=Math.pow(Math.max(0,(-.16*normal[0]+.92*normal[1]-.48*normal[2])/Math.hypot(-.16,.92,-.48)),20);
    for (const i of [0, 2, 1, 0, 3, 2]) {
      const p = v[i],
        weight = this.emissive ? weights[i] : Math.min(weights[i], 1);
      const shade = Math.min(
        1,
        Math.max(
          0,
          weight *
            (this.emissive
              ? 1
              : 0.63 +
                0.34 * light + this.glint * specular),
        ),
      );
      this.positions.push(p[0], p[1], -p[2]);
      this.normals.push(normal[0], normal[1], -normal[2]);
      this.colors.push(
        this.tint.r * shade,
        this.tint.g * shade,
        this.tint.b * shade,
      );
      let u, vv;
      if (Math.abs(normal[1]) > 0.5) {
        u = p[0] / 8 + 0.5;
        vv = p[2] / 8 + 0.5;
      } else if (Math.abs(normal[0]) > Math.abs(normal[2])) {
        u = p[2] / 8 + 0.5;
        vv = p[1] / 8 + 0.1;
      } else {
        u = p[0] / 8 + 0.5;
        vv = p[1] / 8 + 0.1;
      }
      this.uvs.push(
        (this.cell % 4) * 0.25 + 0.004 + THREE.MathUtils.clamp(u, 0, 1) * 0.242,
        (3 - Math.floor(this.cell / 4)) * 0.25 +
          0.004 +
          THREE.MathUtils.clamp(vv, 0, 1) * 0.242,
      );
    }
  }
  ring(inner, outer, bottom, top, bevel, segments = 160, center = [0, 0, 0]) {
    bevel = Math.min(bevel, (outer - inner) * 0.4, (top - bottom) * 0.4);
    const profile = [
      [inner + bevel, top],
      [outer - bevel, top],
      [outer, top - bevel],
      [outer, bottom + bevel],
      [outer - bevel, bottom],
      [inner + bevel, bottom],
      [inner, bottom + bevel],
      [inner, top - bevel],
    ];
    const point = (p, a) => [
      center[0] + Math.cos(a) * p[0],
      center[1] + p[1],
      center[2] + Math.sin(a) * p[0],
    ];
    for (let segment = 0; segment < segments; segment++) {
      const a = (segment * Math.PI * 2) / segments,
        b = ((segment + 1) * Math.PI * 2) / segments;
      for (let edge = 0; edge < profile.length; edge++) {
        const next = profile[(edge + 1) % profile.length],
          current = profile[edge];
        let currentShade = 1,
          nextShade = 1;
        if (edge === 1) {
          currentShade = 1.12;
          nextShade = 1.02;
        } else if (edge === 2) nextShade = 0.8;
        else if (edge >= 3 && edge <= 5) currentShade = nextShade = 0.8;
        else if (edge === 6) {
          currentShade = 0.8;
          nextShade = 0.95;
        } else if (edge === 7) {
          currentShade = 0.95;
          nextShade = 1.1;
        }
        this.quad(
          point(current, a),
          point(current, b),
          point(next, b),
          point(next, a),
          [currentShade, currentShade, nextShade, nextShade],
        );
      }
    }
  }
  box(center, size, bevel = 0.003, yaw = 0) {
    const half = size.map((v) => v * 0.5);
    bevel = Math.min(bevel, half[1] * 0.7, Math.min(half[0], half[2]) * 0.45);
    const cut = Math.min(Math.min(half[0], half[2]) * 0.4, bevel * 2);
    const outline = (x, z, c) => [
      [-x, -z + c],
      [-x, z - c],
      [-x + c, z],
      [x - c, z],
      [x, z - c],
      [x, -z + c],
      [x - c, -z],
      [-x + c, -z],
    ];
    const outer = outline(half[0], half[2], cut),
      inset = outline(half[0] - bevel, half[2] - bevel, cut * 0.7);
    const point = (p, y) => [
      center[0] + p[0] * Math.cos(yaw * DEG) + p[1] * Math.sin(yaw * DEG),
      center[1] + y,
      center[2] + p[1] * Math.cos(yaw * DEG) - p[0] * Math.sin(yaw * DEG),
    ];
    for (let edge = 0; edge < 8; edge++) {
      const next = (edge + 1) % 8,
        a = point(inset[edge], -half[1]),
        b = point(inset[next], -half[1]),
        c = point(outer[edge], -half[1] + bevel),
        d = point(outer[next], -half[1] + bevel),
        e = point(outer[edge], half[1] - bevel),
        f = point(outer[next], half[1] - bevel),
        g = point(inset[edge], half[1]),
        h = point(inset[next], half[1]);
      this.quad(a, b, d, c, [0.8, 0.8, 0.84, 0.84]);
      this.quad(c, d, f, e, [0.84, 0.84, 1, 1]);
      this.quad(e, f, h, g, [1.02, 1.02, 1.12, 1.12]);
      this.quad([center[0], center[1] + half[1], center[2]], g, h, h);
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(this.positions, 3),
    );
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    g.computeBoundingSphere();
    return g;
  }
}

function buildCityInstrument(kind, atlas, own,placeholder=false) {
  const cached=CITY_INSTRUMENT_BUFFERS.get(kind);
  if(cached) {
    const root=new THREE.Group();
    for(const part of cached) {
      const geometry=own(new THREE.BufferGeometry());
      for(const [name,data] of Object.entries(part.attributes))geometry.setAttribute(name,new THREE.BufferAttribute(data.array,data.itemSize));
      geometry.boundingSphere=part.boundingSphere.clone();
      const material=own(new THREE.MeshBasicMaterial({map:atlas,vertexColors:true,side:THREE.DoubleSide}));
      root.add(new THREE.Mesh(geometry,material));if(part.name==='glow')root.userData.glowIndex=root.children.length-1;
    }
    root.scale.setScalar(1.45);return root;
  }
  if(placeholder) {
    const root=new THREE.Group(),mesh=new THREE.Mesh(own(new THREE.RingGeometry(1.9,2.2,32)),own(new THREE.MeshBasicMaterial({color:0xa3b9c6,side:THREE.DoubleSide})));
    mesh.rotation.x=-Math.PI/2;mesh.position.y=.14;root.add(mesh);root.userData.glowIndex=0;root.scale.setScalar(1.45);return root;
  }
  const root = new THREE.Group(),
    parts = {
      body: new Surface([0.96, 0.98, 1], 0, false, 0.07),
      base: new Surface([0.91, 0.95, 0.98], 7, false, 0.035),
      recess: new Surface([0.57, 0.67, 0.74], 4, false, 0.02),
      screen: new Surface(
        kind === 2
          ? [0.75, 0.86, 0.98]
          : kind === 3
            ? [0.86, 0.78, 0.95]
            : [0.97, 0.99, 1],
        2,
        false,
        0.025,
      ),
      trim: new Surface([0.84, 0.92, 0.99], 1, false, 0.1),
      glow: new Surface([1, 1, 1], 10, true),
    };
  const { body, base, recess, screen, trim, glow } = parts;
  base.ring(0, 2.25, 0.035, 0.135, 0.03);
  body.ring(kind >= 2 ? 1.485 : 0, 2.225, 0.125, 0.265, 0.035);
  trim.ring(2.18, 2.214, 0.238, 0.277, 0.009);
  if (kind >= 2) {
    body.ring(1.485, 2.16, 0.257, 0.466, 0.047);
    trim.ring(2.017, 2.174, 0.438, 0.526, 0.022);
    recess.ring(1.97, 2.017, 0.487, 0.503, 0.004);
    body.ring(1.617, 1.973, 0.468, 0.496, 0.008);
    trim.ring(1.944, 1.961, 0.5, 0.512, 0.003);
    recess.ring(1.414, 1.485, 0.172, 0.487, 0.02);
    trim.ring(1.427, 1.556, 0.449, 0.522, 0.021);
    recess.ring(1.552, 1.617, 0.481, 0.513, 0.008);
    glow.ring(1.558, 1.603, 0.517, 0.531, 0.003);
    screen.ring(0, 1.414, 0.166, 0.186, 0.006);
  } else {
    body.ring(1.625, 2.16, 0.26, 0.466, 0.05);
    trim.ring(2.017, 2.174, 0.438, 0.533, 0.025);
    recess.ring(1.96, 2.014, 0.502, 0.513, 0.003);
    glow.ring(1.99, 2.014, 0.516, 0.529, 0.002);
    body.ring(1.641, 1.966, 0.476, 0.506, 0.008);
    trim.ring(1.947, 1.963, 0.509, 0.519, 0.003);
    trim.ring(1.626, 1.675, 0.488, 0.519, 0.007);
    screen.ring(0, 1.642, 0.475, 0.492, 0.008);
    for (let index = 0; index < 48; index++) {
      const major = index % 4 === 0,
        a = index * 7.5 * DEG,
        r = major ? 1.823 : 1.87;
      trim.box(
        [Math.cos(a) * r, 0.516, Math.sin(a) * r],
        [major ? 0.048 : 0.026, 0.012, major ? 0.218 : 0.11],
        0.0024,
        90 - index * 7.5,
      );
    }
    for (const side of [-1, 1]) {
      for (let fin = -1; fin <= 1; fin++)
        trim.box(
          [fin * 0.12, 0.509, side * 1.39],
          [0.055, 0.013, fin === 0 ? 0.22 : 0.15],
        );
      trim.box([0, 0.509, side * 1.275], [0.4, 0.013, 0.018]);
    }
  }
  const count = kind >= 2 ? 8 : 4,
    radius = kind >= 2 ? 1.82 : 2.093,
    height = kind >= 2 ? 0.489 : 0.514;
  for (let index = 0; index < count; index++) {
    const angle = ((index * 360) / count + (kind >= 2 ? 22.5 : 45)) * DEG,
      center = [Math.cos(angle) * radius, 0, Math.sin(angle) * radius];
    recess.ring(0, 0.078, height - 0.015, height + 0.016, 0.007, 16, center);
    trim.ring(0, 0.052, height + 0.012, height + 0.038, 0.006, 16, center);
  }
  const buffers=[];
  for (const [name, surface] of Object.entries(parts)) {
    const material = own(
      new THREE.MeshBasicMaterial({
        map: atlas,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    );
    const geometry=own(surface.geometry()),mesh = new THREE.Mesh(geometry, material);
    buffers.push({name,attributes:Object.fromEntries(Object.entries(geometry.attributes).map(([key,attribute])=>[key,{array:attribute.array,itemSize:attribute.itemSize}])),boundingSphere:geometry.boundingSphere.clone()});
    root.add(mesh);
    // Keep template metadata scalar. Object3D.clone serializes userData;
    // storing the mesh here would copy its complete vertex arrays as JSON.
    if (name === "glow") root.userData.glowIndex = root.children.length-1;
  }
  // Reusing immutable native vertex buffers avoids rebuilding the exact same
  // bevels each time a duel, replay or renderer setting creates a new scene.
  // Each scene still owns its geometry attributes, GPU uploads and materials.
  CITY_INSTRUMENT_BUFFERS.set(kind,buffers);
  root.scale.setScalar(1.45);
  return root;
}
export function nativeInstrumentGeometryData(kind) {
  if(!CITY_INSTRUMENT_BUFFERS.has(kind)) {
    const temporary=buildCityInstrument(kind,null,value=>value);
    for(const mesh of temporary.children){mesh.geometry.dispose();mesh.material.dispose();}
  }
  return CITY_INSTRUMENT_BUFFERS.get(kind);
}

/**
 * Mount a self-contained WebGL field. Call dispose before replacing its host.
 * onCard(card, {player, zone, location, sequence, actions}) and onZone(reference)
 * use the original engine player indices, regardless of the viewer's camera.
 */
export function mountDuelScene(host, options = {}) {
  if (!host || typeof host.appendChild !== "function")
    throw new TypeError("需要场地容器");
  const mountCleanup=[];
  let cancelMount=()=>{};
  try {
    return createDuelScene(host,options,mountCleanup,cancel=>{cancelMount=cancel;});
  } catch(error) {
    cancelMount();
    for(const cleanup of mountCleanup.reverse()){try{cleanup();}catch{}}
    throw error;
  }
}
function createDuelScene(host,options,mountCleanup,setMountCancel) {
  let presentationHoldAt=null,presentationHoldRawAt=null,presentationHoldTotal=0,activeConfirmList=null,activeSummonCutin=null;
  const rawPresentationNow = () => options.presentationClock?.now() ?? performance.now(),
    presentationNow = () => presentationHoldAt??rawPresentationNow()-presentationHoldTotal,
    playbackRate = () => options.presentationClock ? 1 : Number(state?.playback_speed)||1;
  let disposed = false,
    contextLost = false,
    contextRestoring = false,
    state = null,
    viewer = 0,
    sceneId = SCENES[options.sceneId] ? options.sceneId : "duel-city",
    animationFrame = 0,
    lastTime = presentationNow(),
    lastRenderTime = 0,
    renderCadenceTime = null,
    renderCadenceLimit = null,
    frameErrorReported = false,
    fpsAt = performance.now(),
    fpsFrames = 0,
    lastEvent = 0,
    lastDuelId = null,
    hovered = null,
    hoverTarget = null,
    pressedTarget = null,
    focusIndex = -1,
    selectableActionIds = null,
    placeSelectionMode = false;
  const resources = new Set(),
    textures = new Map(),
    cachedTextures = new WeakSet(),
    videos = new Map(),
    cards = new Map(),
    zones = new Map(),
    fixtures = new Map(),
    piles = new Map(),
    effects = [],
    retiringCards = new Set(),
    movementGhosts = new Map(),
    pileTimelineEffects = new Set(),
    movementSounds = new Set(),
    chainMarkers = new Map(),
    targetCues = [],
    deferredEffects = [],
    presentationQueue = [];
  setMountCancel(()=>{disposed=true;});
  mountCleanup.push(()=>{for(const value of resources){try{value.dispose?.();}catch{}}resources.clear();});
  let nextPresentationAt = 0, infoHeld=false, openingConsumed=false,attackDeclaration=null,
    lifePointBase=[8000,8000],lifePointLastNotification='',lifePointIdleNotified=false,presentationNeedsRender=true,
    summonContext={},landingCameraShake=null,confirmationCamera=null,chainResolution=null;
  const chainPresentationLinks=new Map();
  const lifePointSequences=[];
  function notifyPresentationCard(card,at,event) {
    if(!Number(card?.code))return;
    try {options.onPresentationCard?.({card:{...card},at:at?{...at}:undefined,event});}
    catch(error) {try {options.onError?.(error);} catch {}}
  }
  function normalizeLifePoints(value) {return Math.min(99999999,Math.max(0,Math.trunc(Number(value)||0)));}
  function resetLifePoints(next=state) {
    lifePointBase=(next?.players||[]).map((player,index)=>normalizeLifePoints(player.lp??next?.initial_lp?.[index]??8000));
    for(const sequence of lifePointSequences)sequence.popup?.remove();
    lifePointSequences.length=0;lifePointLastNotification='';lifePointIdleNotified=false;
  }
  function presentedLifePoints(now=presentationNow(),notify=false) {
    // A static LP panel needs no per-frame detail objects or JSON signature.
    // Keep returning a copy so consumers cannot mutate the scene's LP base.
    if(!lifePointSequences.length&&(!notify||lifePointIdleNotified))return lifePointBase.slice();
    const idle=!lifePointSequences.length;
    const rate=playbackRate(),values=lifePointBase.slice(),details=values.map(()=>({scale:1,delta:0,progress:1,color:'#FFFFFF'}));
    for(const sequence of lifePointSequences) {
      const elapsed=(now-sequence.start)*rate-1100;
      if(elapsed<0)continue;
      const t=Math.min(1,elapsed/1200),progress=1-(1-t)**2;
      values[sequence.player]=normalizeLifePoints(sequence.from+(sequence.to-sequence.from)*progress);
      const base=sequence.delta>0?NATIVE_LP_COLORS.recover:NATIVE_LP_COLORS.damage,
        blend=elapsed<100?1-(1-elapsed/100)**2:elapsed<1000?1:(1-Math.min(1,(elapsed-1000)/200))**2,
        rgb=[1,3,5].map(offset=>{const component=parseInt(base.slice(offset,offset+2),16);return Math.round(255+(component-255)*blend);});
      details[sequence.player]={delta:sequence.delta,progress:t,color:`rgb(${rgb.join(',')})`,scale:elapsed<200?1+.3*(1-(1-elapsed/200)**2):elapsed<1000?1.3:1.3-.3*(1-(1-Math.min(1,(elapsed-1000)/200))**2)};
    }
    while(lifePointSequences.length&&(now-lifePointSequences[0].start)*rate>=2300) {
      const sequence=lifePointSequences.shift();sequence.popup?.remove();lifePointBase[sequence.player]=normalizeLifePoints(sequence.to);
    }
    if(notify) {
      const signature=JSON.stringify([values,details]);
      if(signature!==lifePointLastNotification){lifePointLastNotification=signature;options.onLifePointsChange?.(values,details);}
      lifePointIdleNotified=idle;
    }
    return values;
  }
  function animateLifePoints(event,now) {
    const player=Number(event.player);if(player!==0&&player!==1)return;
    lifePointIdleNotified=false;
    const previous=lifePointSequences.filter(sequence=>sequence.player===player).at(-1)?.to??lifePointBase[player],
      delta=event.type==='recover'?Number(event.value):event.type==='lp'?Number(event.value)-previous:-Number(event.value),
      target=Number.isFinite(Number(event.resulting_lp))?Number(event.resulting_lp):previous+delta;
    const sequence={player,start:now,from:previous,to:normalizeLifePoints(target),delta,event:{...event},countSoundPlayed:false};
    if(event.type==='damage'||event.type==='cost'||event.type==='lp'&&delta<0)sound('cost',event);
    if(presentationEnabled(state,'effect')) {
      sequence.popup=document.createElement('div');sequence.popup.className='native-life-point-delta';
      Object.assign(sequence.popup.style,{position:'absolute',pointerEvents:'none',zIndex:'30',lineHeight:'1',whiteSpace:'nowrap',fontFamily:'FightClientLP, FightClientMedium, sans-serif',fontWeight:'700',transformOrigin:'center'});
      sequence.popup.setAttribute('aria-hidden','true');host.appendChild(sequence.popup);
    }
    lifePointSequences.push(sequence);
  }
  function updateLifePointPopups(now) {
    if(!lifePointSequences.length)return;
    const viewport=measureDuelViewport(host),rate=playbackRate();
    for(const sequence of lifePointSequences) {
      if(!sequence.countSoundPlayed&&(now-sequence.start)*rate>=1100){sequence.countSoundPlayed=true;sound(sequence.delta>0?'recover':'damage',sequence.event);}
      if(!sequence.popup)continue;
      const pose=nativeLifePointPopupPose(sideFor(sequence.player),sequence.delta,(now-sequence.start)*rate,viewport.width,viewport.height,state?.scene_enabled!==false);
      if(!pose.visible){sequence.popup.remove();sequence.popup=null;continue;}
      sequence.popup.textContent=pose.text;
      Object.assign(sequence.popup.style,{left:`${pose.x}px`,top:`${pose.y}px`,fontSize:`${pose.fontSize}px`,color:pose.color,opacity:String(pose.opacity),transform:`translate(-50%,-50%) scale(${pose.scale})`});
    }
  }
  let handLayout = { scale: 1, shift: 0 },
    handPan = 0,
    handDrag = null,
    suppressHandClick = false;
  const own = (value) => {
    resources.add(value);
    return value;
  };
  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    alpha: false,
    powerPreference: "high-performance",
  });
  mountCleanup.push(()=>renderer.forceContextLoss());
  mountCleanup.push(()=>renderer.dispose());
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.autoClear = false;
  renderer.setClearColor(0xb9d3df, 1);
  const canvas = renderer.domElement;
  mountCleanup.push(()=>canvas.remove());
  canvas.style.cssText =
    "display:block;width:100%;height:100%;touch-action:none;outline:none;";
  canvas.tabIndex = 0;
  canvas.setAttribute(
    "aria-label",
    "三维决斗场地，方向键切换卡片，回车查看或选择",
  );
  host.appendChild(canvas);
  const live = document.createElement("span");
  mountCleanup.push(()=>live.remove());
  live.setAttribute("aria-live", "polite");
  live.style.cssText =
    "position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;";
  host.appendChild(live);
  const fps=document.createElement('span');fps.className='native-scene-fps';fps.hidden=true;
  mountCleanup.push(()=>fps.remove());
  host.appendChild(fps);
  const scene = new THREE.Scene(),
    background = new THREE.Scene(),
    backgroundCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  backgroundCamera.position.z = 1;
  const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 2000),
    raycaster = new THREE.Raycaster(),
    pointer = new THREE.Vector2();
  // Native BlackInOut darkens the field beneath the DuelOverlay3D card.
  const activationBackdrop=new THREE.Mesh(own(new THREE.PlaneGeometry(2,2)),own(new THREE.MeshBasicMaterial({color:0x000000,transparent:true,opacity:0,depthTest:false,depthWrite:false})));
  activationBackdrop.userData.kind='activation-backdrop';activationBackdrop.renderOrder=1000;activationBackdrop.visible=false;scene.add(activationBackdrop);
  const postprocessing = mountNativeDuelAntialias(renderer, scene, camera, background, backgroundCamera, options.antialias);
  mountCleanup.push(()=>postprocessing.dispose());
  const bgGeometry = own(new THREE.PlaneGeometry(2, 2)),
    bgMaterial = own(
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false }),
    );
  background.add(new THREE.Mesh(bgGeometry, bgMaterial));
  let backgroundImage = null;
  const loader = new THREE.TextureLoader();
  const textureSources = options.textureSources || DUEL_TEXTURE_SOURCES;
  const sourceSubscriptions = new Set();
  const cancelTextureSources = () => {
    for (const cancel of sourceSubscriptions) cancel();
    sourceSubscriptions.clear();
  };
  mountCleanup.push(cancelTextureSources);
  const textureWaiters = new Map();
  function textureReady(texture) {
    texture.userData.assetReady = true;
    for (const callback of textureWaiters.get(texture) || []) callback(texture);
    textureWaiters.delete(texture);
  }
  function afterTexture(texture, callback) {
    if (texture.userData.assetReady) callback(texture);
    else {
      if (!textureWaiters.has(texture)) textureWaiters.set(texture, []);
      textureWaiters.get(texture).push(callback);
    }
  }
  function bindMaterialTexture(material, texture) {
    if(material.map===texture)return;
    material.map=texture;material.needsUpdate=true;
  }
  function loadTexture(url, fallback, initial) {
    // Native effect helpers also request faces through this loader. Keep them
    // on the same variant and size as the field cards so one image serves both.
    const cardSource = typeof url === 'string' && /^\/card-image\/([1-9]\d*)(?:\?(.*))?$/.exec(url);
    if (cardSource) {
      const query = new URLSearchParams(originalResourceURL(imageURL(cardSource[1])).split('?')[1]);
      for (const [key,value] of new URLSearchParams(cardSource[2])) if (key !== 'width') query.set(key,value);
      url = `/card-image/${Number(cardSource[1])}?${query}`;
    }
    const sourceURL = originalResourceURL(url);
    url = publicResourceURL(url);
    const sourceKey=typeof url==='string' && url.startsWith('blob:') && typeof sourceURL==='string' && sourceURL.startsWith('/')
      ? `${sourceURL.split('#')[0]}${sourceURL.includes('?')?'&':'?'}decoded_source=${encodeURIComponent(url)}` : url;
    if (textures.has(url)) return textures.get(url);
    const ready = loaded => {
      if (disposed) {
        try { loaded.dispose(); } catch {}
        return;
      }
      loaded.colorSpace = THREE.SRGBColorSpace;
      loaded.anisotropy = Math.min(
        state?.quality===undefined?8:Number(state?.quality)>=3?8:Number(state?.quality)<2?1:4,
        renderer.capabilities.getMaxAnisotropy(),
      );
      if (typeof sourceURL==='string' && sourceURL.split('?')[0] === duelSceneBackgroundURL(sceneId)?.split('?')[0]) {
        backgroundImage = loaded.image;
        fitBackground();
      }
      textureReady(loaded);
    };
    const failed = () => {
      if (disposed) return;
      if (fallback && publicResourceURL(fallback) !== url)
        afterTexture(loadTexture(fallback, undefined, initial), substitute => {
          if (disposed) return;
          texture.image = substitute.image;
          texture.needsUpdate = true;
          textureReady(texture);
        });
      else textureReady(texture);
    };
    const cached = textureSources.lookup(sourceKey);
    let texture;
    if (cached) {
      texture = own(new THREE.Texture(cached.image));
      if (cached.image) {
        texture.needsUpdate = true;
        // Match ImageLoader's asynchronous completion, including during mount.
        Promise.resolve().then(() => ready(texture)).catch(error => reportSceneError(error,{phase:'texture',recoverable:true}));
      } else {
        let cancel;
        cancel = textureSources.subscribe(cached, image => {
          sourceSubscriptions.delete(cancel);
          if (disposed) return;
          texture.image = image;
          texture.needsUpdate = true;
          try { ready(texture); }
          catch(error) { reportSceneError(error,{phase:'texture',recoverable:true}); }
        }, () => {
          sourceSubscriptions.delete(cancel);
          failed();
        });
        sourceSubscriptions.add(cancel);
      }
    } else {
      const source = textureSources.begin(sourceKey);
      texture = own(loader.load(url, loaded => {
        // Publish the source before cleanup of a no-longer-mounted owner.
        textureSources.complete(source, loaded.image);
        ready(loaded);
      }, undefined, error => {
        textureSources.fail(source,error);
        failed();
      }));
    }
    // TextureLoader has no image until its request completes. Keep a real card
    // back while loading instead of sending an empty sampler (a white slab).
    if (initial?.image && !texture.image) {
      texture.image = initial.image;
      texture.needsUpdate = true;
    }
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.userData.assetReady??=false;
    textures.set(url, texture);
    cachedTextures.add(texture);
    return texture;
  }
  const placeholderCanvas = document.createElement("canvas");
  placeholderCanvas.width = 248;
  placeholderCanvas.height = 361;
  const placeholderContext = placeholderCanvas.getContext("2d");
  placeholderContext.fillStyle = "#b89360";
  placeholderContext.fillRect(0, 0, 248, 361);
  placeholderContext.fillStyle = "#192b3c";
  placeholderContext.fillRect(9, 9, 230, 343);
  placeholderContext.strokeStyle = "#d8bd83";
  placeholderContext.lineWidth = 3;
  placeholderContext.strokeRect(24, 24, 200, 313);
  const placeholder = own(new THREE.CanvasTexture(placeholderCanvas));
  placeholder.colorSpace = THREE.SRGBColorSpace;
  const chainResolve=createNativeChainResolve({loadTexture:url=>loadTexture(url,undefined,placeholder),onSound:sound});
  mountCleanup.push(()=>chainResolve.dispose());
  const effectApplied=createNativeEffectApplied(code=>loadTexture(imageURL(code)));
  mountCleanup.push(()=>effectApplied.dispose());
  const atlas = loadTexture(
    "/assets/duel-scenes/duel-city-field-materials-v4.png",
  );
  const back = loadTexture(DEFAULT_BACK, "/card-back.svg", placeholder);
  const fieldRoot = new THREE.Group(),
    cardRoot = new THREE.Group();
  scene.add(fieldRoot, cardRoot);
  const lightCourt = createLightDuelCourt(THREE, own);
  scene.add(lightCourt.root);
  const ground = new THREE.Mesh(
    own(new THREE.PlaneGeometry(160, 180)),
    own(
      new THREE.MeshBasicMaterial({
        colorWrite: false,
        depthWrite: true,
        side: THREE.DoubleSide,
      }),
    ),
  );
  ground.name = 'native-depth-ground';
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.015;
  fieldRoot.add(ground);
  const faceGeometry = own(new THREE.PlaneGeometry(CARD_WIDTH, CARD_HEIGHT));
  const edgeGeometry = own(
    new THREE.BoxGeometry(CARD_WIDTH, 0.09, CARD_HEIGHT),
  );
  const shadowCanvas = document.createElement("canvas");
  shadowCanvas.width = shadowCanvas.height = 128;
  const shadowContext = shadowCanvas.getContext("2d"),
    gradient = shadowContext.createRadialGradient(64, 64, 15, 64, 64, 62);
  gradient.addColorStop(0, "rgba(0,0,0,.25)");
  gradient.addColorStop(0.72, "rgba(0,0,0,.14)");
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  shadowContext.fillStyle = gradient;
  shadowContext.fillRect(0, 0, 128, 128);
  const shadowTexture = own(new THREE.CanvasTexture(shadowCanvas));
  const edgeMaterial = own(new THREE.MeshBasicMaterial({ color: 0x352d2a }));
  function plane(width, height, material, parent, position) {
    const mesh = new THREE.Mesh(
      own(new THREE.PlaneGeometry(width, height)),
      material,
    );
    mesh.rotation.x = -Math.PI / 2;
    if (position) mesh.position.copy(position);
    parent.add(mesh);
    return mesh;
  }
  function outline(width, height, thickness, material, parent, position) {
    const shape = new THREE.Shape(),
      x = width * 0.5,
      z = height * 0.5,
      hole = new THREE.Path();
    shape.moveTo(-x, -z);
    shape.lineTo(x, -z);
    shape.lineTo(x, z);
    shape.lineTo(-x, z);
    shape.closePath();
    hole.moveTo(-x + thickness, -z + thickness);
    hole.lineTo(-x + thickness, z - thickness);
    hole.lineTo(x - thickness, z - thickness);
    hole.lineTo(x - thickness, -z + thickness);
    hole.closePath();
    shape.holes.push(hole);
    const mesh = new THREE.Mesh(own(new THREE.ShapeGeometry(shape)), material);
    mesh.rotation.x = -Math.PI / 2;
    if (position) mesh.position.copy(position);
    parent.add(mesh);
    return mesh;
  }
  function textTexture(value, color = "#263e50", style = "native") {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext("2d");
    ctx.fillStyle = color;
    ctx.font = style === "cloud"
      ? `700 ${String(value).length > 2 ? 152 : 176}px "FightClientMedium", "Noto Sans SC", sans-serif`
      : '600 84px Georgia, "Noto Serif CJK SC", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(value), 256, 128, 482);
    const texture = own(new THREE.CanvasTexture(c));
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }
  function label(value, width, height, parent, position) {
    const material = own(
      new THREE.MeshBasicMaterial({
        map: textTexture(value),
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    const result = plane(width, height, material, parent, position);
    result.userData.text = String(value);
    result.userData.textColor = "#263e50";
    result.userData.textStyle = "native";
    return result;
  }
  function setLabel(mesh, value, color = mesh.userData.textColor || "#263e50", style = mesh.userData.textStyle || "native") {
    value = String(value);
    if (mesh.userData.text === value && mesh.userData.textColor === color && mesh.userData.textStyle === style) return;
    const old = mesh.material.map;
    mesh.material.map = textTexture(value, color, style);
    mesh.material.needsUpdate = true;
    mesh.userData.text = value;
    mesh.userData.textColor = color;
    mesh.userData.textStyle = style;
    old.dispose();
    resources.delete(old);
  }
  let nativeStatFontReady=false,annotationRevision=0;
  if(typeof FontFace==='function'&&document.fonts) {
    const font=new FontFace('FightClientCardStats','url(/assets/mac-card-atkdef.woff2)');
    font.load().then(loaded=>{if(disposed)return;document.fonts.add(loaded);nativeStatFontReady=true;
      for(const record of [...cards.values(),...retiringCards])if(record.annotation)record.annotation.userData.textKey=null;
      presentationNeedsRender=true;
    }).catch(error=>{if(!disposed)reportSceneError(error,{phase:'font',recoverable:true});});
  }
  function nativeNumberTexture(segments,width=8,height=2.2,{align='center',fontSize=2.415,characterSpacing=-8}={}) {
    const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=Math.round(1024*height/width);
    const ctx=canvas.getContext('2d'),pixels=canvas.width/width,baseSize=fontSize*pixels,
      font=size=>`bold ${size}px FightClientCardStats, Arial, sans-serif`;
    ctx.textBaseline='middle';ctx.textAlign='left';ctx.lineJoin='round';
    const runs=segments.map(segment=>{ctx.font=font(baseSize*segment.size);const tracking=baseSize*segment.size*characterSpacing/100,
      glyphs=Array.from(segment.text,char=>({char,width:ctx.measureText?.(char)?.width??baseSize*segment.size*(char==='/'?.2775:.3875)}));
      return {...segment,glyphs,tracking,width:glyphs.reduce((sum,glyph)=>sum+glyph.width+tracking,0)};}),
      total=runs.reduce((sum,run)=>sum+run.width,0),fit=Math.min(1,(canvas.width-16)/total);
    let x=align==='left'?0:(canvas.width-total*fit)/2;
    for(const run of runs) {
      ctx.font=font(baseSize*run.size*fit);ctx.lineWidth=baseSize*.045;ctx.strokeStyle='#000000';
      ctx.fillStyle=run.color;
      for(const glyph of run.glyphs) {
        ctx.strokeText?.(glyph.char,x,canvas.height/2);ctx.fillText(glyph.char,x,canvas.height/2);
        x+=(glyph.width+run.tracking)*fit;
      }
    }
    const texture=own(new THREE.CanvasTexture(canvas));texture.colorSpace=THREE.SRGBColorSpace;return texture;
  }
  function createCardAnnotation() {
    const root=new THREE.Group();root.name='native-card-status';root.visible=false;cardRoot.add(root);
    const power=new THREE.Group();root.add(power);
    const bg=plane(8,1.7,own(new THREE.MeshBasicMaterial({map:loadTexture('/assets/mac-duel-labels/power-point-background.png'),color:0x000000,transparent:true,opacity:2/3,depthTest:false,depthWrite:false,side:THREE.DoubleSide})),power,new THREE.Vector3());
    const text=plane(8,2.2,own(new THREE.MeshBasicMaterial({transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide})),power,new THREE.Vector3(0,.015,0));
    bg.renderOrder=40;text.renderOrder=41;
    const badges={};
    for(const [kind,iconURL] of [['level','/assets/mac-duel-labels/IconLevel.png'],['materials','/assets/mac-duel-labels/MonsterMaterialsIcon.png'],['counter','/assets/mac-card-templates/typeCounter.png']]) {
      const group=new THREE.Group();root.add(group);
      const icon=plane(1.408,1.408,own(new THREE.MeshBasicMaterial({map:loadTexture(iconURL),transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide})),group,new THREE.Vector3(-.6,.005,0));
      const number=plane(1.8,2,own(new THREE.MeshBasicMaterial({transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide})),group,new THREE.Vector3(0,.015,0));
      icon.renderOrder=40;number.renderOrder=41;badges[kind]={group,icon,number};
    }
    root.nativeElements={power,text,badges};return root;
  }
  function refreshCardAnnotation(record,cameraSettings) {
    const card=record.card,visible=['monster','spell'].includes(record.zone)&&cardFaceVisible(card,record.zone)
      &&!record.motion&&!record.activation&&!record.presentationHidden&&!record.transientActivation&&!record.transientConfirmation;
    if(!visible){if(record.annotation)record.annotation.visible=false;return;}
    // DRAW/search -> SHUFFLE_HAND can create one temporary model per card.
    // Its hand-only status is never drawn: defer the large number canvases
    // and label meshes until this model actually needs visible field labels.
    const annotation=record.annotation??(record.annotation=createCardAnnotation());
    annotation.visible=true;
    const {power,text,badges}=annotation.nativeElements,side=sideFor(card.player),closeup=state?.presentation?.closeup===true;
    annotation.position.copy(record.group.position);
    const cachedPose=annotation.nativePose;
    if(!cachedPose||cachedPose.side!==side||cachedPose.closeup!==closeup||cachedPose.city!==cameraSettings.city||cachedPose.angle!==cameraSettings.angle) {
      function place(group,offset,battleValue=false) {
        const pose=nativeCardStatusPose(side,offset,{closeup,city:battleValue&&cameraSettings.city,cameraAngle:cameraSettings.angle});
        group.position.fromArray(pose.position);group.quaternion.fromArray(pose.quaternion);
      }
      place(power,[0,0,-4.7],true);place(badges.level.group,[2.3,0,-2.8]);place(badges.materials.group,[-2,0,-2.8]);place(badges.counter.group,[2.3,0,2.8]);
      annotation.nativePose={side,closeup,city:cameraSettings.city,angle:cameraSettings.angle};
    }
    // Snapshots may reuse/mutate card objects: the update revision, as well
    // as the card and captured Battle stats, owns this cache's invalidation.
    // Camera and attack/bounce positions are still sampled every frame.
    const stats=record.attack?.stats||card,cachedData=annotation.nativeData;
    if(cachedData?.revision===annotationRevision&&cachedData.card===card&&cachedData.stats===stats&&cachedData.zone===record.zone&&cachedData.fontReady===nativeStatFontReady)return;
    annotation.nativeData={revision:annotationRevision,card,stats,zone:record.zone,fontReady:nativeStatFontReady};
    const segments=nativeCardBattleValueSegments(card,stats),
      type=Number(card.type)||0,link=Boolean(type&0x4000000),xyz=Boolean(type&0x800000),
      level=link?Number(card.link??card.level)||0:Number(xyz?card.rank??card.level:card.level)||0,
      materials=(card.materials||[]).length,counter=nativeDuelCardCounters(card)[0],baseLevel=Number(card.base_level??(xyz?card.base_rank:link?card.base_link:card.printed_level)??level),
      levelColor=level>baseLevel?'#00ffff':level<baseLevel?'#ff0000':'#ffffff',key=JSON.stringify([segments,level,levelColor,materials,counter,type,nativeStatFontReady]);
    power.visible=record.zone==='monster';
    badges.level.group.visible=record.zone==='monster'&&(card.level!==undefined||card.rank!==undefined||card.link!==undefined);
    badges.materials.group.visible=record.zone==='monster'&&xyz;
    badges.counter.group.visible=!!counter;badges.counter.group.userData.counter=counter||null;
    if(annotation.userData.textKey===key)return;
    annotation.userData.textKey=key;annotation.userData.text=segments.map(segment=>segment.text).join('');
    for(const [mesh,runs,width,height,align] of [[text,segments,8,2.2,'center'],[badges.level.number,[{text:String(level),size:1,color:levelColor}],1.8,2,'left'],[badges.materials.number,[{text:String(materials),size:1,color:'#ffffff'}],1.8,2,'left'],[badges.counter.number,[{text:counter?String(counter.count):'',size:1,color:'#ffffff'}],1.8,2,'left']]) {
      const old=mesh.material.map;mesh.material.map=nativeNumberTexture(runs,width,height,{align,characterSpacing:mesh===text?-8:0});mesh.material.needsUpdate=true;old?.dispose();resources.delete(old);
    }
    const iconURL=link?'/assets/mac-duel-labels/IconLink.png':xyz?'/assets/mac-duel-popup/typeRank.png':'/assets/mac-duel-labels/IconLevel.png';
    badges.level.icon.material.map=loadTexture(iconURL);badges.level.icon.material.needsUpdate=true;
    badges.level.icon.position.x=link?0:-.6;
    const iconHeight=link?1.364:1.408;
    if(badges.level.icon.geometry.parameters.height!==iconHeight) {
      const old=badges.level.icon.geometry;badges.level.icon.geometry=own(new THREE.PlaneGeometry(1.408,iconHeight));old.dispose();resources.delete(old);
    }
  }
  function line(from, to, width, color, opacity, parent) {
    const a = world(from),
      b = world(to),
      length = a.distanceTo(b);
    const result = new THREE.Mesh(
      own(new THREE.PlaneGeometry(width, length)),
      own(
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      ),
    );
    result.rotation.x = -Math.PI / 2;
    result.rotation.z = Math.atan2(b.x - a.x, b.z - a.z);
    result.position.copy(a.add(b).multiplyScalar(0.5));
    parent.add(result);
    return result;
  }
  const markedPositions = new Set(), courtMarkings = [];
  function addZone(side, zone, sequence) {
    const center = cardPosition(side, zone, sequence),
      key = `${side}:${zone}:${sequence}`;
    const root = new THREE.Group();
    root.position.copy(world(center));
    root.position.y = 0.039;
    fieldRoot.add(root);
    const extra = zone === "monster" && sequence >= 5,
      ink = extra ? 0xab8757 : 0x96a6b0;
    const markKey = `${center[0]}:${center[2]}`;
    if (!markedPositions.has(markKey) && (zone !== "spell" || sequence < 5))
      for (const x of [-1, 1])
        for (const z of [-1, 1]) {
          const corner = [x * 3.48, 0, z * 3.86];
          const horizontal = line(
            corner,
            [corner[0] - x * 0.98, 0, corner[2]],
            0.105,
            ink,
            extra ? 0.42 : 0.34,
            root,
          );
          const vertical = line(
            corner,
            [corner[0], 0, corner[2] - z * 0.98],
            0.105,
            ink,
            extra ? 0.42 : 0.34,
            root,
          );
          for (const mesh of [horizontal, vertical]) courtMarkings.push({
            mesh, color:ink, opacity:extra ? .42 : .34, extra,
          });
        }
    markedPositions.add(markKey);
    const selectionMaterial = own(
      new THREE.MeshBasicMaterial({
        color: 0x74daf9,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    const hit = plane(
      7.15,
      8.05,
      selectionMaterial,
      root,
      new THREE.Vector3(0, 0.01, 0),
    );
    const border = outline(
      7.15,
      8.05,
      0.15,
      own(
        new THREE.MeshBasicMaterial({
          color: 0x74daf9,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      ),
      root,
      new THREE.Vector3(0, 0.014, 0),
    );
    const disabled=new THREE.Group();disabled.name='native-disabled-field';disabled.visible=false;root.add(disabled);
    for(const direction of [-1,1]) {
      const cross=line([-2.4,0,-2.9*direction],[2.4,0,2.9*direction],.26,0xd95050,.88,disabled);
      cross.position.y=.025;
    }
    hit.userData = {
      kind: "zone",
      side,
      zone,
      sequence,
      actions: [],
      selectable: false,
      border,
      disabled,
    };
    zones.set(key, hit);
  }
  for (let side = 0; side < 2; side++) {
    for (let sequence = 0; sequence < 5; sequence++) {
      addZone(side, "monster", sequence);
      addZone(side, "spell", sequence);
    }
    // Extra zones occupy two shared physical anchors. Keep both engine references
    // available so an opponent's sequence remains correct after changing view.
    for (let sequence = 5; sequence < 7; sequence++)
      addZone(side, "monster", sequence);
    addZone(side, "spell", 5);
    addZone(side, "spell", 6);
    addZone(side, "spell", 7);
  }
  for (const [a, b] of [
    [-21.2, -12.8],
    [-4.4, 4.4],
    [12.8, 21.2],
  ]) {
    const mesh=line([a, 0.039, 0], [b, 0.039, 0], 0.071, 0x96a6b0, 0.19, fieldRoot);
    courtMarkings.push({mesh,color:0x96a6b0,opacity:.19,center:true});
  }
  function refreshCourtMarkings() {
    const starCourt=integratedSceneEnabled()&&sceneId==='light-court';
    for(const {mesh,color,opacity} of courtMarkings) {
      // The open cloud sanctuary has no permanent board marks. The separate
      // legal-place meshes remain visible only while the engine asks for input.
      mesh.visible=!starCourt;
      mesh.material.color.setHex(color);
      mesh.material.opacity=opacity;
    }
  }
  const fixtureDefinitions = [
    ["far-grave", 2, [-34, 0.025, 16], 1, "grave"],
    ["far-banish", 3, [-34, 0.025, 6], 1, "banished"],
    ["timer", 0, [-34, 0.025, -6], 0, null],
    ["phase", 1, [34, 0.025, 6], 0, null],
    ["near-banish", 3, [34, 0.025, -6], 0, "banished"],
    ["near-grave", 2, [34, 0.025, -16], 0, "grave"],
  ];
  const geometryFetcher=options.fetch||globalThis.fetch,
    instrumentReady=typeof geometryFetcher==='function'?preloadNativeInstruments(geometryFetcher):Promise.resolve();
  const instrumentTemplates = new Map();
  for (const [id, kind, position, side, zone] of fixtureDefinitions) {
    // Mirrored instruments have identical authored geometry. Share their
    // immutable buffers and materials, but retain independent transforms.
    if(!instrumentTemplates.has(kind)) instrumentTemplates.set(kind,buildCityInstrument(kind,atlas,own,typeof geometryFetcher==='function'));
    const template=instrumentTemplates.get(kind), object=template.clone(true);
    object.userData.glow=object.children[template.userData.glowIndex];
    object.position.copy(world(position));
    object.position.y -= 0.035 * 1.45;
    fieldRoot.add(object);
    const inscription = label(
      kind === 0 ? "" : kind === 1 ? "MAIN 1" : "0",
      kind < 2 ? 2.9 : 2.2,
      kind < 2 ? 1.65 : 1.3,
      object,
      new THREE.Vector3(0, kind < 2 ? 0.535 : 0.19, 0),
    );
    const hit = new THREE.Mesh(
      own(new THREE.CylinderGeometry(2.3, 2.3, 0.58, 32)),
      own(
        new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0,
          depthWrite: false,
        }),
      ),
    );
    hit.position.y = 0.32;
    object.add(hit);
    hit.userData = { kind: "fixture", id, side, zone };
    const lightInstrument=createLightDuelInstrument(THREE,kind,own);
    // Cloud geometry is authored in world units; native fixture parents carry
    // their own 1.45 scale. Preserve the existing hit, label and rule mapping.
    lightInstrument.root.scale.multiplyScalar(1/object.scale.x);
    object.add(lightInstrument.root);
    fixtures.set(id, { object, inscription, hit, side, zone, kind, lightInstrument,
      nativeInscriptionHeight:inscription.position.y,
      artwork:object.children.slice(0,template.children.length) });
    const response = new THREE.Mesh(
      own(new THREE.RingGeometry(1.9, 2.12, 64)),
      own(
        new THREE.MeshBasicMaterial({
          color: 0x76d9ef,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      ),
    );
    response.rotation.x = -Math.PI / 2;
    response.position.y = kind < 2 ? 0.55 : 0.21;
    object.add(response);
    fixtures.get(id).response = response;
  }
  function refreshFixtureAppearance(enabled=integratedSceneEnabled(),readySides=originalAppearance.readySides) {
    const cloud=enabled && sceneId==='light-court';
    for(const fixture of fixtures.values()) {
      const actual=fixture.side===0?viewer:1-viewer,
        visible=!fixture.zone||enabled||!readySides.includes(actual);
      for(const mesh of fixture.artwork)mesh.visible=visible && !cloud;
      fixture.lightInstrument.root.visible=visible && cloud;
      fixture.inscription.visible=visible && fixture.kind!==0;
      fixture.inscription.position.y=cloud?fixture.lightInstrument.inscriptionHeight:fixture.nativeInscriptionHeight;
      fixture.inscription.material.color.setHex(0xffffff);
      setLabel(fixture.inscription,fixture.inscription.userData.text,cloud?'#263248':'#263e50',cloud?'cloud':'native');
      fixture.response.visible=visible && !cloud;
    }
  }
  const originalAppearance=mountNativeDuelAppearance(scene,{three:THREE,fetch:options.fetch,onError:options.onError,onChange:({readySides,enabled})=>{
    refreshGroundVisibility(enabled,readySides);
    refreshFixtureAppearance(enabled,readySides);
  }});
  mountCleanup.push(()=>originalAppearance.dispose());
  const ready=instrumentReady.then(()=>{
    if(disposed||typeof geometryFetcher!=='function')return;
    instrumentTemplates.clear();
    for(const [id,kind] of fixtureDefinitions) {
      const fixture=fixtures.get(id);if(!instrumentTemplates.has(kind))instrumentTemplates.set(kind,buildCityInstrument(kind,atlas,own));
      const template=instrumentTemplates.get(kind),replacement=template.clone(true);
      for(const mesh of fixture.artwork)fixture.object.remove(mesh);
      fixture.artwork=[...replacement.children];for(const mesh of fixture.artwork)fixture.object.add(mesh);
      fixture.object.userData.glow=fixture.artwork[template.userData.glowIndex];
    }
    refreshFixtureAppearance();
  }).catch(error=>{if(!disposed)options.onError?.(error);});
  const infoRoot=new THREE.Group(),infoLabels=[0,1].map(side=>({
    totals:label('',18,3,infoRoot,world([side===0?26:-26,6,side===0?-29:29])),
    summons:label('',18,3,infoRoot,world([side===0?26:-26,3,side===0?-29:29]))
  }));infoRoot.name='native-held-information';infoRoot.visible=false;scene.add(infoRoot);
  function refreshHeldInformation() {
    infoRoot.visible=infoHeld;
    if(!infoHeld||!state)return;
    for(const [side,labels] of infoLabels.entries()) {
      const player=state.players[side===0?viewer:1-viewer],zones=player?.zones||{},atk=(zones.monster||[]).reduce((sum,card)=>sum+(card.code&&(card.position&1)?Math.max(0,Number(card.atk)||0):0),0);
      setLabel(labels.totals,`总 ATK ${atk}`);
      labels.summons.visible=Number.isInteger(player?.summon_count)&&Number.isInteger(player?.special_summon_count);
      if(labels.summons.visible)setLabel(labels.summons,`召唤 ${player.summon_count} · 特召 ${player.special_summon_count}`);
      labels.totals.quaternion.copy(camera.quaternion);labels.summons.quaternion.copy(camera.quaternion);
    }
  }
  function configureCamera() {
    const { position, angle, fov } = sceneCameraSettings(
      sceneId,
      camera.aspect,
      state?.scene_enabled !== false,
    );
    camera.position.copy(world(position));
    camera.lookAt(
      camera.position
        .clone()
        .add(
          new THREE.Vector3(0, -Math.sin(angle * DEG), -Math.cos(angle * DEG)),
        ),
    );
    camera.fov = fov;
    camera.userData.authoredFov = authoredFieldOfView(
      sceneId,
      camera.aspect,
      state?.scene_enabled !== false,
    );
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    // Budget the actual native card polygons, including the lower corners.
    // Keep one projection for field, cards and rays; never stretch the court.
    let extent = 1;
    for (let player = 0; camera.aspect < 1.4 && player < 2; player++) {
      const count = Math.min(
        state?.players?.[player]?.zones?.hand?.length || 0,
        10,
      );
      for (let sequence = 0; sequence < count; sequence++) {
        const pose = cardPose(
          player === viewer ? 0 : 1,
          "hand",
          sequence,
          count,
          {
            city: sceneCameraSettings(
              sceneId,
              camera.aspect,
              state?.scene_enabled !== false,
            ).city,
            fov: camera.userData.authoredFov,
          },
        );
        for (const point of poseCorners(pose)) {
          const projected = point.project(camera);
          extent = Math.max(extent, Math.abs(projected.y) / 0.965);
        }
      }
    }
    if (extent > 1) {
      camera.fov = (Math.atan(Math.tan((fov * DEG) / 2) * extent) * 2) / DEG;
      camera.updateProjectionMatrix();
    }
    const nearCount = state?.players?.[viewer]?.zones?.hand?.length || 0;
    handPan =
      nearCount > 10
        ? THREE.MathUtils.clamp(
            handPan,
            -(nearCount - 1) * 2,
            (nearCount - 1) * 2,
          )
        : 0;
    if (nearCount <= 10) handDrag = null;
    handLayout = calculateHandLayout(nearCount);
    for (const record of cards.values())
      record.target = cardTarget(record.card, record.zone, record.count);
  }
  function integratedSceneEnabled() {
    return state?.scene_enabled !== false && Boolean(SCENES[sceneId]?.image);
  }
  function courtFeedbackColor(native, player = viewer, selected = false) {
    if (sceneId !== 'light-court' || !integratedSceneEnabled()) return native;
    return selected ? 0xefc574 : Number(player) === viewer ? 0xf2e8cb : 0xe6aaa7;
  }
  function courtEffectColor(native, player = viewer) {
    if (sceneId !== 'light-court' || !integratedSceneEnabled()) return native;
    if (Number(player) !== viewer) return 0xe6aaa7;
    return native === 0xb692eb ? 0xd9c5ed : 0xefcb8b;
  }
  function refreshGroundVisibility(enabled=integratedSceneEnabled(),readySides=originalAppearance.readySides) {
    // Star Court supplies its own floor and a visible base below y=0. The
    // legacy depth-only plane would erase that base, including its side rim.
    ground.visible=!(enabled && sceneId==='light-court') && (enabled || readySides.length<2);
  }
  function poseCorners(pose) {
    const rotation = new THREE.Quaternion().fromArray(pose.quaternion),
      position = new THREE.Vector3(...pose.position);
    return [
      [-CARD_WIDTH / 2, -CARD_HEIGHT / 2],
      [-CARD_WIDTH / 2, CARD_HEIGHT / 2],
      [CARD_WIDTH / 2, CARD_HEIGHT / 2],
      [CARD_WIDTH / 2, -CARD_HEIGHT / 2],
    ].map(([x, z]) =>
      new THREE.Vector3(x, 0.056, z).applyQuaternion(rotation).add(position),
    );
  }
  function calculateHandLayout(count) {
    if (!count || count > 10) return { scale: 1, shift: 0 };
    const v = measureDuelViewport(host),
      points = [],
      cardRanges = [];
    let top = v.height,
      bottom = 0,
      left = 12,
      right = v.width - 12;
    const city = sceneCameraSettings(
      sceneId,
      camera.aspect,
      state?.scene_enabled !== false,
    ).city;
    for (let sequence = 0; sequence < Math.min(count, 80); sequence++) {
      const pose = cardPose(0, "hand", sequence, count, {
        city,
        fov: camera.userData.authoredFov,
      });
      let cardLeft = Infinity,
        cardRight = -Infinity;
      for (const point of poseCorners(pose)) {
        const local = point.clone().applyMatrix4(camera.matrixWorldInverse),
          projected = point.project(camera);
        const y = (1 - projected.y) * v.height * 0.5;
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        points.push({
          x: (projected.x + 1) * v.width * 0.5,
          anchor: pose.position[0],
          slope:
            (v.width * 0.5 * camera.projectionMatrix.elements[0]) / -local.z,
        });
        cardLeft = Math.min(cardLeft, (projected.x + 1) * v.width * 0.5);
        cardRight = Math.max(cardRight, (projected.x + 1) * v.width * 0.5);
      }
      cardRanges.push({ left: cardLeft, right: cardRight });
    }
    const parent = host.parentElement || host.parent;
    for (const element of parent?.querySelectorAll?.(
      ".native-lp.near, .native-duel-controls, #native-card-info",
    ) || []) {
      const r = element.getBoundingClientRect?.();
      if (!r?.width || !r?.height || element.hidden) continue;
      const a = duelClientPoint(v, r.left, r.top),
        b = duelClientPoint(
          v,
          r.right ?? r.left + r.width,
          r.bottom ?? r.top + r.height,
        );
      if (b.y <= top || a.y >= bottom) continue;
      if ((a.x + b.x) / 2 < v.width / 2) left = Math.max(left, b.x + 4);
      else right = Math.min(right, a.x - 4);
    }
    if (right <= left) {
      left = 12;
      right = v.width - 12;
    }
    // Match native HasAccess: partial HUD overlap needs no hand movement when
    // every authored card retains an 18 CSS-pixel strip and fits the viewport.
    if (
      cardRanges.every(
        (r) =>
          r.left >= 12 &&
          r.right <= v.width - 12 &&
          Math.min(r.right, right) - Math.max(r.left, left) >= 18 / v.scaleX,
      )
    )
      return { scale: 1, shift: 0 };
    const interval = (scale) => {
      let low = -Infinity,
        high = Infinity;
      for (const p of points) {
        if (p.slope <= 0) continue;
        const delta = (scale - 1) * p.anchor;
        low = Math.max(low, (left - p.x) / p.slope - delta);
        high = Math.min(high, (right - p.x) / p.slope - delta);
      }
      return { low, high, valid: low <= high };
    };
    let scale = 1,
      range = interval(1);
    if (!range.valid) {
      let minimum = 0,
        maximum = 1;
      for (let i = 0; i < 24; i++) {
        const middle = (minimum + maximum) / 2;
        if (interval(middle).valid) minimum = middle;
        else maximum = middle;
      }
      scale = minimum;
      range = interval(scale);
    }
    return range.valid
      ? { scale, shift: Math.max(range.low, Math.min(range.high, 0)) }
      : { scale: 1, shift: 0 };
  }
  function fitBackground() {
    if (!backgroundImage) return;
    const aspect = backgroundImage.width / backgroundImage.height;
    const u = Math.min(1, camera.aspect / aspect),
      v = Math.min(1, aspect / camera.aspect),
      left = (1 - u) / 2,
      bottom = (1 - v) / 2;
    const uv = bgGeometry.attributes.uv;
    uv.setXY(0, left, bottom + v);
    uv.setXY(1, left + u, bottom + v);
    uv.setXY(2, left, bottom);
    uv.setXY(3, left + u, bottom);
    uv.needsUpdate = true;
  }
  function setScene(id) {
    if (!SCENES[id]) id = "duel-city";
    sceneId = id;
    backgroundImage = null;
    const backgroundURL = duelSceneBackgroundURL(id), texture = backgroundURL ? loadTexture(backgroundURL) : null;
    bgMaterial.map = integratedSceneEnabled() ? texture : null;
    bgMaterial.needsUpdate = true;
    if (texture?.image) {
      backgroundImage = texture.image;
      fitBackground();
    }
    lightCourt.setActive(integratedSceneEnabled() && id === 'light-court', {animations:state?.animations_enabled !== false});
    refreshGroundVisibility();
    refreshCourtMarkings();
    refreshFixtureAppearance();
    configureCamera();
  }
  function resize() {
    const viewport = measureDuelViewport(host);
    const scale=THREE.MathUtils.clamp(Number(state?.render_scale??options.renderScale??1)||1,.1,2);
    const resolution=String(state?.resolution||'').match(/^(\d+)\s*[x×]\s*(\d+)$/);
    const maxWidth=Number(state?.render_width)||(resolution?Number(resolution[1]):Infinity);
    const maxHeight=Number(state?.render_height)||(resolution?Number(resolution[2]):Infinity);
    renderer.setPixelRatio(Math.min(viewport.dpr*scale,maxWidth/viewport.cssWidth,maxHeight/viewport.cssHeight));
    renderer.setSize(viewport.cssWidth, viewport.cssHeight, false);
    postprocessing.resize();
    camera.aspect = viewport.cssWidth / viewport.cssHeight;
    configureCamera();
    fitBackground();
  }
  const resizeObserver = new ResizeObserver(resize);
  mountCleanup.push(()=>resizeObserver.disconnect());
  mountCleanup.push(()=>window.removeEventListener?.('resize',resize));
  mountCleanup.push(()=>window.visualViewport?.removeEventListener?.('resize',resize));
  resizeObserver.observe(host);
  window.addEventListener?.("resize", resize);
  window.visualViewport?.addEventListener?.("resize", resize);
  setScene(sceneId);
  resize();
  const sideFor = (player) => (Number(player) === viewer ? 0 : 1);
  const playerFor = (side) => (side === 0 ? viewer : 1 - viewer);
  function sound(name,event) {
    try {options.onSound?.(name,event)?.catch?.(error=>options.onError?.(error));}
    catch(error){options.onError?.(error);}
  }
  function reportSceneError(error,details) {
    try {
      if(options.onError)options.onError(error,details)?.catch?.(()=>{});
      else console.error('决斗场景演出失败',error);
    } catch {}
  }
  function imageURL(code) {
    const query=new URLSearchParams();
    const locale=state?.card_language??options.cardLanguage,style=state?.card_style??options.cardStyle;
    if(locale!==undefined&&locale!==null&&locale!=='')query.set('locale',String(locale));
    if(style!==undefined&&style!==null&&style!=='')query.set('style',String(style));
    // The field's small planes use proportional transfer images. Detailed
    // card readers request the full face independently when the user opens one.
    query.set('width','352');
    return `/card-image/${Number(code)}`+(query.size?'?'+query:'');
  }
  function cardFrameAsset(card) {
    const type=Number(card.type)||0;
    let name='Effect';
    const special={10000000:'Obelisk',10000010:'Ra',10000020:'Osiris',69890967:'Raviel',6007213:'Uria',32491822:'Hamon'};
    if(special[card.alias||card.code])name=special[card.alias||card.code];
    else {
      const kinds=(type&0x1000000)?[[0x800000,'Xyz'],[0x2000,'Synchro'],[0x80,'Ritual'],[0x40,'Fusion'],[0x10,'Normal']]:[[0x4000000,'Link'],[0x800000,'Xyz'],[0x2000,'Synchro'],[0x80,'Ritual'],[0x40,'Fusion'],[0x4000,'Token'],[0x10,'Normal'],[2,'Spell'],[4,'Trap']];
      name=kinds.find(([flag])=>type&flag)?.[1]||'Effect';
      if(type&0x1000000)name='Pendulum'+name;
    }
    const rush=(state?.card_style??options.cardStyle)==='RUSH_DUEL'||Number(card.code)>=120000000&&Number(card.code)<130000000;
    return rush?`/assets/mac-rush-templates/rd_Frame_${name==='Osiris'?'Slifer':name}.png`:`/assets/mac-card-templates/cardFrame${name}OF.png`;
  }
  function animatedTexture(card, baseTexture) {
    const code=Number(card.code),registry=state?.dynamic_cards||options.dynamicCards||[];
    const known=typeof registry.has==='function'?registry.has(code):registry.includes?.(code);
    if(!state?.video_card||!code||(!known&&!card.dynamic_image))return null;
    let entry=videos.get(code);
    if(!entry) {
      const video=document.createElement('video');video.muted=true;video.loop=true;video.playsInline=true;video.preload='metadata';video.src=publicResourceURL(card.dynamic_image||`/card-video/${code}`);
      const image=document.createElement('canvas');image.width=512;image.height=745;
      const layer=document.createElement('canvas');layer.width=image.width;layer.height=image.height;
      const texture=own(new THREE.CanvasTexture(image));texture.colorSpace=THREE.SRGBColorSpace;
      entry={video,texture,image,context:image.getContext('2d'),layer,layerContext:layer.getContext('2d')};videos.set(code,entry);
      video.play?.()?.catch?.(()=>{});
    }
    if(entry.video.readyState<2||!baseTexture?.image?.width)return null;
    const {image,context,video}=entry;
    if(entry.lastTime===video.currentTime&&entry.lastBase===baseTexture.image&&entry.lastStyle===(state?.card_style??options.cardStyle))return entry.texture;
    context.drawImage(baseTexture.image,0,0,image.width,image.height);
    // CardBuilderOCG's original illustration window, not a full-card video.
    let box=[89.5465,196,544,544];
    const pendulum=Number(card.type)&0x1000000,rush=(state?.card_style??options.cardStyle)==='RUSH_DUEL';
    if(rush) {const height=pendulum&&video.videoWidth<video.videoHeight?829.6315:pendulum&&video.videoWidth>video.videoHeight?513.3859:652;const center=height===829.6315?517:height===513.3859?362:431;box=[35.5465,center-height/2,652,height];}
    else if(pendulum) {const height=video.videoWidth===video.videoHeight?622.2:video.videoWidth>video.videoHeight?467.16:797.64;const center=height===622.2?500:height===467.16?423:589.22;box=[50.4465,center-height/2,622.2,height];}
    const [x,y,w,h]=box.map((value,index)=>value/(index%2?1054:723.093)*(index%2?image.height:image.width));
    const vw=video.videoWidth||1,vh=video.videoHeight||1,scale=Math.max(w/vw,h/vh),sw=w/scale,sh=h/scale;
    const frame=loadTexture(cardFrameAsset(card));
    if(!frame.image?.width)return null;
    const mask=entry.layerContext;mask.clearRect(0,0,image.width,image.height);mask.globalCompositeOperation='source-over';
    mask.drawImage(video,(vw-sw)/2,(vh-sh)/2,sw,sh,x,y,w,h);
    mask.globalCompositeOperation='destination-out';mask.drawImage(frame.image,0,0,image.width,image.height);mask.globalCompositeOperation='source-over';
    context.drawImage(entry.layer,0,0);
    entry.lastTime=video.currentTime;entry.lastBase=baseTexture.image;entry.lastStyle=state?.card_style??options.cardStyle;
    entry.texture.needsUpdate=true;
    return entry.texture;
  }
  function cardTarget(card, zone, count) {
    const side = sideFor(card.player),
      { city } = sceneCameraSettings(
        sceneId,
        camera.aspect,
        state?.scene_enabled !== false,
      );
    const pose = cardPose(side, zone, card.sequence, count, {
      city,
      fov: camera.userData.authoredFov,
      // Overlay GPS stores the material index in its position byte. Native
      // GetCardRotation always makes the departing material face-up attack.
      position: Number(card.location)&0x80 ? 1 : card.position,
      masterRule: Number(state?.settings?.master_rule) || 5,
      handLayout,
      handOffset: count > 10 ? handPan : 0,
      faceDown: zone === 'hand' && !Number(card.code),
    });
    const position=new THREE.Vector3(...pose.position);
    if(Number(card.location)&0x80) {
      const index=Number(card.material_index??card.position)||0;
      position.x+=(index+1)*.2;position.y-=(index+2)*.02;
    }
    return {
      position,
      quaternion: new THREE.Quaternion(...pose.quaternion),
      scale: pose.scale,
    };
  }
  function cardTexture(card, zone) {
    if (!cardFaceVisible(card, zone))
      return loadTexture(
        nativeCardBackImage(state?.players?.[card.player]?.appearance, DEFAULT_BACK),
        "/card-back.svg",
        placeholder,
      );
    return loadTexture(
      imageURL(card.code),
      null,
      placeholder,
    );
  }
  function cardDisplayTexture(card, zone) {
    const base=cardTexture(card,zone);
    return cardFaceVisible(card,zone)?animatedTexture(card,base)||base:base;
  }
  function createCard(card, zone, count) {
    const group = new THREE.Group(),
      material = own(
        new THREE.MeshBasicMaterial({
          map: placeholder,
          side: THREE.FrontSide,
        }),
      );
    const monochrome={value:0};
    material.userData.nativeTemporalUniforms={nativeMonochrome:monochrome};
    material.onBeforeCompile=shader=>{shader.uniforms.nativeMonochrome=monochrome;shader.fragmentShader='uniform float nativeMonochrome;\n'+shader.fragmentShader.replace('#include <map_fragment>','#include <map_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114))), nativeMonochrome);');};
    material.customProgramCacheKey=()=> 'native-card-monochrome';
    const face = new THREE.Mesh(faceGeometry, material);
    face.rotation.x = -Math.PI / 2;
    face.position.y = 0.056;
    const backMaterial = own(new THREE.MeshBasicMaterial({ map: loadTexture(nativeCardBackImage(state?.players?.[card.player]?.appearance,DEFAULT_BACK),'/card-back.svg',placeholder), side: THREE.FrontSide }));
    const reverse = new THREE.Mesh(faceGeometry, backMaterial);
    reverse.rotation.x = Math.PI / 2;
    reverse.position.y = -0.056;
    group.add(new THREE.Mesh(edgeGeometry, edgeMaterial), face, reverse);
    cardRoot.add(group);
    const shadow = plane(
      8.1,
      10.2,
      own(
        new THREE.MeshBasicMaterial({
          map: shadowTexture,
          transparent: true,
          depthWrite: false,
          opacity: 0.8,
        }),
      ),
      cardRoot,
      new THREE.Vector3(),
    );
    const highlight = plane(
      10.2,
      10.2,
      own(
        new THREE.MeshBasicMaterial({
          map:loadTexture('/assets/mac-duel-effects/highlight-edge.png'),
          color: 0xf5b44e,
          transparent: true,
          depthWrite: false,
          depthTest: true,
          opacity: 0,
          alphaTest:.01,
          side: THREE.DoubleSide,
        }),
      ),
      group,
      new THREE.Vector3(0, -.05, 0),
    );
    const glowTime={value:0},mask=loadTexture('/assets/mac-duel-effects/highlight-mask.png'),
      noise=loadTexture('/assets/mac-duel-effects/highlight-noise.png');
    noise.wrapS=noise.wrapT=THREE.RepeatWrapping;
    const glowMaterial=own(new THREE.MeshBasicMaterial({map:noise,color:0xf5b44e,
      transparent:true,depthWrite:false,depthTest:true,opacity:0,side:THREE.DoubleSide}));
    glowMaterial.userData.nativeTemporalUniforms={nativeGlowTime:glowTime};
    glowMaterial.onBeforeCompile=shader=>{
      shader.uniforms.nativeGlowTime=glowTime;shader.uniforms.nativeGlowMask={value:mask};
      shader.fragmentShader='uniform float nativeGlowTime;\nuniform sampler2D nativeGlowMask;\n'+shader.fragmentShader.replace('#include <map_fragment>',
        'vec4 nativeNoise = texture2D(map, vMapUv + vec2(.1,-.1) * nativeGlowTime);\ndiffuseColor.rgb *= nativeNoise.rgb;\ndiffuseColor.a *= texture2D(nativeGlowMask, vMapUv).r;');
    };
    glowMaterial.customProgramCacheKey=()=> 'native-card-affordance';
    const glow=plane(10.5,11.02,glowMaterial,group,new THREE.Vector3(0,-.048,0));
    highlight.userData.kind='native-card-affordance';glow.userData.kind='native-card-affordance-noise';
    const record = {
      group,
      face,
      reverse,
      material,
      backMaterial,
      shadow,
      highlight,
      glow,
      glowTime,
      annotation: null,
      card,
      zone,
      count,
      target: cardTarget(card, zone, count),
      motion: null,
      actions: [],
      appealed: false,
      active: false,
      hiddenIcons: null,
      monochrome,
    };
    face.userData = { kind: "card", record };
    reverse.userData = { kind: 'card-back', cardFace: face };
    group.position.copy(record.target.position);
    group.quaternion.copy(record.target.quaternion);
    group.scale.setScalar(record.target.scale);
    return record;
  }
  function removeCard(record) {
    releaseCardActivation(record);
    cardRoot.remove(record.group, record.shadow);
    if(record.annotation)cardRoot.remove(record.annotation);
    record.annotation?.traverse(object=>{
      if(!object.isMesh)return;
      object.geometry.dispose();resources.delete(object.geometry);
      const texture=object.material.map;
      if(texture?.isCanvasTexture){texture.dispose();resources.delete(texture);}
      object.material.dispose();resources.delete(object.material);
    });
    if(record.hiddenIcons) {
      cardRoot.remove(record.hiddenIcons);
      for(const mesh of record.hiddenIcons.children){mesh.geometry.dispose();mesh.material.dispose();resources.delete(mesh.geometry);resources.delete(mesh.material);}
    }
    for (const value of [
      record.material,
      record.backMaterial,
      record.shadow.material,
      record.highlight.material,
      record.glow.material,
    ]) {
      value.dispose();
      resources.delete(value);
    }
    // Shared card geometry and cached artwork remain owned by the scene.
    record.highlight.geometry.dispose();
    resources.delete(record.highlight.geometry);
    record.glow.geometry.dispose();
    resources.delete(record.glow.geometry);
    record.shadow.geometry.dispose();
    resources.delete(record.shadow.geometry);
    if (hovered === record) {
      hovered = null;
      hoverTarget = null;
    }
  }
  function moveCard(record, from, duration = 0.4, arc = 20, delay = 0, appeal = false, summon = null) {
    if (state?.animations_enabled === false) {
      record.motion = null;
      record.group.position.copy(record.target.position);
      record.group.quaternion.copy(record.target.quaternion);
      return;
    }
    record.motion = {
      start: presentationNow() + delay,
      from: from.clone(),
      rotation: record.group.quaternion.clone(),
      duration: duration * 1000,
      arc,
      path: nativeCurvePath(from.toArray(), record.target.position.toArray(), arc),
      target: {position:record.target.position.clone(),quaternion:record.target.quaternion.clone()},
      appeal,
      summon,
    };
  }
  // Match nativePathPoint's distance-based interpolation. Each immutable
  // path needs its segment lengths only once; replacing it at a handoff
  // gets fresh metrics and retired paths can be garbage-collected.
  const movementPathMetrics=new WeakMap();
  function sampleMovementPath(path,progress,position) {
    let metrics=movementPathMetrics.get(path);
    if(!metrics) {
      const lengths=new Float64Array(path.length-1);let total=0;
      for(let index=0;index<lengths.length;index++) {
        const from=path[index],to=path[index+1];
        total+=lengths[index]=Math.hypot(to[0]-from[0],to[1]-from[1],to[2]-from[2]);
      }
      metrics={lengths,total};movementPathMetrics.set(path,metrics);
    }
    let remaining=THREE.MathUtils.clamp(progress,0,1)*metrics.total;
    for(let index=0;index<metrics.lengths.length;index++) {
      const length=metrics.lengths[index];
      if(remaining<=length||index===metrics.lengths.length-1) {
        const from=path[index],to=path[index+1],t=length?Math.min(1,remaining/length):1;
        return position.set(from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t,from[2]+(to[2]-from[2])*t);
      }
      remaining-=length;
    }
    return position.fromArray(path.at(-1));
  }
  function movementZone(ref) {
    return Object.keys(FIELD_LOCATIONS).find(zone=>FIELD_LOCATIONS[zone]===(Number(ref?.location)&0x7f));
  }
  function shiftListSlots(slots,ref,delta,inclusive) {
    const location=Number(ref.location)&0x7f;
    if(![1,2,16,32,64].includes(location))return;
    const changed=[];
    for(const [key,value] of slots) {
      const [player,zone,sequence]=key.split(':').map(Number);
      if(player===Number(ref.player)&&zone===location&&(inclusive?sequence>=Number(ref.sequence):sequence>Number(ref.sequence)))changed.push({key,value,sequence});
    }
    for(const {key} of changed)slots.delete(key);
    for(const {value,sequence} of changed) {
      const key=zoneKey(ref.player,location,sequence+delta);slots.set(key,value);
      if(Array.isArray(value.events))value.toKey=key;
    }
  }
  function presentationDuration(event) {
    if(event.type==='set')return 0;
    if(event.type==='chain')return nativeActivationDuration();
    if(event.type==='chain_chained')return nativeChainPlaybackDuration(nativeChainStackSpec(event,state)?.duration||0);
    if(event.type==='chain_resolving')return nativeChainPlaybackDuration(nativeChainResolveSpec(event,state)?.duration||0)+(chainResolutionNegates(event)?nativeActivationDuration(true):0);
    if(event.type==='chain_negated'&&event.repeated)return 0;
    if(event.type==='chain_negated')return nativeActivationDuration(true);
    if(event.type==='shuffle_hand')return 300;
    if(event.type==='draw') {const spec=nativeMoveSpec('deck','hand',sideFor(event.player),'draw');return spec.duration+(spec.appeal?200:0);}
    if(event.type==='targets')return nativeTargetSpec(event.targets?.length||0).duration;
    if(event.type==='confirm')return Number(event.native_message)===30?nativeDecktopConfirmSpec(event.count??event.cards?.length).duration:
      confirmUsesList(event)?0:Math.max(0,Math.min(255,Number(event.count??event.cards?.length)||0))*1000;
    if(event.type==='summon')return nativeSummonLandingSpec(event.card||event.at&&presentationCardAt(event.at,event.id)?.card,event.kind).duration;
    if(event.type==='attack'&&event.native_message===110)return 200;
    if(event.type==='battle') {
      const spec=nativeBattleSpec(event);
      return event.damage_next?spec.impactAt:spec.duration;
    }
    if(event.type==='attack')return Number((event.card||event.from&&presentationCardAt(event.from,event.id)?.card)?.atk)>=2000?1250:1000;
    if(event.type==='position')return 200+positionWait(event);
    return {summon:1000,chain_solved:0,chain_end:0,set:0,targets:100,damage:500,recover:500,cost:500,lp:500,dice:2000,coin:3000}[event.type]||0;
  }
  function chainResolutionNegates(event) {
    // ShowCardEffectAnimation tests the current card after the resolve
    // director. These flags come from this message's state, never a later
    // field query or a different card occupying the same slot.
    return event.resolving_negation===true&&!event.card_changed&&!event.activation_negated&&!event.disabled_in_chain;
  }
  function positionWait(event) {
    // DuelMessage.PosChange awaits AnimationPosition after the 200ms move
    // when the resulting monster is face up.
    return event.type==='position' && (Number(event.at?.location??event.to?.location)&0x7f)===4 && (Number(event.position??event.to_position)&5) ? 300 : 0;
  }
  function queuedPresentationEnd(now=presentationNow()) {
    const rate=playbackRate();
    const wait=deferredEffects.length?Math.max(0,...effects.map(effect=>effect.duration/rate-(now-effect.start)))+Math.ceil(deferredEffects.length/64)*Math.max(...deferredEffects.map(effect=>effect.duration/rate)):0;
    return presentationQueue.reduce((end,event)=>Math.max(end,event.notBefore||0)+event.duration/rate,Math.max(now+wait,nextPresentationAt));
  }
  function movementBatches(events,allEvents=events) {
    const slots=new Map(Array.from(cards,([key,record])=>[key,{record}])),batches=[],eventDurations=new Map(allEvents.map(event=>[Number(event.id),presentationDuration(event)]));
    for(const group of movementGroups(events)) {
      const sources=group.map(event=>slots.get(zoneKey(event.from.player,event.from.location,event.from.sequence))),targets=[];
      if(group[0].swap)for(const event of group)if(!event.from_overlay)slots.delete(zoneKey(event.from.player,event.from.location,event.from.sequence));
      for(const [index,event] of group.entries()) {
      // Overlay sequence is a material index, not an ordinary card anchor.
      const from=zoneKey(event.from.player,event.from.location,event.from.sequence),to=zoneKey(event.to.player,event.to.location,event.to.sequence);
      if(event.to_overlay) {
        // A material can itself have arrived on the field earlier in this
        // packet. Keep its final attachment in that same physical trail;
        // its temporary key must never consume the Xyz host's model.
        const entry=event.from_overlay?null:slots.get(from),
          ghost=event.from_overlay?null:movementGhosts.get(from)||entry?.record?.presentationHidden;
        let batch=Array.isArray(entry?.events)?entry:null;
        if(!batch&&ghost) {
          batch={origin:entry?.record,ghost,fromKey:from,events:[],eventDurations,initial:null};batches.push(batch);
        }
        if(batch) {batch.events.push(event);batch.toKey=`material:${event.id}`;}
        if(!event.from_overlay){slots.delete(from);shiftListSlots(slots,event.from,-1,false);}
        continue;
      }
      if(event.from_overlay&&nativeMovementSkip(event)||!movementZone(event.from)||!movementZone(event.to)) {
        if(!event.from_overlay){slots.delete(from);shiftListSlots(slots,event.from,-1,false);}
        continue;
      }
      // A detached material has no permanent model. Create its own temporary
      // card instead of consuming the host occupying the same short GPS.
      const entry=event.from_overlay?null:group[0].swap?sources[index]:slots.get(from);let batch=Array.isArray(entry?.events)?entry:null;
      if(!batch) {
        const origin=entry?.record,ghost=event.from_overlay?null:movementGhosts.get(from)||origin?.presentationHidden;
        batch={origin,ghost,fromKey:from,events:[],eventDurations,initial:origin?{card:{...origin.card},zone:origin.zone,count:origin.count,position:origin.group.position.clone(),quaternion:origin.group.quaternion.clone()}:null};
        batches.push(batch);
      }
      batch.events.push(event);batch.toKey=to;
      if(group[0].swap)targets.push([to,batch]);
      else {if(!event.from_overlay){slots.delete(from);shiftListSlots(slots,event.from,-1,false);}shiftListSlots(slots,event.to,1,true);slots.set(to,batch);}
      }
      for(const [to,batch] of targets)slots.set(to,batch);
    }
    return batches.filter(batch=>batch.ghost||batch.events.length>1||batch.events.some(event=>!nativeMovementSkip(event)&&(event.shuffle_hand_step||event.swap||event.from_overlay||event.from_public_hand||event.type==='position'||['hand','grave','banished'].includes(movementZone(event.to))||['grave','banished'].includes(movementZone(event.from))||options.playCutin&&nativeSummonSpec(movementZone(event.from),movementZone(event.to),event.card||{},event)))||allEvents.some(event=>Number(event.id)<Number(batch.events[0].id)&&([event.from,event.to].some(ref=>ref&&zoneKey(ref.player,ref.location,ref.sequence)===batch.fromKey)&&['attack','battle'].includes(event.type)||event.at&&zoneKey(event.at.player,event.at.location,event.at.sequence)===batch.fromKey&&['chain','chain_resolving','chain_negated'].includes(event.type)||event.type==='confirm'&&(event.cards||[]).some(({at})=>at&&zoneKey(at.player,at.location,at.sequence)===batch.fromKey))));
  }
  function movementGroups(events) {
    const groups=[];
    for(const event of events) {
      const previous=groups.at(-1);
      if(event.swap && previous?.[0].swap && previous[0].id===event.id)previous.push(event);
      else groups.push([event]);
    }
    return groups;
  }
  function handMovementSchedule(events,movements) {
    const starts=new Map(),following=new Map(),timelines=new Map(),rate=playbackRate(),scheduled=[],ordered=events.slice().sort((a,b)=>Number(a.id)-Number(b.id));
    const movingUntil=record=>record.motion?record.motion.start+(motionDuration(record.motion)+(record.movementSteps||[]).reduce((sum,step)=>sum+stepDuration(step),0))/rate:0;
    let at=Math.max(queuedPresentationEnd(),...[...cards.values(),...retiringCards].map(movingUntil));
    for(const [eventIndex,event] of ordered.entries()) {
      const movement=movements.find(value=>value.id===event.id);
      if(movement) {
        const active=new Map();
        for(const entry of scheduled)if(entry.impact>at&&entry.pile)active.set(entry.pile,(active.get(entry.pile)||0)+1);
        const message=nativeMovementMessageSpec(movement,ordered[eventIndex+1],active),
          fromZone=movementZone(movement.from),toZone=movementZone(movement.to),spec=nativeXyzMaterialSpec(movement)||nativeSummonSpec(fromZone,toZone,movement.card||{},movement)||nativeMoveSpec(fromZone,toZone,sideFor(movement.to.player),movement.token_move?'token_'+movement.token_move:movement.swap?'swap':movement.type),
          timeline=movement.shuffle_hand_step?{duration:300,prelude:0,move:300,tail:0,skip:false}:nativeMovementTimelineSpec(fromZone,toZone,spec,movement),start=at+message.native_move_delay/rate;
        starts.set(Number(event.id),start);following.set(Number(event.id),start);timelines.set(Number(event.id),timeline);
        scheduled.push({event:movement,start,impact:start+(timeline.prelude+timeline.move)/rate,pile:timeline.toPrefab?`${movement.to.player}:${Number(movement.to.location)&0x7f}`:null,timeline});
        if(!message.native_move_sync)at=start+(timeline.duration+positionWait(movement))/rate;
        else at=start;
      } else {starts.set(Number(event.id),at);following.set(Number(event.id),at);at+=presentationDuration(event)/rate;}
    }
    for(const entry of scheduled)if(entry.pile) {
      const count=scheduled.filter(other=>other.pile===entry.pile&&other.start<=entry.impact&&
        (other.impact>entry.impact+1e-6||Math.abs(other.impact-entry.impact)<1e-6&&Number(other.event.id)>=Number(entry.event.id))).length;
      entry.timeline.toPrefab=entry.timeline.toPrefab.replace(/\d$/,String(Math.max(1,Math.min(5,count))));
    }
    return {starts,following,timelines};
  }
  function motionDuration(motion) {
    return (motion?.duration||0)+(motion?.appeal?200:0)+(motion?.nativeTimeline?.prelude||0)+(motion?.nativeTimeline?.tail||0)+(motion?.hold||0);
  }
  function stepDuration(step) {return (step.nativeTimeline?.duration??step.spec.duration+(step.spec.appeal?200:0))+(step.hold||0);}
  function attachPileMotion(record,timeline,fromCard,fromZone,fromCount,toCard,toZone,toCount) {
    const motion=record.motion;if(!motion||timeline.skip)return;
    motion.nativeTimeline=timeline;
    for(const [prefab,card,zone,count,offset] of [[timeline.fromPrefab,fromCard,fromZone,fromCount,0],[timeline.toPrefab,toCard,toZone,toCount,timeline.prelude+timeline.move]]) {
      if(!prefab)continue;
      const anchor=cardTarget(card,zone,count),cue=createNativePileTimeline({prefab,card,position:anchor.position,rotation:anchor.quaternion,loadTexture,
        backURL:nativeCardBackImage(state?.players?.[card.player]?.appearance,DEFAULT_BACK)});
      if(cue){cue.update(-1);scene.add(cue.root);pileTimelineEffects.add({cue,motion,offset});}
    }
  }
  function movementCard(event,at,previous) {
    const zone=movementZone(at),position=at===event.from&&event.deck_reversed?1:at===event.from?event.from_position:event.to_position;
    const slotRefresh=event.shuffle_hand_step||event.hand_layout_step,
      card=slotRefresh&&at===event.from?{...previous,...at}:{...previous,...event.card,...at,position};
    if(at===event.from&&event.from_overlay||at===event.to&&event.to_overlay) {
      card.location=Number(at.location)|0x80;card.material_index=position;card.position=1;
    } else delete card.material_index;
    // A public reveal is not permission to expose a later concealed hand.
    const publicHand=slotRefresh&&at===event.from?(Number(previous.position)&5)===5:at===event.from?event.from_public_hand:event.to_public_hand;
    if(zone==='deck'&&!(event.deck_reversed&&at===event.from)||zone==='hand'&&sideFor(at.player)!==0&&!publicHand)card.code=0;
    return card;
  }
  function attachXyzMaterialMotion(record,event) {
    const motion=record.motion,spec=nativeXyzMaterialSpec(event);
    if(!motion||!spec)return;
    // GameCard destroys the field model and lets this independently living
    // director show its original face. Defense explicitly overrides both
    // controllers' effect rotation to Unity world Y=90 degrees.
    const rotation=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),
      Number(event.from_position??record.card.position)&12?-Math.PI/2:sideFor(event.from.player)===0?0:Math.PI),
      cue=createNativePileTimeline({prefab:spec.prefab,data:NATIVE_XYZ_MATERIAL.variants[spec.prefab],
        card:record.card,frontURL:imageURL(record.card.code),position:motion.from,rotation,loadTexture,
        backURL:nativeCardBackImage(state?.players?.[event.from.player]?.appearance,DEFAULT_BACK)});
    motion.xyzMaterial=spec;
    if(cue) {
      cue.root.userData.kind='native-xyz-material';cue.root.userData.presentationEventId=event.id;
      motion.xyzMaterialCue=cue;
      const elapsed=(presentationNow()-motion.start)*playbackRate();
      if(elapsed>=cue.duration)cue.dispose();
      else {cue.update(elapsed,camera);scene.add(cue.root);pileTimelineEffects.add({cue,motion,offset:0});}
    }
  }
  function shuffleHand(event,now) {
    const player=Number(event.player),side=sideFor(player),near=side===0,
      plane=new THREE.Quaternion().setFromEuler(new THREE.Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')),
      logicalDepth=(card,count)=>{
        const x=cardPosition(sideFor(card.player),'hand',card.sequence,count)[0]+(near&&count>10?handPan:0),abs=Math.abs(x);
        return abs*(abs*.0055+.08);
      };
    for(const record of [...cards.values(),...retiringCards]) {
      // A following native message can arrive before this frame sampled the
      // previous shuffle's endpoint. Capture that endpoint before starting
      // another tween on the same physical hand slot.
      if(record.shuffle)updateHandShuffle(record,now);
      const activeStep=record.motion?.movementStep,
        shuffleStep=[activeStep,...(record.movementSteps||[])].find(step=>step?.event.shuffle_hand_step&&step.event.id===event.id),
        step=shuffleStep||activeStep,card=shuffleStep?step.fromCard:step?.toZone==='hand'?step.toCard:record.card;
      if(card.player!==player||(step?.toZone!=='hand'&&record.zone!=='hand')||record.presentationHidden)continue;
      const pending=record.handShufflePending,layoutReady=pending?.layout&&now>=pending.layoutStart+100/playbackRate(),
        finalHand=record.finalRecord?.zone==='hand'?record.finalRecord:null,
        from=shuffleStep?(activeStep?.toZone==='hand'&&!activeStep.event.shuffle_hand_step?activeStep.target:layoutReady?pending.layout:{position:record.group.position,quaternion:record.group.quaternion}):step?.toZone==='hand'?step.target:layoutReady?pending.layout:{position:record.group.position,quaternion:record.group.quaternion},
        // A later MOVE in this package may put the final model on the field.
        // SHUFFLE_HAND still acts on this step's intermediate hand instance.
        slotCard=!shuffleStep&&event.cards?.[card.sequence]?{...card,...event.cards[card.sequence],player,location:2,sequence:card.sequence}:null,
        target=shuffleStep?step.target:slotCard?cardTarget(slotCard,'hand',event.count):finalHand?.target||(step?.toZone==='hand'?step.target:record.target),
        targetCard=shuffleStep?step.toCard:slotCard||finalHand?.card||card,targetCount=shuffleStep?step.toCount:slotCard?event.count:finalHand?.count||(step?.toZone==='hand'?step.toCount:record.count),
        // HUD layout shifts only root X. Pivot/fan still use the native hand
        // coordinate, so transformed world X cannot recover their depth.
        fromDepth=shuffleStep?(activeStep?.toZone==='hand'&&!activeStep.event.shuffle_hand_step?logicalDepth(activeStep.toCard,activeStep.toCount):layoutReady?pending.layoutLogicalDepth:pending?.pivotDepth??logicalDepth(card,record.count)):step?.toZone==='hand'?logicalDepth(step.toCard,step.toCount):
          layoutReady?pending.layoutLogicalDepth:pending?.pivotDepth??logicalDepth(card,record.count),
        toDepth=logicalDepth(targetCard,targetCount),
        depthVector=new THREE.Vector3(0,0,1).applyQuaternion(plane),
        fromFaceDown=shuffleStep?!Number(step.fromCard.code):step?.toZone==='hand'?!Number(step.toCard.code):pending?.faceDown??record.shuffleFaceDown??!Number(card.code),
        toFaceDown=!Number(targetCard.code),
        turn=angle=>new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),angle*DEG),
        fromFan=plane.clone().invert().multiply(from.quaternion).multiply(turn(fromFaceDown?-180:0)),
        toFan=plane.clone().invert().multiply(target.quaternion).multiply(turn(toFaceDown?-180:0));
      const root=from.position.clone().addScaledVector(depthVector,-fromDepth),centre=root.clone();centre.x=0;
      record.shuffle={start:now,duration:300,plane,from:root,centre,depthVector,target,
        inPlace:!!slotCard,
        to:target.position.clone().addScaledVector(depthVector,-toDepth),fromDepth,toDepth,
        fromFan:new THREE.Euler().setFromQuaternion(fromFan,'XYZ'),toFan:new THREE.Euler().setFromQuaternion(toFan,'XYZ'),
        fanEuler:new THREE.Euler(0,0,0,'XYZ'),fanRotation:new THREE.Quaternion(),turnRotation:new THREE.Quaternion(),
        fromFaceDown,toFaceDown,textureCard:targetCard,texture:cardDisplayTexture(targetCard,'hand'),identityRefreshed:false};
      record.handShufflePending=null;record.appealed=false;
    }
    sound('shuffle_hand',event);
  }
  function updateHandShuffle(record,now) {
    const shuffle=record.shuffle,elapsed=(now-shuffle.start)*playbackRate(),pose=nativeHandShufflePose(elapsed,shuffle);
    // Refresh the face while all cards are showing their backs, as native
    // PreloadUpdateCardMessages does at 140ms. Keep the old face until then.
    if(elapsed>=140&&!shuffle.identityRefreshed){bindMaterialTexture(record.material,shuffle.texture);shuffle.identityRefreshed=true;}
    if(elapsed<150) {
      record.group.position.copy(shuffle.from).lerp(shuffle.centre,pose.gather).addScaledVector(shuffle.depthVector,shuffle.fromDepth*pose.fan);
    } else {
      record.group.position.copy(shuffle.centre).lerp(shuffle.to,pose.spread).addScaledVector(shuffle.depthVector,shuffle.toDepth*pose.fan);
    }
    // DOLocalRotate animates each Offset Euler axis independently. Slerping
    // a combined fan quaternion changes that authored path on edge cards.
    const fan=elapsed<150?shuffle.fromFan:shuffle.toFan;
    shuffle.fanEuler.set(fan.x*pose.fan,fan.y*pose.fan,fan.z*pose.fan,'XYZ');
    shuffle.fanRotation.setFromEuler(shuffle.fanEuler);
    shuffle.turnRotation.set(0,0,Math.sin(pose.turnAngle*DEG/2),Math.cos(pose.turnAngle*DEG/2));
    record.group.quaternion.copy(shuffle.plane).multiply(shuffle.fanRotation).multiply(shuffle.turnRotation);
    if(elapsed>=pose.duration){
      // DRAW's old slot is no longer the handoff pose after a permutation.
      const motion=record.motion,end=shuffle.start+shuffle.duration/playbackRate();
      if(motion&&motion.start>=end-1e-6) {
        // A later MOVE was prepared while this slot was still gathering.
        // Start it from the completed native hand pose, not that old frame.
        motion.from.copy(record.group.position);motion.rotation.copy(record.group.quaternion);
        motion.path=nativeCurvePath(motion.from.toArray(),motion.target.position.toArray(),motion.arc);
        if(motion.movementStep) {
          const step=motion.movementStep;
          attachHandDeparture(record,step.fromCard,step.fromZone,step.fromCount,step.toCard,step.toZone,step.toCount);
        } else if(motion.handDeparture) {
          const departure=motion.handDeparture,fan=departure.fromPlane.clone().invert().multiply(motion.rotation);
          if(departure.fromFaceDown)fan.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),-Math.PI));
          departure.fromFan.setFromQuaternion(fan,'XYZ');
        }
      } else if(motion?.movementStep?.toZone==='hand')motion.target=shuffle.target;
      record.shuffleFaceDown=shuffle.toFaceDown;
      record.shuffle=null;return true;
    }
    return false;
  }
  function attachHandDeparture(record,fromCard,fromZone,fromCount,toCard,toZone,toCount) {
    if(!record.motion||fromZone!=='hand'||toZone==='hand')return;
    const near=sideFor(fromCard.player)===0,fromFaceDown=!Number(fromCard.code),
      fromPlane=new THREE.Quaternion().setFromEuler(new THREE.Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')),
      fromFan=fromPlane.clone().invert().multiply(record.motion.rotation);
    if(fromFaceDown)fromFan.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),-Math.PI));
    const field=toZone==='monster'||toZone==='spell',
      plane=field?new THREE.Quaternion().setFromEuler(new THREE.Euler(0,sideFor(toCard.player)===0?0:Math.PI,0)):
        cardTarget({...toCard,position:1},toZone,toCount).quaternion,
      toFaceDown=toZone!=='grave'&&!(Number(toCard.position)&5);
    record.motion.handDeparture={fromPlane,plane,fromFaceDown,toFaceDown,
      fromFan:new THREE.Euler().setFromQuaternion(fromFan,'XYZ'),fanEuler:new THREE.Euler(0,0,0,'XYZ'),
      fanRotation:new THREE.Quaternion(),turnEuler:new THREE.Euler(0,0,0,'XYZ'),turnRotation:new THREE.Quaternion(),
      toTurnY:toZone==='monster'&&(Number(toCard.position)&12)?Math.PI/2:0,
      // Keep the physical card's known front while Turn moves its back up.
      // An unknown source can only use artwork disclosed at its destination.
      faceTexture:Number(fromCard.code)?cardDisplayTexture(fromCard,'hand'):cardDisplayTexture(toCard,toZone)};
  }
  function nextMovementStep(record,start=presentationNow()) {
    const step=record.movementSteps.shift();
    if(!step)return false;
    const shuffleTexture=record.shuffle?.inPlace?record.material.map:null;
    if(step.nativeTimeline?.skip) {
      record.card=step.toCard;record.zone=step.toZone;record.count=step.toCount;record.target=step.target;
      record.group.position.copy(step.target.position);record.group.quaternion.copy(step.target.quaternion);
      return nextMovementStep(record,step.start??start);
    }
    record.card=step.fromCard;record.zone=step.fromZone;record.count=step.fromCount;
    record.target=step.target;
    moveCard(record,record.group.position.clone(),step.spec.duration/1000,step.spec.height,0,step.spec.appeal,step.spec.summon?{...step.spec,fromZone:step.fromZone,fromPlayer:step.fromCard.player}:null);
    record.motion.start=Math.max(start,step.start??start);record.motion.movementStep=step;record.motion.hold=step.hold||0;
    if(nativeXyzMaterialSpec(step.event)) {
      record.target={...step.target,position:record.group.position.clone(),quaternion:record.group.quaternion.clone()};
      record.motion.target={position:record.target.position.clone(),quaternion:record.target.quaternion.clone()};
      attachXyzMaterialMotion(record,step.event);return true;
    }
    if(step.event.shuffle_hand_step){bindMaterialTexture(record.material,shuffleTexture||cardDisplayTexture(step.fromCard,'hand'));return true;}
    if(step.event.hand_layout_step){bindMaterialTexture(record.material,shuffleTexture||cardDisplayTexture(step.fromCard,'hand'));return true;}
    attachPileMotion(record,step.nativeTimeline||nativeMovementTimelineSpec(step.fromZone,step.toZone,step.spec,step.event),step.fromCard,step.fromZone,step.fromCount,step.toCard,step.toZone,step.toCount);
    if(step.toZone==='hand') {
      const near=sideFor(step.toCard.player)===0,
        plane=new THREE.Quaternion().setFromEuler(new THREE.Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')),
        fan=plane.clone().invert().multiply(step.target.quaternion),
        anchor=cardPosition(sideFor(step.toCard.player),'hand',step.toCard.sequence,step.toCount),
        x=anchor[0]+(near&&step.toCount>10?handPan:0),depth=Math.abs(x)*(Math.abs(x)*.0055+.08);
      if(!Number(step.toCard.code))fan.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),-Math.PI));
      const fromPlane=cardTarget({...step.fromCard,code:step.fromZone==='hand'?1:step.fromCard.code,position:1},step.fromZone,step.fromCount).quaternion;
      record.motion.handArrival={plane,fan,depth,fromPlane,
        side:near?0:1,fromFaceDown:step.fromZone==='hand'?!Number(step.fromCard.code):!(Number(step.fromCard.position)&5),toFaceDown:!Number(step.toCard.code)};
      const nakedTarget=step.target.position.clone().sub(new THREE.Vector3(0,0,depth).applyQuaternion(plane));
      record.motion.path=nativeCurvePath(record.motion.from.toArray(),nakedTarget.toArray(),record.motion.arc);
    }
    attachHandDeparture(record,step.fromCard,step.fromZone,step.fromCount,step.toCard,step.toZone,step.toCount);
    bindMaterialTexture(record.material,shuffleTexture||record.motion.handDeparture?.faceTexture||cardTexture(record.card,record.zone));
    return true;
  }
  function releaseMovementGhost(record) {
    for(const [key,value] of movementGhosts)if(value===record)movementGhosts.delete(key);
    if(record.finalRecord?.presentationHidden===record) {
      const final=record.finalRecord;final.presentationHidden=null;final.group.visible=true;
      // The hidden model skips SHUFFLE_HAND; its ghost owns that pending pose
      // through every queued shuffle. Release it only with the owning ghost.
      final.handShufflePending=null;
      // This model retained its pre-shuffle face while the travelling model
      // owned the presentation. Rebind its current authoritative identity at
      // handoff; an unchanged transport response need not call update again.
      // A later activation/started confirmation still owns its own texture.
      bindMaterialTexture(final.material,final.activation?.texture||
        (final.confirmation?.started?final.confirmation.texture:cardDisplayTexture(final.card,final.zone)));
      if(final.zone==='hand') {
        final.group.position.copy(record.group.position);final.group.quaternion.copy(record.group.quaternion);
        if(final.target.position.distanceTo(record.group.position)>.02)moveCard(final,record.group.position,.1,0);
      } else if(final.zone!=='hand') {
        // A reused, hidden hand model may still be chasing its field target.
        // Its travelling instance has finished; reveal the exact final pose.
        final.group.position.copy(final.target.position);final.group.quaternion.copy(final.target.quaternion);
        final.group.scale.setScalar(final.target.scale);
      }
      final.shadow.visible=final.zone!=='hand'&&state?.shadow!==false;
    }
    retiringCards.delete(record);removeCard(record);
  }
  function appendMovementBatch(batch,next,eventStarts,eventTimelines) {
    let ghost=batch.ghost;
    const rate=playbackRate(),now=presentationNow();
    let stepAt=ghost?Math.max(now,(ghost.motion?.start??now)+motionDuration(ghost.motion)/rate)+ghost.movementSteps.reduce((sum,step)=>sum+stepDuration(step)/rate,0):Math.max(now,eventStarts?.get(Number(batch.events[0].id))??queuedPresentationEnd(now));
    const firstStepAt=stepAt;
    if(ghost) {
      for(const [key,value] of movementGhosts)if(value===ghost)movementGhosts.delete(key);
      if(ghost.finalRecord?.presentationHidden===ghost)ghost.finalRecord.presentationHidden=null;
    } else {
      const first=batch.events[0],initial=batch.initial;
      let initialCard=initial?.card||{code:0,...first.from,position:first.from_position};
      if(first.from_overlay)initialCard=movementCard(first,first.from,initialCard);
      if(!initialCard.code&&first.deck_reversed&&first.card?.code&&movementZone(first.from)==='deck')initialCard={...first.card,...first.from,position:1};
      if(!initialCard.code&&first.card&&['monster','spell','grave','banished','extra'].includes(movementZone(first.from))&&(Number(first.from_position)&5))initialCard={...first.card,...first.from,position:first.from_position};
      ghost=createCard(initialCard,initial?.zone||movementZone(first.from),initial?.count||Math.max(1,first.from.sequence+1));
      if(initial){ghost.group.position.copy(initial.position);ghost.group.quaternion.copy(initial.quaternion);}
      ghost.face.userData.kind='presentation-card';ghost.actions=[];ghost.active=false;
      ghost.handShufflePending=batch.origin?.handShufflePending||null;
      if(batch.origin?.shuffle?.inPlace) {
        // Promote an in-place slot only when a later movement needs history.
        // Its current tween and old face survive this authoritative update.
        ghost.shuffle=batch.origin.shuffle;batch.origin.shuffle=null;
        bindMaterialTexture(ghost.material,batch.origin.material.map);
      }
      ghost.movementSteps=[];retiringCards.add(ghost);
    }
    const finalRecord=cards.get(batch.toKey)||null,
      knownHand=finalRecord?.zone==='hand'&&!state?.spectator&&options.condition!=='Replay'&&
        state?.players?.[finalRecord.card.player]?.id===options.playerId?finalRecord.card:null;
    let previous=ghost.movementSteps.at(-1)?.toCard||ghost.motion?.movementStep?.toCard||ghost.card;
    for(const [index,event] of batch.events.entries()) {
      const fromZone=movementZone(event.from),toZone=movementZone(event.to),fromCard=movementCard(event,event.from,previous),toCard=movementCard(event,event.to,previous);
      // Private deck -> hand MOVE omits its code. The engine slot trail still
      // identifies this one final owner-hand instance; use its already visible
      // code rather than reverting a confirmed card to a back during travel.
      if(!toCard.code&&toZone==='hand'&&fromZone==='deck'&&['draw','move'].includes(event.type)&&
          !batch.events.slice(index+1).some(value=>value.shuffle_hand_step)&&sideFor(toCard.player)===0&&knownHand?.code)toCard.code=knownHand.code;
      const fromCount=event.fromCount||next.players[event.from.player]?.zones?.[fromZone]?.length||Math.max(1,event.from.sequence+1),toCount=event.toCount||next.players[event.to.player]?.zones?.[toZone]?.length||Math.max(1,event.to.sequence+1);
      const xyz=nativeXyzMaterialSpec(event),target=xyz?cardTarget(fromCard,fromZone,fromCount):cardTarget(toCard,toZone,toCount),spec=xyz|| (event.shuffle_hand_step?{duration:300,height:0,appeal:false}:event.hand_layout_step?{duration:100,height:0,appeal:false}:nativeSummonSpec(fromZone,toZone,toCard,event)||nativeMoveSpec(fromZone,toZone,sideFor(event.to.player),event.swap?'swap':event.type));
      const nativeTimeline=event.hand_layout_step?{duration:100,prelude:0,move:100,tail:0,skip:false}:eventTimelines?.get(Number(event.id))||nativeMovementTimelineSpec(fromZone,toZone,spec,event),start=Math.max(stepAt,eventStarts?.get(Number(event.id))??stepAt),
        end=start+(nativeTimeline.duration+positionWait(event))/rate,nextStart=eventStarts?.get(Number(batch.events[index+1]?.id)),
        between=(next.events||[]).filter(value=>Number(value.id)>Number(event.id)&&Number(value.id)<Number(batch.events[index+1]?.id??Infinity)),
        publicEnd=Math.max(end,...between.map(value=>(eventStarts?.get(Number(value.id))??end)+(eventTimelines?.get(Number(value.id))?.duration??presentationDuration(value))/rate)),
        hold=event.to_overlay?0:Math.max(positionWait(event),(Math.max(publicEnd,nextStart??end)-start)*rate-nativeTimeline.duration);
      ghost.movementSteps.push({event,fromCard,toCard,fromZone,toZone,fromCount,toCount,target,spec,nativeTimeline,start,hold});previous=toCard;stepAt=Math.max(publicEnd,nextStart??end);
    }
    ghost.finalRecord=finalRecord;
    if(ghost.finalRecord){ghost.finalRecord.motion=null;ghost.finalRecord.presentationHidden=ghost;}
    movementGhosts.set(batch.toKey,ghost);
    if(!ghost.motion) {
      if(!nextMovementStep(ghost,firstStepAt))releaseMovementGhost(ghost);
    }
  }
  function presentationCardAt(ref,eventId=Infinity) {
    const key=zoneKey(ref.player,ref.location,ref.sequence),overlay=Boolean(Number(ref.location)&0x80),
      matches=card=>zoneKey(card.player,card.location,card.sequence)===key&&
        Boolean(Number(card.location)&0x80)===overlay&&
        (!overlay||Number(card.material_index)===Number(ref.material_index));
    for(const ghost of movementGhosts.values()) {
      const steps=[ghost.motion?.movementStep,...ghost.movementSteps].filter(Boolean);
      for(const [index,step] of steps.entries())
        if(matches(step.toCard)&&Number(eventId)>=Number(step.event.id)&&Number(eventId)<Number(steps[index+1]?.event.id||Infinity))return {record:ghost,card:step.toCard,target:step.target};
      const first=steps[0];
      if(first&&Number(eventId)<Number(first.event.id)&&matches(first.fromCard))return {record:ghost,card:first.fromCard,target:cardTarget(first.fromCard,first.fromZone,first.fromCount)};
    }
    // GCS_Get requires the overlay bit and material index. A short field GPS
    // identifies its host, whose artwork must never animate for the material.
    if(overlay)return null;
    const record=cards.get(key);return record?{record,card:record.card,target:record.target}:null;
  }
  function ringEffect(
    position,
    color = 0x80dfff,
    duration = 700,
    start = presentationNow(),
    eventId = null,
    player = viewer,
  ) {
    if (state?.animations_enabled === false) return;
    if(effects.length>=64){const anchor=position.clone();deferredEffects.push({duration,play:at=>ringEffect(anchor,color,duration,at,eventId,player)});return;}
    const mesh = plane(
      8,
      8,
      own(
        new THREE.MeshBasicMaterial({
          color: courtEffectColor(color, player),
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      ),
      scene,
      position.clone().add(new THREE.Vector3(0, 0.13, 0)),
    );
    // RingGeometry carries genuine 3D perspective on the world ground.
    mesh.geometry.dispose();
    resources.delete(mesh.geometry);
    mesh.geometry = own(new THREE.RingGeometry(0.82, 1, 80));
    if (eventId !== null) mesh.userData.presentationEventId = eventId;
    effects.push({ mesh, start, duration, kind: "ring", nativeColor: color, player });
    return mesh;
  }
  function updatePile(player, zone, list) {
    const side = sideFor(player),
      key = `${player}:${zone}`;
    let pile = piles.get(key);
    if (zone === "grave" || zone === "banished") {
      const fixture = fixtures.get(
        `${side === 0 ? "near" : "far"}-${zone === "grave" ? "grave" : "banish"}`,
      );
      setLabel(fixture.inscription, list.length);
      fixture.hit.userData.player = player;
      fixture.hit.userData.location = FIELD_LOCATIONS[zone];
      return;
    }
    if (!pile) {
      const group = new THREE.Group(),
        topMaterial = own(new THREE.MeshBasicMaterial({ map: back }));
      const bodyGeometry = own(
          new THREE.BoxGeometry(CARD_WIDTH * 0.9, 0.09, CARD_HEIGHT * 0.9),
        ),
        edgeMaterial = own(new THREE.MeshBasicMaterial({ color: 0x817563 }));
      // BoxGeometry's +Y surface is group 2. Paint the card's actual surface
      // instead of placing a second plane .001 above it: at field-camera
      // distances those surfaces share depth-buffer values and tear the back
      // texture into fragments. Each physical card now has exactly one top.
      const bodyMaterials = [
        edgeMaterial,
        edgeMaterial,
        topMaterial,
        edgeMaterial,
        edgeMaterial,
        edgeMaterial,
      ];
      const body = own(
        new THREE.InstancedMesh(
          bodyGeometry,
          bodyMaterials,
          Math.max(64, list.length),
        ),
      );
      group.add(body);
      // A reversed deck exposes one physical top card. Replace its box;
      // putting another face plane above it would reintroduce depth tearing.
      const revealedMaterial=own(new THREE.MeshBasicMaterial({map:back})),revealedMaterials=bodyMaterials.slice();
      revealedMaterials[2]=revealedMaterial;
      const revealedTop=new THREE.Mesh(bodyGeometry,revealedMaterials);revealedTop.visible=false;revealedTop.userData.kind='native-deck-top';group.add(revealedTop);
      fieldRoot.add(group);
      const hit = new THREE.Mesh(
        own(
          new THREE.BoxGeometry(
            CARD_WIDTH * 0.9 + 0.6,
            1,
            CARD_HEIGHT * 0.9 + 0.6,
          ),
        ),
        own(
          new THREE.MeshBasicMaterial({
            transparent: true,
            opacity: 0,
            depthWrite: false,
          }),
        ),
      );
      group.add(hit);
      const border = outline(
        CARD_WIDTH * 0.9 + 0.45,
        CARD_HEIGHT * 0.9 + 0.45,
        0.2,
        own(
          new THREE.MeshBasicMaterial({
            color: 0x70dfff,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            side: THREE.DoubleSide,
          }),
        ),
        group,
        new THREE.Vector3(),
      );
      plane(
        CARD_WIDTH + 2,
        CARD_HEIGHT + 2,
        own(
          new THREE.MeshBasicMaterial({
            map: shadowTexture,
            transparent: true,
            depthWrite: false,
            opacity: 0.58,
          }),
        ),
        group,
        new THREE.Vector3(0, 0.001, 0),
      );
      const countLabel = label("", 8, 3, fieldRoot, new THREE.Vector3());
      pile = {
        group,
        body,
        bodyGeometry,
        bodyMaterials,
        capacity: Math.max(64, list.length),
        hit,
        border,
        countLabel,
        topMaterial,
        revealedTop,
        revealedMaterial,
      };
      hit.userData = {
        kind: "pile",
        player,
        zone,
        location: FIELD_LOCATIONS[zone],
        actions: [],
      };
      piles.set(key, pile);
    }
    const position = world(cardPosition(side, zone, 0)),
      stack = cardStackHeight(list.length);
    position.y = stack.base;
    pile.group.position.copy(position);
    pile.group.rotation.y =
      (side === 0 ? 0 : Math.PI) + (zone === "deck" ? 19.5 : -19.5) * DEG;
    if (list.length > pile.capacity) {
      pile.group.remove(pile.body);
      pile.body.dispose();
      resources.delete(pile.body);
      pile.capacity = list.length;
      pile.body = own(
        new THREE.InstancedMesh(
          pile.bodyGeometry,
          pile.bodyMaterials,
          pile.capacity,
        ),
      );
      pile.group.add(pile.body);
    }
    const matrix = new THREE.Matrix4();
    const publicTop=zone==='deck' && state?.board?.deck_reversed===true ? list.at(-1) : null,
      reveal=!!publicTop?.code;
    pile.revealedTop.visible=reveal;
    pile.revealedTop.userData.card=reveal?{...publicTop,player}:null;
    pile.revealedTop.position.set(0,.045+Math.max(0,list.length-1)*.11,0);
    if(reveal)bindMaterialTexture(pile.revealedMaterial,loadTexture(imageURL(publicTop.code),null,placeholder));
    pile.body.count = list.length-(reveal?1:0);
    if(pile.uploadedCount!==pile.body.count) {
      for (let index = 0; index < pile.body.count; index++) {
        matrix.makeTranslation(0, 0.045 + index * 0.11, 0);
        pile.body.setMatrixAt(index, matrix);
      }
      pile.body.instanceMatrix.needsUpdate = true;
      pile.body.computeBoundingSphere();pile.uploadedCount=pile.body.count;
    }
    pile.hit.scale.y = Math.max(0.3, stack.height);
    pile.hit.position.y = stack.height * 0.5;
    pile.border.position.y = stack.height + 0.004;
    bindMaterialTexture(pile.topMaterial,loadTexture(
      nativeCardBackImage(state?.players?.[player]?.appearance, DEFAULT_BACK),
      "/card-back.svg",
      placeholder,
    ));
    pile.group.visible = list.length > 0;
    setLabel(pile.countLabel, list.length);
    pile.countLabel.position
      .copy(position)
      .add(new THREE.Vector3(0, 0, side === 0 ? 5.7 : -5.7));
    pile.countLabel.position.y = 0.1;
  }
  function applyHighlights() {
    for (const record of cards.values()) {
      record.actions = [];
      record.highlight.material.opacity = 0;
    }
    for (const hit of zones.values()) {
      hit.userData.actions = [];
      hit.userData.selectable = false;
      hit.userData.placeSelection = false;
      hit.userData.selected = false;
      hit.material.opacity = 0;
      hit.userData.border.material.opacity = 0;
      hit.userData.disabled.visible=nativeDuelFieldDisabled(state?.board?.disabled_fields,playerFor(hit.userData.side),FIELD_LOCATIONS[hit.userData.zone],hit.userData.sequence);
    }
    for (const pile of piles.values()) {
      pile.hit.userData.actions = [];
      pile.border.material.opacity = 0;
    }
    for (const fixture of fixtures.values()) fixture.hit.userData.actions = [];
    for (const action of state?.prompt?.actions || []) {
      if(selectableActionIds && !selectableActionIds.has(String(action.id)))continue;
      const ref = action.card || action;
      if (ref.player === undefined || !ref.location) continue;
      // Overlay candidates belong to separate native material instances;
      // this scene renders their host, so keep their actions in the picker.
      if (ref.location & 0x80) continue;
      const key = zoneKey(ref.player, ref.location, ref.sequence),
        record = cards.get(key);
      if (record) record.actions.push(action);
      const zone = Object.keys(FIELD_LOCATIONS).find(
        (name) => FIELD_LOCATIONS[name] === (ref.location & 0x7f),
      );
      const hit = zones.get(`${sideFor(ref.player)}:${zone}:${ref.sequence}`);
      if (hit) {
        hit.userData.actions.push(action);
        hit.userData.selectable = !action.card;
        hit.userData.placeSelection = !action.card;
      }
      if (zone === "deck" || zone === "extra")
        piles.get(`${ref.player}:${zone}`)?.hit.userData.actions.push(action);
      if (zone === "grave" || zone === "banished")
        fixtures
          .get(
            `${sideFor(ref.player) === 0 ? "near" : "far"}-${zone === "grave" ? "grave" : "banish"}`,
          )
          ?.hit.userData.actions.push(action);
    }
    for (const selected of state?.selected_cards ||
      options.selectedCards ||
      []) {
      if (selected.location & 0x80) continue;
      const record = cards.get(
        zoneKey(selected.player, selected.location, selected.sequence),
      );
      if (record) record.selected = true;
      const zone = Object.keys(FIELD_LOCATIONS).find(
        (name) => FIELD_LOCATIONS[name] === (selected.location & 0x7f),
      );
      const hit = zones.get(
        `${sideFor(selected.player)}:${zone}:${selected.sequence}`,
      );
      if (hit) hit.userData.selected = true;
    }
    placeSelectionMode = [...zones.values()].some(
      (hit) => hit.userData.placeSelection && hit.userData.selectable,
    );
    if (placeSelectionMode) clearAppeal();
  }
  function attackPresentation(from, to,eventId=Infinity) {
    const captured=presentationCardAt(from,eventId),source=captured?.record,
      defender=to?presentationCardAt(to,eventId):null;
    const start =
      captured?.target.position.clone() ||
      world(cardPosition(sideFor(from.player), "monster", from.sequence));
    const target = to
      ? defender?.target.position.clone() ||
        world(cardPosition(sideFor(to.player), "monster", to.sequence))
      : world([0, 3, sideFor(from.player) === 0 ? 28 : -28]);
    start.y += 2;
    target.y += 2;
    return { source, card:captured?.card, defender:defender?.record,defenderCard:defender?.card,start,target };
  }
  function clearAttackLine() {
    if(!attackDeclaration)return;
    for(const mesh of attackDeclaration.meshes)releaseEffect({mesh});
    attackDeclaration=null;presentationNeedsRender=true;
  }
  function declareAttack(event,captured=attackPresentation(event.from,event.to,event.id)) {
    clearAttackLine();
    const points=nativeAttackLinePoints(captured.start.toArray(),captured.target.toArray()).map(point=>new THREE.Vector3(...point)),
      time={value:0},mask=loadTexture('/assets/mac-duel-effects/attack-mask.png'),meshes=[];
    // The publisher uses two 2-unit, camera-facing LineRenderers. The red
    // and green channels of Arrow_002 are masks, not display colours.
    for(const [index,name] of ['attack-chevron','attack-line'].entries()) {
      const texture=loadTexture(`/assets/mac-duel-effects/${name}.png`);
      texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
      const material=own(new THREE.MeshBasicMaterial({map:texture,color:courtEffectColor(0x81ddf6,event.from.player),
        transparent:true,opacity:index?.55:.85,depthWrite:false,side:THREE.DoubleSide}));
      material.userData.nativeTemporalUniforms={nativeArrowTime:time};
      material.onBeforeCompile=shader=>{
        shader.uniforms.nativeArrowTime=time;
        shader.uniforms.nativeArrowMask={value:mask};
        shader.fragmentShader='uniform float nativeArrowTime;\nuniform sampler2D nativeArrowMask;\n'+shader.fragmentShader.replace('#include <map_fragment>',
          `vec4 nativeArrow = texture2D(map, vec2(vMapUv.x + nativeArrowTime * .65, vMapUv.y));\nfloat nativeMask = ${index?'nativeArrow.r':'max(nativeArrow.r, nativeArrow.g)'};\ndiffuseColor.a *= nativeMask * texture2D(nativeArrowMask, vec2(.5,vMapUv.y)).r;`);
      };
      material.customProgramCacheKey=()=> `native-attack-ribbon-${index}`;
      const mesh=new THREE.Mesh(ribbonGeometry(points,2,index?5:5),material);
      mesh.userData.kind=index?'attack-declaration-glow':'attack-declaration-line';
      mesh.userData.presentationEventId=Number(event.id);scene.add(mesh);meshes.push(mesh);
    }
    attackDeclaration={meshes,event:{...event},time,start:presentationNow()};
  }
  const ribbonTangent=new THREE.Vector3(),ribbonView=new THREE.Vector3(),ribbonSide=new THREE.Vector3();
  function ribbonGeometry(points,width,repeatLength=5,existing=null) {
    const geometry=existing||own(new THREE.BufferGeometry());
    if(!existing) {
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(points.length*6),3));
      geometry.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(points.length*4),2));
      const indices=[];
      for(let index=1;index<points.length;index++){const base=index*2;indices.push(base-2,base-1,base,base-1,base+1,base);}
      geometry.setIndex(indices);
    }
    const vertices=geometry.attributes.position.array,uvs=geometry.attributes.uv.array;let length=0;
    for(let index=0;index<points.length;index++) {
      const point=points[index];
      if(index)length+=point.distanceTo(points[index-1]);
      ribbonTangent.copy(points[index+1]||point).sub(points[index-1]||point).normalize();
      ribbonView.copy(camera.position).sub(point).normalize();
      const side=ribbonSide.crossVectors(ribbonTangent,ribbonView).normalize().multiplyScalar(width/2),vertex=index*6,uv=index*4;
      vertices[vertex]=point.x-side.x;vertices[vertex+1]=point.y-side.y;vertices[vertex+2]=point.z-side.z;
      vertices[vertex+3]=point.x+side.x;vertices[vertex+4]=point.y+side.y;vertices[vertex+5]=point.z+side.z;
      uvs[uv]=uvs[uv+2]=length/repeatLength;uvs[uv+1]=0;uvs[uv+3]=1;
    }
    geometry.attributes.position.needsUpdate=true;geometry.attributes.uv.needsUpdate=true;
    geometry.computeBoundingSphere();
    return geometry;
  }
  function playAttack(
    from,
    to,
    captured = null,
    at = presentationNow(),
    eventId = null,
    battleEvent = null,
  ) {
    if (disposed || !from || state?.animations_enabled === false) return;
    const { source, start, target } = captured || attackPresentation(from, to);
    const spec=nativeAttackImpactSpec(battleEvent||{to},captured?.card||source?.card,captured?.defenderCard,sideFor(from.player)),
      {high,duration}=spec;
    // ABLoader loads the hit prefab synchronously in native Battle. Begin its
    // HTTP texture requests during windup, before the 400/650ms hit callback.
    for(const layer of spec.layers)if(layer.texture)loadTexture(`/assets/mac-duel-effects/${layer.texture}.png`);
    if(effects.length>=64){deferredEffects.push({duration,play:now=>playAttack(from,to,captured,now,eventId,battleEvent)});return;}
    const [attribute,nativeColor]=nativeAttackAttribute(captured?.card||source?.card),
      vector=target.clone().sub(start),points=Array.from({length:10},(_,index)=>start.clone().addScaledVector(vector,index*.0001)),
      geometry = ribbonGeometry(points,high?5:3,high?10:7),
      material = own(
        new THREE.MeshBasicMaterial({
          map:loadTexture(`/assets/mac-duel-effects/attack-${attribute}.png`),
          color:nativeColor,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side:THREE.DoubleSide,
        }),
      );
    material.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',
      'vec4 nativeTrail = texture2D(map, vMapUv);\ndiffuseColor.a *= max(nativeTrail.r, nativeTrail.g) * sin(vMapUv.y * 3.14159265);');};
    material.customProgramCacheKey=()=> 'native-attack-trail';
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.kind='native-attack-trail';
    mesh.userData.capturedAnchor=start.toArray();
    if (eventId !== null) mesh.userData.presentationEventId = eventId;
    scene.add(mesh);
    effects.push({
      mesh,
      start: at,
      duration,
      kind: "attack",
      nativeColor,
      player: from.player,
      target,
      source,
      origin:start.clone(),
      vector,
      vectorArray:vector.toArray(),
      trailPoints:points,
      high,
      impactAt:spec.impactAt/duration,
      impactSpec:spec,
      event:{...(battleEvent||{}),id:eventId,from,to},
      guard:spec.guard,
      direct:spec.direct,
    });
    sound(spec.tailSound,{...(battleEvent||{}),from,to});
    if(source) {
      const flash=new THREE.Mesh(own(new THREE.PlaneGeometry(7.2,9.8)),
        own(new THREE.MeshBasicMaterial({map:loadTexture('/assets/mac-duel-effects/attack-flash.png'),color:nativeColor,
          transparent:true,opacity:0,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending})));
      flash.rotation.x=-Math.PI/2;scene.add(flash);
      effects.push({mesh:flash,kind:'attack-flash',source,start:at,duration,high,nativeColor,player:from.player});
    }
    if (source) {
      source.attack = {
        start: at,
        target: target.clone().sub(start),
        anchor:start.clone().add(new THREE.Vector3(0,-2,0)),
        high,
        rotation:source.target.quaternion.clone(),
        stats:battleEvent?.attacker,
      };
    }
  }
  function releaseEffect(effect) {
    scene.remove(effect.mesh);
    if(effect.nativeEffect){effect.nativeEffect.dispose();return;}
    for(const texture of effect.textures||[])if(resources.has(texture)){texture.dispose();resources.delete(texture);}
    const release=new Set();
    effect.mesh.traverse(object=>{for(const value of [object.geometry,...(Array.isArray(object.material)?object.material:[object.material])])if(value)release.add(value);});
    for (const value of release) {
      if (!value) continue;
      if (value.map && resources.has(value.map) && !cachedTextures.has(value.map)) { value.map.dispose(); resources.delete(value.map); }
      value.dispose(); resources.delete(value);
    }
  }
  function playAttackImpact(effect,now) {
    if(effect.impact)return;
    effect.impact=true;
    const nativeEffect=createNativeAttackImpact(effect.impactSpec,loadTexture),
      // Retain the exact impact time when one slow frame crosses it.
      start=effect.start+effect.impactSpec.impactAt/playbackRate();
    nativeEffect.group.position.copy(effect.target).add(new THREE.Vector3(0,3,0));
    nativeEffect.update((now-start)*playbackRate(),camera);scene.add(nativeEffect.group);
    effects.push({mesh:nativeEffect.group,nativeEffect,kind:'attack-impact',start,duration:5000});
    landingCameraShake={...effect.impactSpec.cameraShake,start};
    sound(effect.impactSpec.hitSound,effect.event);
  }
  function referencePosition(ref) {
    if (!ref) return new THREE.Vector3();
    const zone = Object.keys(FIELD_LOCATIONS).find(name => FIELD_LOCATIONS[name] === (Number(ref.location) & 0x7f));
    if(Number(ref.location)&0x80)return cardTarget({...ref,position:1},zone,ref.sequence+1).position;
    return cards.get(zoneKey(ref.player, ref.location, ref.sequence))?.target.position.clone()
      || world(cardPosition(sideFor(ref.player), zone, ref.sequence));
  }
  function removeChain(number, now) {
    const marker = chainMarkers.get(number);
    if (!marker) return;
    if (now !== undefined) { marker.spot.end(now); return; }
    marker.spot.dispose();
    chainMarkers.delete(number);
  }
  function chainSpotPlacement(at) {
    const zone=movementZone(at),position=referencePosition(at);
    if(zone==='hand')position.y+=3;
    else if(zone==='deck'||zone==='extra')position.y+=.11*(state?.players?.[at.player]?.zones?.[zone]?.length||0);
    return {position,scale:zone==='spell'?[.8,1,.8]:zone==='deck'||zone==='extra'?[.9,1,.9]:[1,1,1]};
  }
  function setChain(entry, now = presentationNow()) {
    if (!entry?.at || state?.animations_enabled===false) return;
    let marker = chainMarkers.get(entry.number);
    if (!marker) {
      const spot=createNativeChainSpot({number:entry.number,loadTexture:url=>loadTexture(url,undefined,placeholder),
        ...chainSpotPlacement(entry.at),now,settled:!entry.type});
      scene.add(spot.root);
      marker = {number:spot.number,base:spot.base,spot,at:{...entry.at},start:now};
      chainMarkers.set(entry.number, marker);
    } else if(entry.type==='chain_chained') {
      // CHAINING captured the card before activation costs. CHAINED uses its
      // current engine location, including a MOVE into the graveyard while
      // another card took its former hand slot.
      const {position,scale}=chainSpotPlacement(entry.at);marker.spot.setPosition(position,scale);
      marker.at={...entry.at};
    }
    marker.resolving = entry.resolving;
    marker.negated = entry.negated;
    marker.card = entry.card||entry.publicCard||marker.card;
    if (entry.resolving&&!marker.resolvingStarted) {
      marker.start=now;marker.spot.resolve(now,!entry.type);marker.resolvingStarted=true;
    }
  }
  function releaseCardActivation(record) {
    record.activation?.negationEffect?.dispose();
    record.activation?.activeEffect?.dispose();
    for(const saved of record.activation?.overlay||[]) {
      saved.object.renderOrder=saved.renderOrder;
      if(saved.cloned){saved.object.material.dispose();resources.delete(saved.object.material);saved.object.material=saved.originalMaterial;}
      else Object.assign(saved.object.material,saved.material);
    }
    record.activation=null;
    if(record.monochrome)record.monochrome.value=['monster','spell'].includes(record.zone)&&Boolean(Number(record.card.status)&1)?1:0;
  }
  function activateCard(entry, now, negated = false) {
    if(!entry.at||state?.animations_enabled===false)return;
    const actual=presentationCardAt(entry.at,entry.id);let record=actual?.record;
    const publicCard=entry.publicCard||state?.chains?.find(chain=>chain.number===entry.number)?.card;
    const zone=movementZone(entry.at);
    if(!zone)return;
    if(!record) {
      if(!['deck','extra','grave','banished'].includes(zone)&&!(Number(entry.at.location)&0x80))return;
      const card={...(publicCard||{code:0}),...entry.at,position:publicCard?.position??1};
      record=createCard(card,zone,entry.at.sequence+1);record.face.userData.kind='presentation-card';
      record.transientActivation=true;retiringCards.add(record);
    }
    releaseCardActivation(record);
    const texture=publicCard?.code?loadTexture(imageURL(publicCard.code),null,placeholder):record.material.map;
    record.material.map=texture;
    const overlay=[];
    record.group.traverse(object=>{
      if(!object.isMesh)return;
      const originalMaterial=object.material,cloned=originalMaterial===edgeMaterial;
      if(cloned)object.material=own(originalMaterial.clone());
      overlay.push({object,originalMaterial,cloned,renderOrder:object.renderOrder,material:{transparent:object.material.transparent,depthTest:object.material.depthTest,depthWrite:object.material.depthWrite}});
      object.material.transparent=true;object.material.depthTest=false;object.material.depthWrite=false;object.renderOrder=1001;
    });
    let activeEffect=null,negationEffect=null;
    if(negated) {negationEffect=createNativeNegationEffect(loadTexture);negationEffect.group.position.y=.1;record.group.add(negationEffect.group);}
    else {
      activeEffect=createNativeCardActivation(loadTexture);record.group.add(activeEffect.group);
    }
    record.activation={start:now,duration:nativeActivationDuration(negated),negated,zone,texture,overlay,activeEffect,negationEffect,baseScale:actual?.target?.scale??record.group.scale.x};
    notifyPresentationCard(publicCard||record.card,entry.at,entry);
    record.material.needsUpdate=true;
  }
  function landSummon(event,now) {
    const spec=nativeSummonLandingSpec(event.card,event.kind,event.cutin,event.landingContext);
    if(spec.landing) {
      summonLandingEffect(event,spec,now);
      sound(spec.sound.replace(/^SE_/,'').toLowerCase().replaceAll('_','-'),event);
      if(spec.cameraShake)landingCameraShake={...spec.cameraShake,start:now};
    }
    if(!spec.shakeLevel)return;
    const source=presentationCardAt(event.at,event.id)?.record;
    for(const record of [...cards.values(),...retiringCards]) {
      if(record===source||record.presentationHidden||!['monster','spell'].includes(record.zone))continue;
      const anchor=record.target.position.clone(),direction=event.position.clone().sub(anchor),distance=direction.length();direction.normalize().y=0;
      record.landingBounce={start:now,level:spec.shakeLevel,distance,axis:new THREE.Vector3().crossVectors(direction,new THREE.Vector3(0,1,0)).normalize(),anchor,rotation:record.target.quaternion.clone(),duration:nativeLandingBounce(distance,0,spec.shakeLevel).duration};
    }
  }
  function summonLandingEffect(event,spec,now) {
    // Unported Unity shaders must not turn into a Web-designed glow/ring.
    // Keep their source metadata, but only render explicitly supported layers.
    const nativeLayers=spec.layers.filter(layer=>['texture','native-texture','native-ring'].includes(layer.shader) && layer.material_state &&
      (!layer.billboard || [0,1,2].includes(layer.alignment)));
    if(!nativeLayers.length)return;
    const root=new THREE.Group(),nativeRoot=new THREE.Group(),layers=[],geometryCache=new Map(),effectTextures=new Set();
    root.userData={kind:'native-summon-landing',family:spec.family,variant:spec.variant,
      presentationEventId:event.id,effectPrefab:spec.effectPrefab,impactPrefab:spec.impactPrefab,sound:spec.sound};
    root.position.copy(event.position);nativeRoot.scale.z=-1;root.add(nativeRoot);
    for(const layer of nativeLayers) {
      const native=layer.material_state,blendFactors=[THREE.ZeroFactor,THREE.OneFactor,THREE.DstColorFactor,THREE.SrcColorFactor,
          THREE.OneMinusDstColorFactor,THREE.SrcAlphaFactor,THREE.OneMinusSrcColorFactor,THREE.DstAlphaFactor,
          THREE.OneMinusDstAlphaFactor,THREE.SrcAlphaSaturateFactor,THREE.OneMinusSrcAlphaFactor],
        depthFunctions=[THREE.AlwaysDepth,THREE.NeverDepth,THREE.LessDepth,THREE.EqualDepth,THREE.LessEqualDepth,
          THREE.GreaterDepth,THREE.NotEqualDepth,THREE.GreaterEqualDepth,THREE.AlwaysDepth],
        material=new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:0,
          depthTest:native.ztest!==0,depthFunc:depthFunctions[native.ztest],depthWrite:native.zwrite===1,
          side:native.cull===0?THREE.DoubleSide:native.cull===1?THREE.BackSide:THREE.FrontSide,
          blending:THREE.CustomBlending,blendSrc:blendFactors[native.src_blend],blendDst:blendFactors[native.dst_blend],
          blendSrcAlpha:blendFactors[native.src_blend_alpha??native.src_blend],
          blendDstAlpha:blendFactors[native.dst_blend_alpha??native.dst_blend]}),
        layerTextures=new Set(),textureMetadata=Object.values(layer.native_properties?.textures||{}),
        loadLandingTexture=(url,metadata)=>{
          const source=loadTexture(url),map=own(source.clone()),entry=metadata||textureMetadata.find(item=>
            item.texture===url)||{},space=entry.color_space||native.texture_color_space,
            wrapping=[THREE.RepeatWrapping,THREE.ClampToEdgeWrapping,THREE.MirroredRepeatWrapping],mipmaps=entry.mip_count>1;
          map.colorSpace=space==='linear'?THREE.NoColorSpace:THREE.SRGBColorSpace;
          map.wrapS=wrapping[entry.wrap_u]??source.wrapS;map.wrapT=wrapping[entry.wrap_v]??source.wrapT;
          map.magFilter=entry.filter_mode===0?THREE.NearestFilter:THREE.LinearFilter;
          map.minFilter=entry.filter_mode===0?(mipmaps?THREE.NearestMipmapNearestFilter:THREE.NearestFilter):
            mipmaps?(entry.filter_mode===2?THREE.LinearMipmapLinearFilter:THREE.LinearMipmapNearestFilter):THREE.LinearFilter;
          map.generateMipmaps=mipmaps;
          map.userData.assetReady=false;layerTextures.add(map);effectTextures.add(map);
          // Clones isolate the publisher's material color space and sampler
          // from textures used by other effects. Never display loading white.
          afterTexture(source,loaded=>{
            if(disposed||!resources.has(map))return;
            map.image=loaded.image;map.anisotropy=loaded.anisotropy;map.userData.assetReady=true;map.needsUpdate=true;
          });
          return map;
        },
        ring=nativeSummonRingSupported(layer),configured=ring?
          {supported:configureNativeSummonMaterial(material,layer)}:
          configureNativeSummonTexture(material,layer,{loadTexture:loadLandingTexture});
      if(!configured.supported){material.dispose();continue;}
      own(material);
      const emitter=new THREE.Group();nativeRoot.add(emitter);
      // Defence rotates both special prefabs, but normal Advance rotates
      // only its separate impact. Hand retains its authored ATK/DEF child.
      const impact=layer.transforms.some(node=>/S[12]imp_/.test(node.name));
      emitter.rotation.y=event.kind==='special'?spec.effectRotation:impact?spec.impactRotation:0;
      let parent=emitter;
      for(const transform of layer.transforms) {
        const node=new THREE.Group();node.position.fromArray(transform.position);
        node.quaternion.fromArray(transform.quaternion);node.scale.fromArray(transform.scale);parent.add(node);parent=node;
      }
      let geometry;
      if(layer.geometry) {
        if(!geometryCache.has(layer.geometry)) {
          const data=spec.geometries[layer.geometry],value=own(new THREE.BufferGeometry());
          value.setAttribute('position',new THREE.Float32BufferAttribute(data.positions,3));
          value.setAttribute('uv',new THREE.Float32BufferAttribute(data.uv,2));value.setIndex(data.indices);
          geometryCache.set(layer.geometry,value);
        }
        geometry=geometryCache.get(layer.geometry);
      } else geometry=own(new THREE.PlaneGeometry(1,1));
      const mesh=new THREE.Mesh(geometry,material);
      mesh.userData={kind:'native-summon-layer',particle:layer.name,material:layer.material,summonEventId:event.id,
        nativeSummonShader:layer.native_shader,nativeSummonTextures:[...layerTextures]};
      parent.add(mesh);layers.push({mesh,layer,parent,configured,layerTextures});
    }
    if(!layers.length){for(const map of effectTextures){map.dispose();resources.delete(map);}return;}
    scene.add(root);effects.push({mesh:root,kind:'summon-landing',start:now,duration:spec.lifetime,layers,textures:effectTextures});
  }
  function confirmUsesList(event) {
    const condition=options.condition||state?.condition||(state?.mode==='ai-vs-ai'?'Watch':'Duel');
    return event.list_only&&condition==='Duel';
  }
  function confirmCards(event,now) {
    if(Number(event.native_message)===30){confirmDeckTop(event,now);return;}
    if(confirmUsesList(event)) {
      if(!event.cards?.length||!options.onConfirmCards)return;
      activeConfirmList=event;
      try {options.onConfirmCards(event);}
      catch(error){activeConfirmList=null;reportSceneError(error,{phase:'confirm'});return;}
      if(options.isConfirmCardsBusy?.(event)) {presentationHoldAt=now;presentationHoldRawAt=rawPresentationNow();}
      else activeConfirmList=null;
      return;
    }
    for(const [fallbackIndex,entry] of (event.cards||[]).slice(0,255).entries()) {
      const zone=movementZone(entry.at);if(!zone||!entry.card?.code)continue;
      let record=presentationCardAt(entry.at,event.id)?.record;
      if(!record) {
        const card={...entry.card,...entry.at,position:entry.card.position??1};
        record=createCard(card,zone,entry.at.sequence+1);record.face.userData.kind='presentation-card';
        record.transientConfirmation=true;retiringCards.add(record);
      }
      const index=Math.max(0,Math.min(254,Number(entry.index??fallbackIndex)||0));
      record.confirmation={start:now+index*1000/playbackRate(),duration:1000,zone,entry,event,started:false,
        hidden:!cardFaceVisible(record.card,record.zone),texture:loadTexture(imageURL(entry.card.code),null,placeholder)};
      if(record.transientConfirmation){record.group.visible=false;record.shadow.visible=false;}
    }
  }
  function confirmDeckTop(event,now) {
    const count=Number(event.count??event.cards?.length)||0,spec=nativeDecktopConfirmSpec(count),player=Number(event.player)||0,
      disclosed=(event.cards||[]).slice(0,255),deckCount=disclosed.length?Math.max(...disclosed.map(entry=>Number(entry.at?.sequence)+1)):state.players[player].zones.deck.length;
    confirmationCamera={start:now,count,player};
    for(const [fallbackIndex,entry] of disclosed.entries()) {
      if(!entry.card?.code||!entry.at)continue;
      const index=Math.max(0,Math.min(254,Number(entry.index??fallbackIndex)||0)),card={...entry.card,...entry.at,position:entry.card.position??8},
        record=createCard(card,'deck',deckCount),top={...card,sequence:Math.max(0,deckCount-1)};
      record.target=cardTarget(top,'deck',deckCount);record.group.position.copy(record.target.position);record.group.quaternion.copy(record.target.quaternion);
      record.face.userData.kind='presentation-card';record.transientConfirmation=true;retiringCards.add(record);
      record.confirmation={start:now+index*spec.interval/playbackRate(),duration:spec.cardDuration,zone:'deck',entry,event,started:false,decktop:true,index,
        singleDeck:deckCount===1,hidden:!state.board?.deck_reversed,texture:loadTexture(imageURL(entry.card.code),undefined,placeholder)};
      record.group.visible=false;record.shadow.visible=false;
    }
  }
  function releaseConfirmList(cancel=false) {
    const event=activeConfirmList;activeConfirmList=null;
    if(!event)return;
    if(presentationHoldRawAt!==null)presentationHoldTotal+=rawPresentationNow()-presentationHoldRawAt;
    presentationHoldAt=null;presentationHoldRawAt=null;
    if(cancel&&event) {
      try {options.onConfirmCardsCanceled?.(event);}
      catch(error){reportSceneError(error,{phase:'confirm-cancel'});}
    }
  }
  function releaseSummonCutin(cancel=false) {
    const pending=activeSummonCutin;activeSummonCutin=null;
    if(!pending)return;
    // Preserve the time observed when the cutin began. Its own clock keeps
    // running, while the native 600/800ms field sequence waits for completion.
    if(presentationHoldAt!==null)presentationHoldTotal=rawPresentationNow()-presentationHoldAt;
    presentationHoldAt=null;presentationHoldRawAt=null;presentationNeedsRender=true;
    if(cancel){try{options.onSummonCutinCanceled?.();}catch(error){reportSceneError(error,{phase:'summon-cancel'});}}
  }
  function startSummonCutin(now) {
    if(activeSummonCutin||activeConfirmList||!options.playCutin||!presentationEnabled(state,'cutin')||!presentationEnabled(state,'summon'))return;
    // Only the earliest eligible summon is needed. Scan without allocating
    // and sorting a full candidate list on every idle animation frame.
    let record;
    for(const collection of [cards,retiringCards])for(const candidate of collection.values()) {
      const motion=candidate.motion;
      if(!motion?.summon||!motion.movementStep||motion.cutinChecked||!(motion.start<=now))continue;
      if(!record||motion.start<record.motion.start||motion.start===record.motion.start&&Number(motion.movementStep.event.id)<Number(record.motion.movementStep.event.id))record=candidate;
    }
    if(!record||now<nextPresentationAt||presentationQueue.some(event=>Number(event.id)<Number(record.motion.movementStep?.event.id)))return;
    const motion=record.motion;motion.cutinChecked=true;
    const pending={motion,room:state.id};activeSummonCutin=pending;
    const step=motion.movementStep,card=step.toCard||record.card,delay=Math.max(0,now-motion.start),eventId=Number(step.event.id);
    if(delay) {
      // A late RAF or a preceding native message can reach this gate after
      // its planned start. Re-anchor only this and later scheduled work;
      // rewinding the global clock would replay the preceding activation.
      for(const candidate of [...cards.values(),...retiringCards]) {
        const next=candidate.motion;
        if(next?.movementStep&&Number(next.movementStep.event.id)>=eventId)next.start+=delay;
      }
      for(const event of presentationQueue)if(Number(event.id)>=eventId)event.notBefore=(event.notBefore||0)+delay;
    }
    // MoveAsync awaits CutinViewer.Play before starting the 600/800ms
    // parent/pivot sequence. Pause only this scene timeline: Spine retains
    // the shared native playback clock and can finish while Watch is stopped.
    presentationHoldAt=now;presentationHoldRawAt=rawPresentationNow();
    try {
      Promise.resolve(options.playCutin(card,step?.event.id,{player:card.player,viewerSide:viewer})).then(played=>{
        if(activeSummonCutin!==pending||disposed||state?.id!==pending.room)return;
        motion.cutinPlayed=played===true;
        if(step)step.cutinPlayed=motion.cutinPlayed;
        const landing=presentationQueue.find(event=>event.type==='summon'&&Number(event.id)>=Number(step?.event.id)&&event.at&&zoneKey(event.at.player,event.at.location,event.at.sequence)===zoneKey(card.player,card.location,card.sequence));
        if(landing)landing.cutin=motion.cutinPlayed;
      }).catch(error=>{
        if(activeSummonCutin===pending&&!disposed)reportSceneError(error,{phase:'summon-cutin'});
      }).finally(()=>{
        if(activeSummonCutin===pending&&!disposed&&state?.id===pending.room)releaseSummonCutin();
      });
    } catch(error){releaseSummonCutin();reportSceneError(error,{phase:'summon-cutin'});}
  }
  function diceTexture(number, color) {
    const image = document.createElement("canvas"); image.width=image.height=128;
    const context = image.getContext("2d");
    context.fillStyle = color; context.fillRect(0,0,128,128);
    context.fillStyle="#ffffff";
    const pips = {1:[[64,64]],2:[[32,32],[96,96]],3:[[32,32],[64,64],[96,96]],4:[[32,32],[96,32],[32,96],[96,96]],5:[[32,32],[96,32],[64,64],[32,96],[96,96]],6:[[32,32],[32,64],[32,96],[96,32],[96,64],[96,96]]};
    for(const [x,y] of pips[number]) context.fillRect(x-8,y-8,16,16);
    const texture=own(new THREE.CanvasTexture(image));texture.colorSpace=THREE.SRGBColorSpace;return texture;
  }
  function randomPresentation(event, now) {
    if (!presentationEnabled(state, event.type)) return;
    const results = event.results || [], color = sideFor(event.player) === 0 ? "#198dc9" : "#bd3548";
    results.forEach((result,index) => {
      if(effects.length>=64){deferredEffects.push({duration:event.type==='dice'?2000:3000,play:at=>randomPresentation({...event,results:[result],presentation_index:event.presentation_index??index,presentation_count:event.presentation_count??results.length},at)});return;}
      let mesh;
      if (event.type === "dice") {
        // BoxGeometry order +X,-X,+Y,-Y,+Z,-Z follows the native dice rotations.
        const materials=[4,3,1,6,2,5].map(value=>own(new THREE.MeshBasicMaterial({map:diceTexture(value,color),transparent:true})));
        mesh=new THREE.Mesh(own(new THREE.BoxGeometry(5,5,5)),materials);
      } else {
        mesh=new THREE.Mesh(own(new THREE.CylinderGeometry(3.2,3.2,.45,40)),[
          own(new THREE.MeshBasicMaterial({color:0xdcb86a,transparent:true})),
          own(new THREE.MeshBasicMaterial({map:textTexture("Ⅰ"),color:sideFor(event.player)===0?0x70d8ff:0xf28598,transparent:true})),
          own(new THREE.MeshBasicMaterial({map:textTexture("Ⅱ"),color:sideFor(event.player)===0?0x70d8ff:0xf28598,transparent:true})),
        ]);
      }
      mesh.position.set(((event.presentation_index??index)-((event.presentation_count??results.length)-1)/2)*(event.type==="dice"?10:16),3,0);
      mesh.userData.presentationEventId=event.id;scene.add(mesh);
      effects.push({mesh,start:now,duration:event.type==="dice"?2000:3000,kind:event.type,result});
    });
  }
  function clearPresentation() {
    for(const entry of pileTimelineEffects)entry.cue.dispose();pileTimelineEffects.clear();
    chainResolve.clear();chainResolution=null;chainPresentationLinks.clear();
    releaseSummonCutin(true);releaseConfirmList(true);presentationHoldTotal=0;
    landingCameraShake=null;confirmationCamera=null;
    for(const pile of piles.values()){pile.confirmHiddenUntil=0;pile.group.visible=(state?.players?.[pile.hit.userData.player]?.zones?.[pile.hit.userData.zone]?.length||0)>0;}
    presentationQueue.length = 0;
    effectApplied.clear();
    targetCues.length = 0;
    deferredEffects.length = 0;
    nextPresentationAt = 0;
    clearAttackLine();
    for (const effect of effects) releaseEffect(effect);
    effects.length = 0;
    for (const number of chainMarkers.keys()) removeChain(number);
    for (const record of retiringCards) {
      if(record.finalRecord?.presentationHidden===record)record.finalRecord.presentationHidden=null;
      removeCard(record);
    }
    retiringCards.clear();
    movementGhosts.clear();
    movementSounds.clear();
    resetLifePoints();
    for (const record of cards.values()) {
      record.attack=null;record.landingBounce=null;record.confirmation=null;record.shuffle=null;record.handShufflePending=null;releaseCardActivation(record);record.material.color.setHex(0xffffff);
      record.material.map=cardTexture(record.card,record.zone);record.material.needsUpdate=true;
    }
    activationBackdrop.visible=false;activationBackdrop.material.opacity=0;
  }
  function settlePresentation() {
    clearPresentation();
    for(const record of cards.values()) {
      record.motion=null;record.group.visible=!record.presentationHidden;
      record.group.position.copy(record.target.position);record.group.quaternion.copy(record.target.quaternion);record.group.scale.setScalar(record.target.scale);
      record.shadow.position.set(record.group.position.x,.027,record.group.position.z);
      record.shadow.visible=record.group.visible&&record.zone!=='hand'&&state?.shadow!==false;
    }
  }
  function queuePresentation(event,notBefore=0,landingContext=null) {
    if (state?.animations_enabled === false) return;
    if(event.type==='chain'||event.type==='chain_chained') {
      chainPresentationLinks.set(event.number,{...chainPresentationLinks.get(event.number),...event,controller:chainPresentationLinks.get(event.number)?.controller??event.controller??event.at?.player});
      for(const link of chainPresentationLinks.values())link.chain_count=Math.max(Number(link.chain_count)||0,Number(event.number)||0);
      if(event.type==='chain_chained')event={...event,links:event.links||[...chainPresentationLinks.values()].filter(link=>link.number<=event.number&&link.number>=event.number-3)};
    }
    if(event.type==='chain_resolving') {
      const link=chainPresentationLinks.get(event.number);
      event={...event,chain_count:event.chain_count??link?.chain_count,card:event.card||link?.card,
        links:event.links||[...chainPresentationLinks.values()].filter(link=>link.number<=event.number&&link.number>=event.number-2)};
    }
    if(event.type==='chain_end')chainPresentationLinks.clear();
    if ((event.type === "attack" || event.type === "battle") && event.from) {
      const captured=attackPresentation(event.from,event.to,event.id);
      const declaration=event.type==='attack'&&event.native_message===110,
        spec=nativeBattleSpec(event,captured.card,captured.defenderCard);
      const impact=nativeAttackImpactSpec(event,captured.card,captured.defenderCard,sideFor(event.from.player));
      for(const layer of impact.layers)if(layer.texture)loadTexture(`/assets/mac-duel-effects/${layer.texture}.png`);
      presentationQueue.push({
        ...event,
        id: Number(event.id),
        type: event.type,
        from: { ...event.from },
        to: event.to ? { ...event.to } : null,
        captured,
        duration:declaration?200:event.type==='battle'&&event.damage_next?spec.impactAt:spec.duration,
      });
    } else if (event.type === "summon" && event.at) {
      const ref = event.at,
        record = cards.get(zoneKey(ref.player, ref.location, ref.sequence));
      const zone = Object.keys(FIELD_LOCATIONS).find(
        (zone) => FIELD_LOCATIONS[zone] === (Number(ref.location) & 0x7f),
      );
      if (!zone) return;
      presentationQueue.push({
        ...event,
        id: Number(event.id),
        type: "summon",
        position:
          record?.target.position.clone() ||
          world(cardPosition(sideFor(ref.player), zone, ref.sequence)),
        landingContext,
        card:event.card||presentationCardAt(ref,event.id)?.card,
        duration:presentationDuration(event),
      });
    } else if (["effect_applied","shuffle_hand","confirm","chain","chain_chained","chain_resolving","chain_solved","chain_end","chain_negated","set","targets","damage","recover","cost","lp","dice","coin","attack_disabled","attack_end","phase"].includes(event.type)) {
      const duration=presentationDuration(event);
      if(event.type==='effect_applied'&&event.card?.code)loadTexture(imageURL(event.card.code));
      presentationQueue.push({...event,duration,publicCard:event.card||state?.chains?.find(chain=>chain.number===event.number)?.card});
    }
    if(presentationQueue.at(-1)?.id===Number(event.id))presentationQueue.at(-1).notBefore=notBefore;
    // Pending event descriptors form a lossless FIFO. Only a running effect
    // allocates geometry; the live transient mesh pool is capped at 64.
  }
  function playNextPresentation(now) {
    if(activeConfirmList&&options.isConfirmCardsBusy?.(activeConfirmList))return;
    if (
      state?.animations_enabled === false ||
      now < nextPresentationAt ||
      !presentationQueue.length || deferredEffects.length || targetCues.length || now<(presentationQueue[0]?.notBefore||0)
    )
      return;
    if(effects.length>=64&&['attack','battle','summon','chain_resolving','chain_negated','set','position','targets','dice','coin'].includes(presentationQueue[0].type))return;
    const event = presentationQueue.shift(),timelineStart=['shuffle_hand','chain','chain_chained','chain_resolving'].includes(event.type)?
      Number.isFinite(event.notBefore)?event.notBefore:nextPresentationAt||now:now;
    if(event.type==='chain')sound('activate',event);
    else if(["dice","coin"].includes(event.type))sound(event.type,event);
    if(event.type==='attack'&&event.native_message===110) {
      declareAttack(event,event.captured);
      if(!event.to)sound('da-text',event);
    }
    else if (event.type === "attack" || event.type === "battle") {
      clearAttackLine();
      playAttack(event.from,event.to,event.captured,now,event.id,event.type==='battle'?event:null);
    }
    else if(['attack_disabled','attack_end','phase'].includes(event.type))clearAttackLine();
    else if(event.type==='shuffle_hand')shuffleHand(event,timelineStart);
    else if(event.type==="summon" && presentationEnabled(state,"summon")) landSummon(event,now);
    // Native Chaining only lifts the activated card. AddChain creates the
    // field marker on CHAINED, after its activation costs have moved cards.
    else if(event.type==="chain") activateCard(event,timelineStart);
    else if(event.type==="chain_chained") {
      setChain(event,timelineStart);const marker=chainMarkers.get(event.number);if(marker)marker.hideUntil=timelineStart;
      // ChainSpot mutes its first-chain sound. Later markers play it at
      // CHAINED, independently of the stack director's own audio tracks.
      if(Number(event.number)>1)sound('chain',event);
      chainResolve.playStack(event,state,timelineStart,sideFor);
    }
    else if(event.type==="confirm") confirmCards(event,now);
    else if(event.type==='effect_applied') {
      effectApplied.play(event);notifyPresentationCard(event.card,undefined,event);
      live.textContent=`效果适用：${event.card?.name||event.card?.code}`;
    }
    else if(event.type==="chain_resolving") {
      chainResolve.play(event,state,timelineStart,sideFor);
      notifyPresentationCard(event.publicCard||event.card||chainMarkers.get(event.number)?.card,event.at,event);
      chainResolution={event,start:timelineStart+nativeChainPlaybackDuration(nativeChainResolveSpec(event,state)?.duration||0,playbackRate())};
    }
    else if(event.type==="chain_solved") removeChain(event.number,now);
    else if(event.type==="chain_end") {for(const number of chainMarkers.keys())removeChain(number);}
    else if(event.type==="chain_negated") {if(!event.repeated){sound('SE_EFFECT_INVALID',event);activateCard(event,now,true);}setChain({...event,negated:true},now);}
    else if(event.type==="set") {
      const spec=nativeSetSpec();sound('land-mt-set',event);
      if(presentationEnabled(state,"effect"))summonLandingEffect({...event,position:referencePosition(event.at)},spec,now);
    }
    else if(event.type==="targets") {
      const spec=nativeTargetSpec(event.targets?.length||0);
      for(const [index,at] of (event.targets||[]).entries())targetCues.push({at,eventId:event.id,index,start:now+index*spec.interval/playbackRate(),duration:spec.lifetime});
    }
    else if(event.type==="dice" || event.type==="coin") randomPresentation(event,now);
    else if(["damage","recover","cost","lp"].includes(event.type)) animateLifePoints(event,now);
    nextPresentationAt = timelineStart + event.duration/(playbackRate());
    return event;
  }
  function finishChainResolution(now) {
    if(!chainResolution||now<chainResolution.start)return;
    const {event,start}=chainResolution;chainResolution=null;
    setChain({...event,resolving:true},start);
    if(chainResolutionNegates(event)){sound('SE_EFFECT_INVALID',event);activateCard(event,start,true);}
  }
  function update(next, updateOptions = {}) {
    if (disposed || !next?.players || next.players.length < 2) return;
    annotationRevision++;
    // Keep receiving authoritative snapshots while the GPU is unavailable.
    // Hidden/expired animations must not be replayed when the context returns.
    if(contextLost)updateOptions={...updateOptions,seek:true};
    if(state?.id!==next.id || state?.prompt?.id!==next.prompt?.id || updateOptions.seek===true)selectableActionIds=null;
    // Replay seeks reset the public-event cursor and transient effects. The
    // next forward frame can then play its own events, including after rewind.
    let fresh = lastDuelId !== next.id || updateOptions.seek === true;
    if (fresh) {
      chainPresentationLinks.clear();for(const link of next.chains||[])chainPresentationLinks.set(link.number,{...link,controller:link.controller??link.at?.player});
      handPan = 0;
      handDrag = null;
      suppressHandClick = false;
      lastEvent = 0;
      lastDuelId = next.id;
      for (const record of cards.values()) removeCard(record);
      cards.clear();
      clearPresentation();
    }
    const authoritativeChanged=!fresh&&(state?.revision??null)!==(next.revision??null),
      renderChanged=state?.render_scale!==next.render_scale||state?.resolution!==next.resolution||state?.render_width!==next.render_width||state?.render_height!==next.render_height||state?.antialias!==next.antialias;
    if(fresh||renderChanged||(state?.revision??null)!==(next.revision??null)||(next.events||[]).some(event=>Number(event.id)>lastEvent))presentationNeedsRender=true;
    state = { ...next, presentation: next.presentation || options.presentation };
    if (next.scene_id && next.scene_id !== sceneId) setScene(next.scene_id);
    postprocessing.setMode(state.antialias ?? options.antialias);
    if(fresh)postprocessing.invalidate();
    if(fresh||next.animations_enabled===false)resetLifePoints(next);
    if(renderChanged)resize();
    const newEvents=(next.events||[]).filter(event=>Number(event.id)>lastEvent);
    if(!fresh&&!newEvents.some(event=>['damage','recover','cost','lp'].includes(event.type))&&!lifePointSequences.length&&!presentationQueue.some(event=>['damage','recover','cost','lp'].includes(event.type)))resetLifePoints(next);
    const openingDraw=fresh&&options.openingDraw===true&&!openingConsumed&&updateOptions.seek!==true&&Number(next.turn)===1&&newEvents.some(event=>event.type==='draw');
    if(fresh&&options.openingDraw===true)openingConsumed=true;
    const allMovements=nativeMovementEvents(newEvents,next,{handShuffles:true}),fixedHandPlayers=new Set();
    if(!fresh&&next.animations_enabled!==false)for(const event of newEvents) {
      if(event.type!=='shuffle_hand'||event.cards?.length!==event.count)continue;
      const player=Number(event.player),hand=[...cards.values()].filter(record=>record.zone==='hand'&&record.card.player===player);
      // MDPro3 refreshes the existing GameCard slots at 140ms. A complete,
      // stationary hand needs no travelling copies or material allocation.
      // DRAW/MOVE histories still own their separate intermediate models.
      if(hand.length!==event.count||next.players[player]?.zones?.hand?.length!==event.count||
        hand.some(record=>record.motion||record.shuffle&&!record.shuffle.inPlace||record.handShufflePending&&!record.handShufflePending.inPlace||record.presentationHidden||record.activation||record.confirmation)||
        [...retiringCards].some(record=>record.card.player===player&&record.zone==='hand')||
        newEvents.filter(value=>value.type==='shuffle_hand'&&Number(value.player)===player).length!==1||
        newEvents.some(value=>value.type==='confirm'&&value.cards?.some(entry=>Number(entry.at?.player)===player&&(Number(entry.at?.location)&0x7f)===2))||
        allMovements.some(value=>!value.shuffle_hand_step&&[value.from,value.to].some(ref=>Number(ref?.player)===player&&(Number(ref?.location)&0x7f)===2)))continue;
      fixedHandPlayers.add(player);
    }
    const movements=allMovements.filter(event=>!event.shuffle_hand_step||!fixedHandPlayers.has(Number(event.from.player)));
    const origins=new Map(Array.from(cards,([key,record])=>[key,{record,event:null}]));
    const sourceMoves=new Map();
    for(const group of movementGroups(movements)) {
      const swapOrigins=group[0].swap?group.map(event=>origins.get(zoneKey(event.from.player,event.from.location,event.from.sequence))?.record):null;
      if(swapOrigins)for(const event of group)if(!event.from_overlay)origins.delete(zoneKey(event.from.player,event.from.location,event.from.sequence));
      for(const [index,event] of group.entries()) {
      const fromKey=zoneKey(event.from.player,event.from.location,event.from.sequence);
      const toKey=zoneKey(event.to.player,event.to.location,event.to.sequence);
      const origin=event.from_overlay?null:swapOrigins?swapOrigins[index]:origins.get(fromKey)?.record;
      if(origin)sourceMoves.set(origin,{record:origin,event});
      if(!event.from_overlay&&!swapOrigins){origins.delete(fromKey);shiftListSlots(origins,event.from,-1,false);}
      if(!event.to_overlay){if(!swapOrigins)shiftListSlots(origins,event.to,1,true);origins.set(toKey,{record:origin||null,event});}
      }
    }
    reconcileHandOrigins(origins,next,{fixedPlayers:fixedHandPlayers});
    const movementPlans=(!fresh||openingDraw)&&next.animations_enabled!==false?movementBatches(movements,newEvents):[];
    // A post-search SHUFFLE_HAND can relocate the new card as well as the
    // old hand. Follow the reconciled instance, not the obsolete MOVE slot.
    for(const batch of movementPlans) {
      const last=batch.events.at(-1);
      const final=[...origins].find(([,entry])=>entry.event===last);
      if(final)batch.toKey=final[0];
    }
    const batchRecords=new Set(movementPlans.map(batch=>batch.origin).filter(Boolean)),
      batchTargets=new Set(movementPlans.map(batch=>batch.toKey)),movementEventTimes=new Map();
    const ownIndex = next.players.findIndex(
      (player) => player.id === options.playerId,
    );
    configureCamera();
    const detailed = integratedSceneEnabled();
    bindMaterialTexture(bgMaterial,detailed
      ? loadTexture(duelSceneBackgroundURL(sceneId))
      : null);
    bgMaterial.color.setHex(detailed ? 0xffffff : 0xcbd6dc);
    lightCourt.setActive(detailed && sceneId === 'light-court', {animations:state.animations_enabled !== false});
    refreshGroundVisibility();
    refreshCourtMarkings();
    const nextViewer =
      ownIndex >= 0
        ? ownIndex
        : Number(next.board?.viewer_side ?? next.viewer_side ?? 0);
    if (nextViewer !== viewer) {
      for (const record of cards.values()) removeCard(record);
      cards.clear();
      origins.clear();sourceMoves.clear();movementPlans.length=0;batchRecords.clear();batchTargets.clear();movementEventTimes.clear();fresh=true;
      viewer = nextViewer === 1 ? 1 : 0;
      handPan = 0;
      handDrag = null;
      clearPresentation();
      configureCamera();
    }
    const handSchedule=handMovementSchedule(newEvents,movements);
    if(!fresh)for(const [id,at] of handSchedule.following)movementEventTimes.set(id,at);
    const handLayoutStarts=new Map();
    for(const event of movements)for(const ref of [event.from,event.to])if(movementZone(ref)==='hand'&&!handLayoutStarts.has(ref.player))handLayoutStarts.set(ref.player,handSchedule.starts.get(Number(event.id))||presentationNow());
    if(handLayoutStarts.has(hovered?.card.player)&&hovered?.zone==='hand'){hovered=null;hoverTarget=null;}
    const shuffledPlayers=new Set(!fresh&&next.animations_enabled!==false?newEvents.filter(event=>event.type==='shuffle_hand').map(event=>Number(event.player)):[]);
    for(const record of cards.values())if(record.zone==='hand'&&shuffledPlayers.has(record.card.player)&&!record.handShufflePending&&!record.shuffle?.inPlace) {
      const count=newEvents.find(event=>event.type==='shuffle_hand'&&Number(event.player)===record.card.player)?.count||next.players[record.card.player]?.zones?.hand?.length||record.count,near=sideFor(record.card.player)===0,
        logicalX=cardPosition(sideFor(record.card.player),'hand',record.card.sequence,record.count)[0]+(near&&record.count>10?handPan:0),
        layoutX=cardPosition(sideFor(record.card.player),'hand',record.card.sequence,count)[0]+(near&&count>10?handPan:0),
        defaultDepth=Math.abs(logicalX)*(Math.abs(logicalX)*.0055+.08),
        // Appeal moves Pivot itself to local (0,2,-3). Shuffle first clears
        // only its Z, preserving Y until the 150ms hand-default phase. Read
        // the displayed depth so even a partly lifted card starts smoothly.
        pivotDepth=record.appealed?defaultDepth+record.group.position.clone().sub(record.target.position).dot(
          new THREE.Vector3(0,0,1).applyQuaternion(new THREE.Quaternion().setFromEuler(
            new THREE.Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')))):defaultDepth;
      record.handShufflePending={position:record.group.position.clone(),quaternion:record.group.quaternion.clone(),
        inPlace:fixedHandPlayers.has(record.card.player),
        faceDown:!Number(record.card.code),texture:record.material.map,
        pivotDepth,
        layoutLogicalDepth:Math.abs(layoutX)*(Math.abs(layoutX)*.0055+.08),
        layout:handLayoutStarts.has(record.card.player)?cardTarget(record.card,'hand',count):null,
        layoutStart:handLayoutStarts.get(record.card.player)||0};
    }
    originalAppearance.update(nativeDuelSceneAppearanceState(next,{enabled:detailed,sceneId}),{viewer,enabled:detailed,sceneId});
    refreshFixtureAppearance();
    const incoming = [];
    for (let player = 0; player < 2; player++) {
      const playerZones = next.players[player].zones || {};
      for (const zone of ["deck", "extra", "grave", "banished"])
        updatePile(player, zone, playerZones[zone] || []);
      for (const zone of ["hand", "monster", "spell"])
        for (const value of playerZones[zone] || [])
          incoming.push({
            card: { ...value, player },
            zone,
            count: (playerZones[zone] || []).length,
          });
    }
    const desired = new Map(
        incoming.map(({ card }) => [
          zoneKey(card.player, card.location, card.sequence),
          card,
        ]),
      ),
      removed = [];
    // Identify all changing slots before matching movements. Hand sequences shift
    // after a summon; doing this incrementally would incorrectly animate draws.
    for (const [key, record] of cards) {
      const nextCard = desired.get(key);
      const relocated=Array.from(origins.entries()).some(([toKey,value])=>value.record===record&&toKey!==key);
      if (
        !nextCard || relocated ||
        (record.card.code &&
          nextCard.code &&
          record.card.code !== nextCard.code&&!(record.zone==='hand'&&fixedHandPlayers.has(record.card.player)))
      ) {
        removed.push(record);
        cards.delete(key);
      }
    }
    for (const entry of incoming) {
      const { card, zone, count } = entry,
        key = zoneKey(card.player, card.location, card.sequence);
      let record = cards.get(key);
      if(record?.zone==='hand'&&handLayoutStarts.has(card.player))record.appealed=false;
      if (
        record &&
        record.card.code !== card.code &&
        record.card.code &&
        card.code&&!(zone==='hand'&&fixedHandPlayers.has(card.player))
      ) {
        removed.push(record);
        cards.delete(key);
        record = null;
      }
      if (!record) {
        const originEntry=origins.get(key),explicitOrigin=originEntry?.record,
          originCode=originEntry?.event?.card?.code??explicitOrigin?.card.code;
        const origin = explicitOrigin&&!explicitOrigin.reused&&(!card.code||!originCode||card.code===originCode)?explicitOrigin:removed.find(
          (item) =>
            !item.reused &&
            card.code &&
            item.card.code === card.code &&
            item.card.player === card.player &&
            !Array.from(origins.entries()).some(([reserved,value])=>value.record===item&&reserved!==key),
        );
        if (origin) {
          origin.reused = true;
          record = origin;
        } else record = createCard(card, zone, count);
        const previous = record.group.position.clone();
        const previousZone=record.zone,previousCard=record.card,previousCount=record.count;
        record.card = card;
        record.zone = zone;
        record.count = count;
        record.target = cardTarget(card, zone, count);
        cards.set(key, record);
        if(batchRecords.has(record)||batchTargets.has(key)||record.presentationHidden)record.motion=null;
        else if (origin) {
          const event=origins.get(key)?.event;
          const fromZone=Object.keys(FIELD_LOCATIONS).find(name=>FIELD_LOCATIONS[name]===event?.from.location)||previousZone;
          const spec=nativeSummonSpec(fromZone,zone,card,event)||nativeMoveSpec(fromZone,zone,sideFor(card.player),event?.token_move?'token_'+event.token_move:'move');
          if(event&&nativeMovementSkip(event)){record.motion=null;record.group.position.copy(record.target.position);record.group.quaternion.copy(record.target.quaternion);}
          else if(!event&&fromZone==='hand'&&zone==='hand')moveCard(record,previous,.1,0,Math.max(0,(handLayoutStarts.get(card.player)||0)-presentationNow()));
          else moveCard(record, previous, spec.duration/1000, spec.height, 0, spec.appeal,spec.summon?{...spec,fromZone,fromPlayer:event?.from.player??card.player}:null);
          if(event)attachHandDeparture(record,previousCard,fromZone,previousCount,card,zone,count);
          if(record.motion&&event){record.motion.event=event;record.motion.start=Math.max(record.motion.start,handSchedule.starts.get(Number(event.id))||0);attachPileMotion(record,handSchedule.timelines.get(Number(event.id))||nativeMovementTimelineSpec(fromZone,zone,spec,event),movementCard(event,event.from,card),fromZone,event.fromCount||1,card,zone,count);}
        }
        else if (!fresh&&zone!=="hand") {
          const event=origins.get(key)?.event;
          const fromZone=Object.keys(FIELD_LOCATIONS).find(name=>FIELD_LOCATIONS[name]===event?.from.location)||"hand";
          const spec=nativeSummonSpec(fromZone,zone,card,event)||nativeMoveSpec(fromZone,zone,sideFor(card.player),event?.token_move?'token_'+event.token_move:'move');
          if(event&&nativeMovementSkip(event)){record.motion=null;record.group.position.copy(record.target.position);record.group.quaternion.copy(record.target.quaternion);}
          else moveCard(record,event?.token_move==='in'?record.target.position.clone():world(cardPosition(sideFor(event?.from.player??card.player),fromZone,event?.from.sequence||0,1)),spec.duration/1000,spec.height,0,spec.appeal,spec.summon?{...spec,fromZone,fromPlayer:event?.from.player??card.player}:null);
          if(record.motion&&event){record.motion.event=event;record.motion.start=Math.max(record.motion.start,handSchedule.starts.get(Number(event.id))||0);attachPileMotion(record,handSchedule.timelines.get(Number(event.id))||nativeMovementTimelineSpec(fromZone,zone,spec,event),movementCard(event,event.from,card),fromZone,event.fromCount||1,card,zone,count);}
        }
      } else {
        const old = record.target.position;
        record.card = card;
        record.zone = zone;
        record.count = count;
        record.target = cardTarget(card, zone, count);
        const positionEvent=newEvents.find(event=>event.type==="position"&&zoneKey(event.at.player,event.at.location,event.at.sequence)===key);
        if(record.presentationHidden||batchRecords.has(record)||batchTargets.has(key))record.motion=null;
        else if(positionEvent)moveCard(record,record.group.position.clone(),.2,10);
        else if (old.distanceTo(record.target.position) > 0.02)
          moveCard(record,record.group.position,zone==='hand'?.1:.25,0,zone==='hand'?Math.max(0,(handLayoutStarts.get(card.player)||0)-presentationNow()):0);
      }
      if (zone !== "hand") record.appealed = false;
      if(zone==='hand'&&record.handShufflePending&&!record.motion?.movementStep)record.motion=null;
      record.selected = false;
      if(zone==='hand'&&handLayoutStarts.has(card.player))record.appealed=false;
      bindMaterialTexture(record.material,record.activation?.texture||
        (zone==='hand'&&record.handShufflePending?record.handShufflePending.texture:
          record.shuffle?record.shuffle.identityRefreshed?record.shuffle.texture:record.material.map:cardDisplayTexture(card, zone)));
      bindMaterialTexture(record.backMaterial,loadTexture(nativeCardBackImage(next.players[card.player]?.appearance,DEFAULT_BACK),"/card-back.svg",placeholder));
    }
    for (const record of removed)
      if (!record.reused) {
        if(batchRecords.has(record)||record.presentationHidden){removeCard(record);continue;}
        const entry=Array.from(origins.values()).find(value=>value.record===record)||sourceMoves.get(record);
        if(entry?.event?.token_move==='out'&&!fresh&&next.animations_enabled!==false) {
          // Native Token Out holds its own field model for200ms; there is
          // no destination pile and no hand/grave travel to manufacture.
          const event=entry.event,spec=nativeMoveSpec(record.zone,null,sideFor(record.card.player),'token_out');
          record.actions=[];record.active=false;record.face.userData.kind='presentation-card';
          record.target={...record.target,position:record.group.position.clone(),quaternion:record.group.quaternion.clone()};
          moveCard(record,record.group.position.clone(),spec.duration/1000,0);
          record.motion.event=event;record.motion.start=Math.max(record.motion.start,handSchedule.starts.get(Number(event.id))||0);
          retiringCards.add(record);
        } else if(nativeXyzMaterialSpec(entry?.event)&&!fresh&&next.animations_enabled!==false) {
          const event=entry.event,spec=nativeXyzMaterialSpec(event);
          record.card=movementCard(event,event.from,record.card);record.zone='monster';
          record.actions=[];record.active=false;record.face.userData.kind='presentation-card';
          record.target={...record.target,position:record.group.position.clone(),quaternion:record.group.quaternion.clone()};
          moveCard(record,record.group.position.clone(),spec.duration/1000,0);
          record.motion.event=event;record.motion.start=Math.max(record.motion.start,handSchedule.starts.get(Number(event.id))||0);
          attachXyzMaterialMotion(record,event);retiringCards.add(record);
        } else if(entry?.event?.to?.location&&!nativeMovementSkip(entry.event)&&!fresh&&next.animations_enabled!==false) {
          const event=entry.event;
          const zone=Object.keys(FIELD_LOCATIONS).find(name=>FIELD_LOCATIONS[name]===event.to.location);
          const spec=nativeMoveSpec(record.zone,zone,sideFor(event.to.player));
          record.card=movementCard(event,event.to,record.card);record.zone=zone;
          record.target=cardTarget(record.card,zone,1);record.actions=[];record.active=false;
          record.face.userData.kind="presentation-card";
          moveCard(record,record.group.position.clone(),spec.duration/1000,spec.height);
          if(record.motion){record.motion.event=event;record.motion.start=Math.max(record.motion.start,handSchedule.starts.get(Number(event.id))||0);attachPileMotion(record,handSchedule.timelines.get(Number(event.id))||nativeMovementTimelineSpec(movementZone(event.from),zone,spec,event),movementCard(event,event.from,record.card),movementZone(event.from),event.fromCount||1,record.card,zone,1);}
          retiringCards.add(record);
        } else removeCard(record);
      }
      else delete record.reused;
    for(const batch of movementPlans)appendMovementBatch(batch,next,handSchedule.starts,handSchedule.timelines);
    // A language or card-style update may be the only snapshot that changes
    // this face. Refresh its queued binding without bypassing the 140ms gate.
    for(const record of [...cards.values(),...retiringCards])if(record.shuffle) {
      record.shuffle.texture=cardDisplayTexture(record.shuffle.textureCard,'hand');
      bindMaterialTexture(record.backMaterial,loadTexture(nativeCardBackImage(next.players[record.shuffle.textureCard.player]?.appearance,DEFAULT_BACK),'/card-back.svg',placeholder));
      if(record.shuffle.identityRefreshed)bindMaterialTexture(record.material,record.shuffle.texture);
    }
    for (const side of [0, 1])
      for (const zone of ["spell", "monster"])
        for (const [key, hit] of zones) {
          if (hit.userData.side !== side || hit.userData.zone !== zone)
            continue;
          hit.userData.player = playerFor(side);
          hit.userData.location = FIELD_LOCATIONS[zone];
          if (zone === "spell" && hit.userData.sequence >= 6) {
            const position = cardPosition(
              side,
              zone,
              hit.userData.sequence,
              1,
              true,
              Number(next.settings?.master_rule) || 5,
            );
            hit.parent.position.copy(world(position));
            hit.parent.position.y =
              (Number(next.settings?.master_rule) <= 3 ? position[1] : 0) +
              0.039;
          }
        }
    setLabel(
      fixtures.get("phase").inscription,
      {
        抽卡阶段: "DRAW",
        准备阶段: "STANDBY",
        主要阶段1: "MAIN 1",
        主要阶段2: "MAIN 2",
        战斗阶段: "BATTLE",
        结束阶段: "END",
      }[String(next.phase||"").replace(/\s+/g,"")] || next.phase,
    );
    applyHighlights();
    if (next.animations_enabled === false) {
      settlePresentation();
    }
    const events = (next.events || [])
      .filter((event) => Number.isFinite(Number(event.id)))
      .slice()
      .sort((a, b) => Number(a.id) - Number(b.id));
    // A reconnect should show the current field, rather than replay old attacks.
    if (fresh) {
      lastEvent = events.at(-1)?.id || 0;
      summonContext={turn:Number(next.turn)||0,phase:Number(next.phase_code)||({'主要阶段1':4,'主要阶段2':256}[next.phase]),chains:(next.chains||[]).length,materialCount:0,pendulum:false,cards:new Map()};
      for(const [player,data] of next.players.entries())for(const cards of Object.values(data.zones||{}))for(const card of cards)if(card.code)summonContext.cards.set(`${player}:${Number(card.location)&0x7f}:${card.sequence}`,{...card,player});
    }
    else {
      // Native UpdateData clears inPendulumSummon before the next engine
      // package. The web exposes its authoritative revision boundary rather
      // than that raw query packet; retain one flag only within this batch.
      if(authoritativeChanged)summonContext.pendulum=false;
      for (const event of events)
        if (Number(event.id) > lastEvent) {
          const landingContext=nativeSummonEventContext(summonContext,event,next);
          queuePresentation(event,movementEventTimes.get(Number(event.id))||0,landingContext);
          lastEvent = Math.max(lastEvent, Number(event.id) || 0);
        }
    }
    if(fresh) for(const entry of next.chains||[])if(entry.chained!==false)setChain(entry);
    if(state?.animations_enabled===false)for(const number of chainMarkers.keys())removeChain(number);
    canvas.setAttribute(
      "aria-label",
      `三维决斗场地，第${next.turn || 1}回合，${next.phase || ""}。方向键切换卡片，回车查看或选择。`,
    );
  }
  function hitAt(event) {
    const rect = canvas.getBoundingClientRect();
    if (
      !rect.width ||
      !rect.height ||
      !Number.isFinite(event.clientX) ||
      !Number.isFinite(event.clientY)
    )
      return null;
    if (
      event.clientX < rect.left ||
      event.clientY < rect.top ||
      event.clientX > rect.left + rect.width ||
      event.clientY > rect.top + rect.height
    )
      return null;
    pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      (-(event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    scene.updateMatrixWorld(true);
    raycaster.setFromCamera(pointer, camera);
    const targets = [...cards.values()]
      .flatMap((r) => [r.face,r.reverse])
      .concat(
        [...zones.values()].filter((hit) => hit.userData.selectable),
        [...piles.values()].map((p) => p.hit),
        [...fixtures.values()].map((f) => f.hit),
      );
    return resolveSceneHit(raycaster.intersectObjects(targets, false));
  }
  function referenceOf(object) {
    const data = object?.userData;
    if (!data) return null;
    if (data.kind === "card") {
      const record = data.record;
      return {
        player: record.card.player,
        zone: record.zone,
        location: record.card.location,
        sequence: record.card.sequence,
        actions: record.actions.slice(),
      };
    }
    if (data.zone)
      return {
        player: data.player ?? playerFor(data.side),
        zone: data.zone,
        location: data.location || FIELD_LOCATIONS[data.zone],
        sequence: data.sequence ?? 0,
        actions: (data.actions || []).slice(),
      };
    return null;
  }
  function interactionUI(object, event = {}, source = "pointer") {
    const viewport = measureDuelViewport(host),
      rect = {
        left: viewport.left,
        top: viewport.top,
        width: viewport.cssWidth,
        height: viewport.cssHeight,
      },
      width = viewport.width,
      height = viewport.height;
    let anchorX = width * 0.5,
      anchorY = height * 0.5;
    if (object) {
      const record = object.userData.kind === "card" ? object.userData.record : null,
        appealedPose = record?.zone === "hand" && record.appealed ? interactionHandPose(record) : null;
      const target =
        object.userData.kind === "card" ? object.userData.record.group : object;
      // Context commands are laid out once on click. Their centre and bounds
      // must use the final hand pose while the visible card is still lifting.
      const point = (appealedPose ? new THREE.Vector3(...appealedPose.position)
        : target.getWorldPosition(new THREE.Vector3())).project(camera);
      anchorX = (point.x + 1) * width * 0.5;
      anchorY = (1 - point.y) * height * 0.5;
    }
    const clientX = Number.isFinite(event.clientX)
        ? event.clientX
        : rect.left + (anchorX / width) * rect.width,
      clientY = Number.isFinite(event.clientY)
        ? event.clientY
        : rect.top + (anchorY / height) * rect.height;
    return {
      clientX,
      clientY,
      x: ((clientX - rect.left) / rect.width) * width,
      y: ((clientY - rect.top) / rect.height) * height,
      anchorX,
      anchorY,
      width,
      height,
      source,
      button: Number(event.button) || 0,
      clickCount: Number(event.detail)||1,
      key: event.key || null,
      bounds:
        object?.userData.kind === "card"
          ? projectedCardBounds(object.userData.record, viewport)
          : null,
      scaleX: viewport.scaleX,
      scaleY: viewport.scaleY,
    };
  }
  function interactionHandPose(record) {
    return cardPose(sideFor(record.card.player), "hand", record.card.sequence, record.count, {
      city: sceneCameraSettings(sceneId, camera.aspect, state?.scene_enabled !== false).city,
      fov: camera.userData.authoredFov,
      appealed: record.appealed,
      hovered: record === hovered,
      masterRule: Number(state?.settings?.master_rule) || 5,
      handLayout,
      handOffset: record.count > 10 ? handPan : 0,
      faceDown: !Number(record.card.code),
    });
  }
  function projectedCardBounds(record, viewport) {
    record.face.updateWorldMatrix(true, false);
    const vertices = record.face.geometry.attributes.position,
      points = [];
    for (let i = 0; i < vertices.count; i++)
      points.push(
        new THREE.Vector3()
          .fromBufferAttribute(vertices, i)
          .applyMatrix4(record.face.matrixWorld),
      );
    if (record.zone === "hand") {
      points.push(...poseCorners(interactionHandPose(record)));
    }
    const pixels = points.map((point) => {
      point.project(camera);
      return {
        x: (point.x + 1) * viewport.width * 0.5,
        y: (1 - point.y) * viewport.height * 0.5,
      };
    });
    const left = Math.min(...pixels.map((p) => p.x)),
      right = Math.max(...pixels.map((p) => p.x)),
      top = Math.min(...pixels.map((p) => p.y)),
      bottom = Math.max(...pixels.map((p) => p.y));
    return {
      left,
      right,
      top,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  }
  function clearAppeal() {
    for (const record of cards.values()) {
      record.appealed = false;
      record.active = false;
    }
  }
  function setHover(object, event = {}, source = "pointer") {
    hovered = object?.userData.kind === "card" ? object.userData.record : null;
    if (hoverTarget === object) return;
    hoverTarget = object;
    options.onHover?.(
      hovered ? { ...hovered.card } : null,
      referenceOf(object),
      interactionUI(object, event, source),
    );
  }
  function activate(object, event = {}, source = "pointer") {
    const data = object?.userData;
    clearAppeal();
    if (data?.kind === "card") {
      data.record.active = true;
      data.record.appealed = data.record.zone === "hand" && !placeSelectionMode;
    }
    const ui = interactionUI(object, event, source);
    if (!data) {
      options.onBackground?.(ui);
      return;
    }
    if (data.kind === "card") {
      const record = data.record;
      options.onCard?.({ ...record.card }, referenceOf(object), ui);
      live.textContent = record.card.code
        ? record.card.name || "卡片"
        : "背面卡片";
    } else if (data.zone) {
      options.onZone?.(referenceOf(object), ui);
      live.textContent = data.selectable ? "已选择放置区域" : "查看场地区域";
    } else if (data.id === "phase" && options.onPhase) options.onPhase(ui);
    else options.onBackground?.(ui);
  }
  const onPointerMove = (event) => {
    if (
      handDrag &&
      (!Number.isFinite(event.pointerId) ||
        event.pointerId === handDrag.pointerId)
    ) {
      const delta = event.clientX - handDrag.clientX;
      if (handDrag.dragging || Math.abs(delta) >= 8) {
        if (!handDrag.dragging) {
          handDrag.dragging = true;
          suppressHandClick = true;
          canvas.setPointerCapture?.(handDrag.pointerId);
          options.onBackground?.(interactionUI(null, event));
        }
        panHand(handDrag.offset + delta / handPixelsPerWorld(), event, true);
        pressedTarget = null;
        event.preventDefault();
        return;
      }
    }
    const hit = hitAt(event);
    setHover(hit, event);
    canvas.style.cursor = hit ? "pointer" : "default";
  };
  const onPointerLeave = (event) => {
    if (handDrag?.dragging) return;
    handDrag = null;
    setHover(null, event);
    pressedTarget = null;
    canvas.style.cursor = "default";
  };
  const onPointerDown = (event) => {
    if (event.button === 0) {
      suppressHandClick = false;
      pressedTarget = hitAt(event);
      const record =
        pressedTarget?.userData.kind === "card"
          ? pressedTarget.userData.record
          : null;
      handDrag =
        record?.zone === "hand" &&
        record.card.player === viewer &&
        record.count > 10
          ? {
              clientX: event.clientX,
              pointerId: event.pointerId,
              offset: handPan,
              dragging: false,
            }
          : null;
      canvas.focus();
    }
  };
  const onPointerUp = () => {
    if (handDrag?.dragging && canvas.hasPointerCapture?.(handDrag.pointerId))
      canvas.releasePointerCapture?.(handDrag.pointerId);
    handDrag = null;
    pressedTarget = null;
  };
  const onClick = (event) => {
    if (suppressHandClick) {
      suppressHandClick = false;
      return;
    }
    if (event.detail > 1 && !nativeCardSelectionPrompt(state?.prompt)) return;
    activate(hitAt(event), event);
  };
  const onContextMenu = (event) => {
    event.preventDefault();
    const hit = hitAt(event),
      data = hit?.userData,
      ui = interactionUI(hit, event);
    clearAppeal();
    options.onContextMenu?.(
      data?.kind === "card" ? { ...data.record.card } : null,
      referenceOf(hit),
      ui,
    );
    options.onCancel?.(ui);
  };
  function panHand(offset, event, immediate = false) {
    const count = state?.players?.[viewer]?.zones?.hand?.length || 0;
    if (count <= 10) return false;
    const next = THREE.MathUtils.clamp(
      offset,
      -(count - 1) * 2,
      (count - 1) * 2,
    );
    if (Math.abs(next - handPan) < 0.001 && !immediate) return false;
    handPan = next;
    clearAppeal();
    setHover(null, event);
    for (const record of cards.values()) {
      if (record.zone !== "hand" || record.card.player !== viewer) continue;
      record.target = cardTarget(record.card, record.zone, record.count);
      if (immediate) {
        record.motion = null;
        record.group.position.copy(record.target.position);
        record.group.quaternion.copy(record.target.quaternion);
      }
    }
    scene.updateMatrixWorld(true);
    return true;
  }
  function revealHand(object, event) {
    const record =
      object?.userData.kind === "card" ? object.userData.record : null;
    if (
      !record ||
      record.zone !== "hand" ||
      record.card.player !== viewer ||
      record.count <= 10
    )
      return;
    // Native handOffset contributes to both the anchor and fan pivot. Center
    // the focused card so keyboard selection never points off the viewport.
    onPointerUp();
    panHand(
      -cardPosition(0, "hand", record.card.sequence, record.count)[0],
      event,
      true,
    );
  }
  function overScrollableHand(event) {
    if ((state?.players?.[viewer]?.zones?.hand?.length || 0) <= 10)
      return false;
    const viewport = measureDuelViewport(host);
    const point = duelClientPoint(viewport, event.clientX, event.clientY);
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x < 0 ||
      point.x > viewport.width
    )
      return false;
    let top = Infinity,
      bottom = -Infinity;
    for (const record of cards.values()) {
      if (
        record.zone !== "hand" ||
        record.card.player !== viewer ||
        Math.abs(record.target.position.x) > 22
      )
        continue;
      const bounds = projectedCardBounds(record, viewport);
      top = Math.min(top, bounds.top);
      bottom = Math.max(bottom, bounds.bottom);
    }
    return (
      point.y >= top - 12 && point.y <= Math.min(viewport.height, bottom + 12)
    );
  }
  function handPixelsPerWorld() {
    const viewport = measureDuelViewport(host),
      city = sceneCameraSettings(
        sceneId,
        camera.aspect,
        state?.scene_enabled !== false,
      ).city;
    const center = new THREE.Vector3(
      ...cardPose(0, "hand", 0, 1, { city, fov: camera.userData.authoredFov })
        .position,
    ).applyMatrix4(camera.matrixWorldInverse);
    return (
      (viewport.cssWidth * 0.5 * camera.projectionMatrix.elements[0]) /
      -center.z
    );
  }
  const onWheel = (event) => {
    if (
      handDrag ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (event.target && event.target !== canvas) ||
      !overScrollableHand(event)
    )
      return;
    const delta =
      Math.abs(Number(event.deltaX) || 0) > Math.abs(Number(event.deltaY) || 0)
        ? Number(event.deltaX)
        : Number(event.deltaY) || 0;
    if (!delta) return;
    const viewport = measureDuelViewport(host),
      pixelsPerWorld = handPixelsPerWorld();
    const pixels =
      delta *
      (event.deltaMode === 1
        ? 18
        : event.deltaMode === 2
          ? viewport.cssWidth
          : 1);
    if (panHand(handPan - pixels / pixelsPerWorld, event)) {
      event.preventDefault();
      options.onBackground?.(interactionUI(null, event));
      live.textContent = "已平移手牌，方向键可逐张选择";
    }
  };
  const onKeyDown = (event) => {
    if (event.target && event.target !== canvas) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      clearAppeal();
      const ui = interactionUI(null, event, "keyboard");
      if (options.onCancel) options.onCancel(ui);
      else options.onBackground?.(ui);
      return;
    }
    const targets = [...cards.values()]
      .map((record) => record.face)
      .concat(
        [...zones.values()].filter((hit) => hit.userData.selectable),
        [...piles.values()]
          .filter((pile) => pile.group.visible)
          .map((pile) => pile.hit),
        [...fixtures.values()]
          .filter(
            (fixture) =>
              fixture.zone ||
              (fixture.hit.userData.id === "phase" && options.onPhase),
          )
          .map((fixture) => fixture.hit),
      );
    if (!targets.length) return;
    if (
      ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(event.key)
    ) {
      event.preventDefault();
      const backwards = ["ArrowLeft", "ArrowUp"].includes(event.key);
      focusIndex =
        focusIndex < 0
          ? backwards
            ? targets.length - 1
            : 0
          : (focusIndex + (backwards ? -1 : 1) + targets.length) %
            targets.length;
      const current = targets[focusIndex];
      revealHand(current, event);
      setHover(current, event, "keyboard");
      live.textContent = hovered
        ? hovered.card.code
          ? hovered.card.name || "卡片"
          : "背面卡片"
        : "场地区域";
    } else if (
      (event.key === "Enter" || event.key === " ") &&
      focusIndex >= 0
    ) {
      event.preventDefault();
      activate(targets[focusIndex % targets.length], event, "keyboard");
    }
  };
  const inputHandlers = Object.fromEntries(Object.entries({
    pointermove: onPointerMove,
    pointerleave: onPointerLeave,
    pointerdown: onPointerDown,
    pointerup: onPointerUp,
    pointercancel: onPointerUp,
    click: onClick,
    contextmenu: onContextMenu,
    wheel: onWheel,
    keydown: onKeyDown,
  }).map(([type,handler])=>[type,event=>{if(!disposed&&!contextLost)return handler(event);}]));
  for (const [type, handler] of Object.entries(inputHandlers))
    canvas.addEventListener(
      type,
      handler,
      type === "wheel" ? { passive: false } : undefined,
    );
  function notifyContextChange() {
    try {options.onContextChange?.({lost:contextLost})?.catch?.(()=>{});}
    catch(error){reportSceneError(error,{phase:'context-notification',recoverable:true});}
  }
  function onContextLost(event) {
    event?.preventDefault?.();
    if(disposed||contextLost&&!contextRestoring)return;
    contextLost=true;contextRestoring=false;
    releaseSummonCutin(true);
    hovered=hoverTarget=pressedTarget=null;
    handDrag=null;focusIndex=-1;
    // Three's render() silently returns while its context is lost. Do not
    // acknowledge a canvas that never displayed this authoritative revision.
    presentationNeedsRender=true;
    notifyContextChange();
    reportSceneError(new Error('场地图形上下文暂时不可用'),{phase:'context-lost',recoverable:true});
  }
  function onContextRestored() {
    if(disposed||!contextLost)return;
    contextRestoring=true;
    try {
      // TAA history and compositor targets belong to the old GPU context.
      // Rebuild them and display the newest state, without catch-up effects.
      postprocessing.setMode(0);
      postprocessing.setMode(state?.antialias??options.antialias);
      if(state)update(state,{seek:true});
      resize();postprocessing.invalidate();
      lastTime=presentationNow();lastRenderTime=-Infinity;renderCadenceTime=renderCadenceLimit=null;
      frameErrorReported=false;presentationNeedsRender=true;
    } catch(error) {
      contextLost=true;contextRestoring=false;
      notifyContextChange();
      reportSceneError(error,{phase:'context-restore',recoverable:false});
    }
  }
  canvas.addEventListener('webglcontextlost',onContextLost);
  canvas.addEventListener('webglcontextrestored',onContextRestored);
  mountCleanup.push(()=>{
    for(const [type,handler] of Object.entries(inputHandlers))canvas.removeEventListener(type,handler);
    canvas.removeEventListener('webglcontextlost',onContextLost);
    canvas.removeEventListener('webglcontextrestored',onContextRestored);
  });
  function tickFrame(frameNow) {
    if (disposed||contextLost&&!contextRestoring) return;
    if(activeConfirmList&&!options.isConfirmCardsBusy?.(activeConfirmList))releaseConfirmList();
    if(!options.presentationClock?.paused)startSummonCutin(presentationNow());
    const now = presentationNow();
    for(const entry of pileTimelineEffects) {
      const elapsed=(now-entry.motion.start)*playbackRate()-entry.offset;
      if(elapsed>=entry.cue.duration){entry.cue.dispose();pileTimelineEffects.delete(entry);}
      else entry.cue.update(elapsed,camera);
    }
    chainResolve.update(now,playbackRate(),camera.aspect);
    effectApplied.update(now,playbackRate(),camera.aspect);
    finishChainResolution(now);
    while(!activeSummonCutin&&!options.presentationClock?.paused && deferredEffects.length&&effects.length<64) {
      const effect=deferredEffects.shift();effect.play(now);
      nextPresentationAt=Math.max(nextPresentationAt,now+effect.duration/(playbackRate()));
    }
    if(!activeSummonCutin&&!options.presentationClock?.paused) {
      // Native Battle's hit callback (including sound/ShakeCamera) runs
      // before NoMoreWait releases a following Damage message.
      for(const effect of [...effects])if(effect.kind==='attack'&&!effect.impact&&
        (now-effect.start)*playbackRate()>=effect.impactSpec.impactAt)playAttackImpact(effect,now);
      // Zero-wait messages are bookkeeping, not a frame-sized animation.
      // Drain a bounded batch, but let every positive-wait animation have its
      // own frame even when a delayed callback has crossed its deadline.
      for(let budget=64;budget>0&&!disposed&&!activeSummonCutin&&!options.presentationClock?.paused;budget--) {
        finishChainResolution(now);
        const event=playNextPresentation(now);
        if(!event||event.duration>0)break;
      }
      // A single-link resolve has no director wait. Finish it before a later
      // CHAIN_SOLVED/CHAIN_END, including at the batch budget boundary.
      finishChainResolution(now);
    }
    if(!presentationQueue.length&&now>=nextPresentationAt&&state?.status&&state.status!=='playing')clearAttackLine();
    updateLifePointPopups(now);
    presentedLifePoints(now,true);
    const delta = Math.max(0,Math.min(0.05, (now - lastTime) / 1000));
    lastTime = now;
    originalAppearance.tick(delta);
    lightCourt.tick(now / 1000);
    const frameCameraSettings=sceneCameraSettings(sceneId,camera.aspect,state?.scene_enabled!==false);
    let backdropOpacity=0,animatedCards=false;
    cardLoop: for (const record of [...cards.values(), ...retiringCards]) {
      if(record.motion||record.shuffle||record.attack||record.activation||record.confirmation||record.landingBounce)animatedCards=true;
      record.group.visible=!record.presentationHidden;
      // A late frame can cross both shuffle completion and the next MOVE's
      // start. Release the completed shuffle before sampling that next step.
      if(record.shuffle&&(now-record.shuffle.start)*playbackRate()>=record.shuffle.duration)
        presentationNeedsRender=updateHandShuffle(record,now)||presentationNeedsRender;
      while(record.motion?.movementStep) {
        const motion=record.motion,rate=playbackRate(),
          end=motion.start+motionDuration(motion)/rate;
        if(motion.summon&&!motion.cutinChecked&&options.playCutin&&presentationEnabled(state,'cutin')&&presentationEnabled(state,'summon'))break;
        if(now<end)break;
        record.group.position.copy(motion.target.position);record.group.quaternion.copy(motion.target.quaternion);
        record.card=motion.movementStep.toCard;record.zone=motion.movementStep.toZone;record.count=motion.movementStep.toCount;record.motion=null;
        presentationNeedsRender=true;
        if(!nextMovementStep(record,end)){releaseMovementGhost(record);continue cardLoop;}
      }
      if (record.motion&&!(record.shuffle?.inPlace&&record.motion.start>=record.shuffle.start+record.shuffle.duration/playbackRate()-1e-6)) {
        if(record.motion.movementStep?.event.shuffle_hand_step) {
          const motion=record.motion,step=motion.movementStep,elapsed=(now-motion.start)*playbackRate();
          record.group.position.copy(motion.from);record.group.quaternion.copy(motion.rotation);
          const pending=record.handShufflePending;
          if(elapsed<0&&pending?.layout&&now>=pending.layoutStart) {
            const progress=1-(1-THREE.MathUtils.clamp((now-pending.layoutStart)*playbackRate()/100,0,1))**2;
            record.group.position.copy(pending.position).lerp(pending.layout.position,progress);
            record.group.quaternion.copy(pending.quaternion).slerp(pending.layout.quaternion,progress);
          }
          record.card=elapsed>=140?step.toCard:step.fromCard;record.zone='hand';
        } else {
        const motion = record.motion,
          elapsed=(now-motion.start)*(playbackRate())-(motion.nativeTimeline?.prelude||0),
          t = THREE.MathUtils.clamp(
            motion.duration?elapsed / motion.duration:elapsed>=0?1:0,
            0,
            1,
          ),
          progress = 1-(1-t)**2;
        if(motion.summon&&motion.movementStep&&!motion.cutinChecked&&options.playCutin&&presentationEnabled(state,'cutin')&&presentationEnabled(state,'summon')&&elapsed>=0)continue;
        const destination=motion.target||record.target;
        if(motion.nativeTimeline?.prelude&&elapsed<0||motion.nativeTimeline?.tail&&elapsed>=motion.duration)record.group.visible=false;
        if(motion.xyzMaterialCue&&elapsed>=0)record.group.visible=false;
        if(motion.movementStep&&elapsed>=0&&!motion.presentationStarted) {
          motion.presentationStarted=true;
          const step=motion.movementStep;
          notifyPresentationCard(step.toCard,step.toCard,step.event);
          if(step.event.type==='move'&&!motion.handArrival&&!movementSounds.has(step.event.id)) {
            movementSounds.add(step.event.id);sound(motion.xyzMaterial?.sound||'move',step.event);
          }
        }
        else if(motion.event&&elapsed>=0&&!motion.presentationStarted) {
          motion.presentationStarted=true;notifyPresentationCard(record.card,motion.event.to,motion.event);
          // The Web asset manifest has no original Token sound/prefab yet.
          // Preserve its placement/wait without substituting a card-move SE.
          if(motion.event.type==='move'&&!motion.event.token_move&&!movementSounds.has(motion.event.id)) {
            movementSounds.add(motion.event.id);sound(motion.xyzMaterial?.sound||'move',motion.event);
          }
        }
        if(motion.handArrival&&elapsed>=0&&!movementSounds.has(motion.movementStep.event.id)) {
          movementSounds.add(motion.movementStep.event.id);sound(motion.movementStep.event.type,motion.movementStep.event);
        }
        if(motion.movementStep) {
          const step=motion.movementStep,revealed=t>=.5;
          record.card=revealed?step.toCard:step.fromCard;record.zone=revealed?step.toZone:step.fromZone;
          // Hand arrivals turn actual two-sided geometry. Their face is the
          // owner's known card throughout, rather than a midflight texture swap.
          // MoveAsync rotates one two-sided card. Its known face stays bound
          // throughout the DRAW; refreshing the same material every frame
          // needlessly invalidates GPU state and temporal antialias history.
          if(!record.shuffle) {
            const texture=motion.handDeparture?.faceTexture||
              (motion.handArrival?cardDisplayTexture(step.toCard,step.toZone):cardDisplayTexture(record.card,record.zone));
            bindMaterialTexture(record.material,texture);
          }
        }
        else if(motion.handDeparture&&!record.shuffle)bindMaterialTexture(record.material,motion.handDeparture.faceTexture);
        if(motion.summon) {
          const summon=nativeSummonPose(motion.from.toArray(),destination.position.toArray(),elapsed,motion.summon.high);
          record.group.position.fromArray(summon.position);
        }
        else if(motion.arc===0)record.group.position.copy(motion.from).lerp(destination.position,progress);
        else sampleMovementPath(motion.path,progress,record.group.position);
        record.group.quaternion
          .copy(motion.rotation)
          .slerp(destination.quaternion, Math.min(1,t/.6));
        if(motion.summon) {
          const pose=nativeSummonPose(motion.from.toArray(),destination.position.toArray(),elapsed,motion.summon.high),
            plane=new THREE.Quaternion().setFromEuler(new THREE.Euler(0,sideFor(record.card.player)===0?0:Math.PI,0)),
            turn=plane.clone().invert().multiply(destination.quaternion),
            tilt=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-pose.tilt*DEG),
            departure=motion.handDeparture,fromNear=sideFor(motion.summon.fromPlayer)===0,
            fromPlane=departure?.fromPlane||(motion.summon.fromZone==='hand'?new THREE.Quaternion().setFromEuler(new THREE.Euler((fromNear?20:-20)*DEG,fromNear?0:Math.PI,0,'YXZ')):motion.rotation.clone());
          let fan,turnRotation;
          if(departure) {
            const startTurn=departure.fromFaceDown?Math.PI:0,endTurn=departure.toFaceDown?Math.PI:0;
            departure.fanEuler.set(departure.fromFan.x*(1-pose.rotationProgress),departure.fromFan.y*(1-pose.rotationProgress),departure.fromFan.z*(1-pose.rotationProgress),'XYZ');
            fan=departure.fanRotation.setFromEuler(departure.fanEuler);
            departure.turnEuler.set(0,departure.toTurnY*pose.turnProgress,startTurn+(endTurn-startTurn)*pose.turnProgress,'XYZ');
            turnRotation=departure.turnRotation.setFromEuler(departure.turnEuler);
          } else {
            fan=fromPlane.clone().invert().multiply(motion.rotation).slerp(new THREE.Quaternion(),pose.rotationProgress);
            turnRotation=new THREE.Quaternion().slerp(turn,pose.turnProgress);
          }
          record.group.quaternion.copy(fromPlane).slerp(plane,pose.planeProgress).multiply(fan).multiply(tilt).multiply(turnRotation);
        }
        if(motion.handArrival) {
          const arrival=motion.handArrival,pose=nativeHandArrivalPose(elapsed,motion.duration,{...arrival,appeal:motion.appeal}),
            plane=arrival.fromPlane.clone().slerp(arrival.plane,pose.planeProgress),
            fan=new THREE.Quaternion().slerp(arrival.fan,pose.fanProgress);
          record.group.quaternion.copy(plane).multiply(fan).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),pose.turnAngle*DEG));
          record.group.position.add(new THREE.Vector3(0,0,arrival.depth*pose.fanProgress).applyQuaternion(plane));
          record.group.position.add(new THREE.Vector3(0,0,-pose.appeal).applyQuaternion(plane.clone().multiply(fan)));
        }
        else if(motion.handDeparture&&!motion.summon) {
          const departure=motion.handDeparture,pose=nativeHandArrivalPose(elapsed,motion.duration,{...departure,side:1,appeal:false}),
            plane=departure.fromPlane.clone().slerp(departure.plane,pose.planeProgress),
            fanProgress=1-(1-THREE.MathUtils.clamp(elapsed/210,0,1))**2,
            turnProgress=1-(1-THREE.MathUtils.clamp(elapsed/(motion.duration*.6),0,1))**2;
          // MoveAsync clears Offset Euler in a fixed 210ms independently of
          // CardPlane (half travel) and Turn (60% of travel).
          departure.fanEuler.set(departure.fromFan.x*(1-fanProgress),departure.fromFan.y*(1-fanProgress),departure.fromFan.z*(1-fanProgress),'XYZ');
          departure.fanRotation.setFromEuler(departure.fanEuler);
          departure.turnEuler.set(0,departure.toTurnY*turnProgress,pose.turnAngle*DEG,'XYZ');
          departure.turnRotation.setFromEuler(departure.turnEuler);
          record.group.quaternion.copy(plane).multiply(departure.fanRotation).multiply(departure.turnRotation);
        }
        else if(motion.appeal&&elapsed>=0) {
          const settle=elapsed<motion.duration?ease(t):1-Math.min(1,(elapsed-motion.duration)/200)**3;
          const plane=new THREE.Quaternion().setFromEuler(new THREE.Euler(20*DEG,0,0));
          record.group.position.add(new THREE.Vector3(0,0,-10*settle).applyQuaternion(plane));
        }
        if (elapsed>=motion.duration+(motion.appeal?200:0)+(motion.nativeTimeline?.tail||0)+(motion.hold||0)) {
          if(motion.handDeparture) {
            record.group.quaternion.copy(destination.quaternion);
            bindMaterialTexture(record.material,cardTexture(record.card,record.zone));
          }
          record.motion = null;
          presentationNeedsRender=true;
          if(retiringCards.has(record)){retiringCards.delete(record);removeCard(record);continue;}
        }
        }
      } else if(!record.shuffle) {
        let target = record.handShufflePending?.position||record.target.position,
          rotation = record.handShufflePending?.quaternion||record.target.quaternion;
        const pendingShuffle=record.handShufflePending;
        if(pendingShuffle?.layout&&now>=pendingShuffle.layoutStart) {
          const progress=1-(1-THREE.MathUtils.clamp((now-pendingShuffle.layoutStart)*playbackRate()/100,0,1))**2;
          target=pendingShuffle.position.clone().lerp(pendingShuffle.layout.position,progress);
          rotation=pendingShuffle.quaternion.clone().slerp(pendingShuffle.layout.quaternion,progress);
        }
        if (
          record.zone === "hand" &&
          !record.handShufflePending &&
          !placeSelectionMode &&
          (record.appealed || record === hovered)
        ) {
          const pose = cardPose(
            sideFor(record.card.player),
            record.zone,
            record.card.sequence,
            record.count,
            {
              city: frameCameraSettings.city,
              fov: camera.userData.authoredFov,
              position: record.card.position,
              appealed: record.appealed,
              hovered: record === hovered,
              masterRule: Number(state?.settings?.master_rule) || 5,
              handLayout,
              handOffset: record.count > 10 ? handPan : 0,
              faceDown: !Number(record.card.code),
            },
          );
          target = new THREE.Vector3(...pose.position);
          rotation = new THREE.Quaternion(...pose.quaternion);
        }
        const progress =
          state?.animations_enabled === false ? 1 : 1 - Math.exp(-delta * 22);
        if(record.activation||record.landingBounce||record.confirmation){record.group.position.copy(record.target.position);record.group.quaternion.copy(record.target.quaternion);}
        else if(pendingShuffle?.layout&&now>=pendingShuffle.layoutStart) {
          // This is already the native 100ms OutQuad hand-layout tween.
          // Chasing its pose with a second lerp delays the fan before shuffle.
          record.group.position.copy(target);record.group.quaternion.copy(rotation);
        }
        else {record.group.position.lerp(target, progress);record.group.quaternion.slerp(rotation, progress);}
      }
      if(record.shuffle) {
        presentationNeedsRender=updateHandShuffle(record,now)||presentationNeedsRender;
      }
      if (record.attack) {
        const elapsed=(now-record.attack.start)*(playbackRate());
        const attack=nativeAttackOffset(record.attack.target.toArray(),elapsed,record.attack.high);
        if (elapsed>=attack.duration) {
          record.attack = null;presentationNeedsRender=true;
          if(!record.motion) {
            record.group.position.copy(record.target.position);
            record.group.quaternion.copy(record.target.quaternion);
          }
        }
        else {
          // GameCard movement owns the parent while Battle animates its
          // CardPlane child. Damage can release the next move before the
          // plane's return ends, so compose those motions instead of jumping
          // to an already advanced parent only on the return's final frame.
          const parent=record.motion?record.group.position.clone():record.attack.anchor||record.target.position;
          record.group.position.copy(parent).add(new THREE.Vector3(...attack.offset));
          const pose=nativeAttackRotation(elapsed,record.attack.high),vector=record.attack.target,
            yaw=Math.atan2(-vector.x,-vector.z),facing=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),yaw);
          // Evaluate the CardPlane pose from its captured rest rotation.
          // Reusing last frame's tilted quaternion compounds the roll at
          // each frame and makes the same attack differ with frame rate.
          const parentRotation=record.motion?record.group.quaternion.clone():record.attack.rotation;
          record.group.quaternion.copy(parentRotation).slerp(facing,pose.facing)
            .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-pose.tilt*DEG))
            .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),(sideFor(record.card.player)===0?-1:1)*pose.roll*DEG));
        }
      }
      if(record.landingBounce) {
        const bounce=record.landingBounce,elapsed=(now-bounce.start)*(playbackRate()),pose=nativeLandingBounce(bounce.distance,elapsed,bounce.level);
        if(elapsed>=pose.duration){record.landingBounce=null;presentationNeedsRender=true;}
        else {
          record.group.position.y+=pose.y;
          const axis=bounce.axis.clone().multiplyScalar(pose.reverse?-1:1),tilt=new THREE.Quaternion().setFromAxisAngle(axis,pose.angle*DEG);
          record.group.quaternion.slerp(tilt,pose.amplitude);
        }
      }
      record.group.scale.setScalar(record.target.scale);
      if(!record.activation)record.monochrome.value=['monster','spell'].includes(record.zone)&&Boolean(Number(record.card.status)&1)?1:0;
      if(record.confirmation) {
        const confirmation=record.confirmation,elapsed=(now-confirmation.start)*playbackRate(),pose=confirmation.decktop?
          nativeDecktopConfirmPose(elapsed,confirmation.index):nativeConfirmPose(confirmation.zone,elapsed);
        if(elapsed<0) {if(record.transientConfirmation)record.group.visible=false;}
        else if(elapsed>=pose.duration) {
          record.confirmation=null;presentationNeedsRender=true;record.material.map=cardTexture(record.card,record.zone);record.material.needsUpdate=true;
          if(record.transientConfirmation){retiringCards.delete(record);removeCard(record);continue;}
        } else {
          if(!confirmation.started){
            confirmation.started=true;options.onConfirmCard?.(confirmation.entry,confirmation.event);
            if(confirmation.decktop){
              notifyPresentationCard(confirmation.entry.card,confirmation.entry.at,confirmation.event);
              if(confirmation.singleDeck){const pile=piles.get(`${record.card.player}:deck`);if(pile)pile.confirmHiddenUntil=confirmation.start+1000/playbackRate();}
            } else sound('confirm',{...confirmation.event,card:confirmation.entry.card});
          }
          record.group.visible=!record.presentationHidden;bindMaterialTexture(record.material,confirmation.texture);
          if(confirmation.decktop) {
            record.group.position.y+=pose.y;
            const angle=confirmation.hidden?pose.turnAngle:elapsed<800?0:pose.turnAngle;
            record.group.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),angle*DEG));
            if(elapsed>=200&&!confirmation.effectStarted) {
              confirmation.effectStarted=true;sound('confirm',{...confirmation.event,card:confirmation.entry.card});
              const effect=createNativeDeckConfirmEffect(loadTexture);effect.group.position.copy(record.target.position).add(new THREE.Vector3(0,.1*(confirmation.index+1),0));
              effect.group.quaternion.copy(record.target.quaternion);effect.group.scale.setScalar(record.target.scale);scene.add(effect.group);
              effects.push({mesh:effect.group,nativeEffect:effect,start:confirmation.start+200/playbackRate(),duration:1000,kind:'deck-confirm'});
            }
          } else {
            const near=sideFor(record.card.player)===0,plane=new THREE.Quaternion().setFromEuler(new THREE.Euler(confirmation.zone==='hand'?(near?20:-20)*DEG:0,near?0:Math.PI,0,'YXZ'));
            record.group.position.add(new THREE.Vector3(0,pose.y,-pose.z).applyQuaternion(plane));
            if(confirmation.zone==='monster'&&(Number(record.card.position)&12))record.group.quaternion.slerp(plane,pose.reveal);
            if(confirmation.hidden)record.group.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),
              confirmation.zone==='hand'?-Math.PI*pose.reveal:Math.PI*(1-pose.reveal)));
          }
        }
      }
      if(record.activation) {
        const activation=record.activation,elapsed=(now-activation.start)*(playbackRate()),sourceElapsed=nativeEffectPlaybackTime(elapsed);
        const pose=nativeActivationPose(activation.zone,sourceElapsed,activation.baseScale,activation.negated);
        bindMaterialTexture(record.material,activation.texture);
        const disabled=['monster','spell'].includes(record.zone)&&Boolean(Number(record.card.status)&1);
        record.monochrome.value=disabled?1:pose.monochrome;record.group.scale.setScalar(pose.scale);
        activation.activeEffect?.update(sourceElapsed);
        if(activation.zone==='hand') {
          const near=sideFor(record.card.player)===0,
            plane=new THREE.Quaternion().setFromEuler(new THREE.Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')),
            flat=cardPose(sideFor(record.card.player),'hand',record.card.sequence,record.count,{city:frameCameraSettings.city,fov:camera.userData.authoredFov,appealed:true,masterRule:Number(state?.settings?.master_rule)||5,handLayout,handOffset:record.count>10?handPan:0});
          const anchor=new THREE.Vector3(...flat.position).sub(new THREE.Vector3(0,2,-3).applyQuaternion(plane));
          if(!record.motion)record.group.position.lerp(anchor,pose.flatten);
          record.group.position.add(new THREE.Vector3(0,pose.y,-pose.z).applyQuaternion(plane));
          record.group.quaternion.slerp(plane,pose.flatten);
        } else record.group.position.y+=pose.y;
        activation.negationEffect?.update(sourceElapsed,camera);
        backdropOpacity=Math.max(backdropOpacity,pose.backdrop);
        if(elapsed>=activation.duration){
          releaseCardActivation(record);presentationNeedsRender=true;record.material.map=cardTexture(record.card,record.zone);record.material.needsUpdate=true;
          if(!record.motion){record.group.position.copy(record.target.position);record.group.quaternion.copy(record.target.quaternion);record.group.scale.setScalar(record.target.scale);}
          if(record.transientActivation){retiringCards.delete(record);removeCard(record);continue;}
        }
      }
      record.shadow.position.set(
        record.group.position.x,
        0.027,
        record.group.position.z,
      );
      record.shadow.rotation.z =
        record.zone === "monster" && record.card.position & 12
          ? Math.PI / 2
          : 0;
      // Native model.SetActive(false) hides its contact shadow as well as the
      // card. Temporary confirm models wait hidden until their own tween.
      record.shadow.visible = record.group.visible && record.zone !== "hand" && !record.shuffle?.inPlace && state?.shadow !== false;
      // Native inAnimation leaves face updates to the animation owner.
      // Avoid decoding/compositing a video canvas for a hidden model or a
      // shuffle whose texture is held until the native 140ms face refresh.
      if(state?.video_card&&record.group.visible&&!record.activation&&!record.confirmation?.started&&!record.handShufflePending&&!record.shuffle&&cardFaceVisible(record.card,record.zone)) {
        const animated=animatedTexture(record.card,cardTexture(record.card,record.zone));
        if(animated)bindMaterialTexture(record.material,animated);
      }
      const affordance=nativeCardAffordance(record.actions,record.selected),
        active=record.selected||record.active&&record.actions.length,
        available=Boolean(record.actions.length),
        colour=sceneId==='light-court'&&integratedSceneEnabled()
          ? record.selected ? 0xefc574 : affordance.effect ? 0xefcb8b : courtFeedbackColor(0x005aff,record.card.player)
          : affordance.color,
        opacity=record.activation||record.confirmation ? 0 : active ? .85
          : available ? .5 : 0;
      record.highlight.material.color.setHex(colour);record.glow.material.color.setHex(colour);
      record.highlight.material.opacity=opacity;record.glow.material.opacity=opacity*.8;
      record.highlight.visible=opacity>0;record.glow.visible=opacity>0;
      record.glowTime.value=now/1000;
      const selectedScale=active?1.08:1;
      record.highlight.scale.setScalar(affordance.size[0]/10.2*selectedScale);
      record.glow.scale.set(affordance.size[1]/10.5*selectedScale,affordance.size[2]/11.02*selectedScale,1);
      // Hands use actual Turn geometry; field sets display their sleeve on
      // the upper face. Keep the glow behind whichever surface is displayed.
      const q=record.group.quaternion,p=record.group.position,
        // Quaternion's local +Y normal dotted with the camera direction.
        // Identity alone is insufficient while a known hand turns backs up.
        backHand=(record.zone==='hand'||record.shuffle?.inPlace)&&(
          2*(q.x*q.y-q.z*q.w)*(camera.position.x-p.x)+
          (1-2*(q.x*q.x+q.z*q.z))*(camera.position.y-p.y)+
          2*(q.y*q.z+q.x*q.w)*(camera.position.z-p.z))<0;
      record.highlight.position.y=backHand?-affordance.offset:affordance.offset;
      record.glow.position.y=backHand?-(affordance.offset+.002):affordance.offset+.002;
      refreshCardAnnotation(record,frameCameraSettings);
      const heldIcons=infoHeld?nativeHeldCardIcons(record.card,record.zone):[];
      if(heldIcons.length&&!record.hiddenIcons) {
        record.hiddenIcons=new THREE.Group();cardRoot.add(record.hiddenIcons);
        for(let index=0;index<2;index++) {
          const material=own(new THREE.MeshBasicMaterial({transparent:true,depthWrite:false,depthTest:false,side:THREE.DoubleSide}));
          const symbol=plane(2.2,2.2,material,record.hiddenIcons,new THREE.Vector3((index-.5)*2.5,0,0));symbol.rotation.set(0,0,0);symbol.renderOrder=8;
        }
      }
      if(record.hiddenIcons) {
        record.hiddenIcons.visible=heldIcons.length>0;
        record.hiddenIcons.position.copy(record.group.position).add(new THREE.Vector3(0,3,0));record.hiddenIcons.quaternion.copy(camera.quaternion);
        record.hiddenIcons.children.forEach((symbol,index)=>{symbol.visible=Boolean(heldIcons[index]);if(heldIcons[index]){const texture=loadTexture(heldIcons[index]);if(symbol.material.map!==texture){symbol.material.map=texture;symbol.material.needsUpdate=true;}}});
      }
    }
    activationBackdrop.visible=backdropOpacity>0;activationBackdrop.material.opacity=backdropOpacity;
    if(activationBackdrop.visible) {
      activationBackdrop.quaternion.copy(camera.quaternion);
      activationBackdrop.position.copy(camera.position).add(new THREE.Vector3(0,0,-1).applyQuaternion(camera.quaternion));
      const halfHeight=Math.tan(camera.fov*DEG/2);activationBackdrop.scale.set(halfHeight*camera.aspect,halfHeight,1);
    }
    while(targetCues.length&&now>=targetCues[0].start&&effects.length<64) {
      const cue=targetCues.shift(),position=presentationCardAt(cue.at,cue.eventId)?.target.position.clone()||referencePosition(cue.at),
        mesh=ringEffect(position,0xe8ca7d,cue.duration,cue.start,cue.eventId,cue.at.player);
      if(mesh){mesh.userData.targetCueIndex=cue.index;mesh.userData.targetCueLifetime=cue.duration;}
    }
    refreshHeldInformation();
    for (const hit of zones.values()) {
      // Pale ivory edges vanish into the daylight clouds. Temporary legal
      // zones use slate blue, with a warmer bronze edge after selection.
      const daylightCourt=sceneId==='light-court'&&integratedSceneEnabled();
      hit.material.color.setHex(daylightCourt
        ? hit.userData.selected ? 0xa47b3f : 0x536981
        : courtFeedbackColor(hit.userData.selected ? 0xe8c881 : 0x74daf9,hit.userData.player,hit.userData.selected));
      hit.material.opacity = hit.userData.selected
        ? 0.12
        : hit === pressedTarget
          ? 0.16
          : hit === hoverTarget && hit.userData.selectable
            ? 0.11
            : hit.userData.selectable
              ? 0.035 + 0.012 * Math.sin(now * 0.004)
              : 0;
      hit.userData.border.material.color.copy(hit.material.color);
      hit.userData.border.material.opacity = hit.userData.selected
        ? 0.95
        : hit === hoverTarget && hit.userData.selectable
          ? 0.8
          : hit.userData.selectable
            ? 0.5 + 0.12 * Math.sin(now * 0.004)
            : 0;
    }
    for (const fixture of fixtures.values()) {
      const response =
        fixture.hit === pressedTarget
          ? 1
          : fixture.hit === hoverTarget
            ? 0.58
            : 0;
      fixture.object.position.y = -0.02575 - response * 0.025;
      const cloud=fixture.lightInstrument.root.visible;
      fixture.inscription.material.color.setHex(cloud?0xffffff:response ? 0xd6f8ff : 0xffffff);
      fixture.lightInstrument.setFeedback(response,Boolean(fixture.hit.userData.actions?.length));
      fixture.response.material.opacity = response
        ? 0.65
        : fixture.hit.userData.actions?.length
          ? 0.4 + 0.12 * Math.sin(now * 0.004)
          : 0;
    }
    for (const pile of piles.values()) {
      pile.group.visible=(state?.players?.[pile.hit.userData.player]?.zones?.[pile.hit.userData.zone]?.length||0)>0&&now>=(pile.confirmHiddenUntil||0);
      pile.border.material.color.setHex(courtFeedbackColor(0x70dfff,pile.hit.userData.player));
      pile.border.material.opacity =
        pile.hit === hoverTarget
          ? 0.72
          : pile.hit.userData.actions.length
            ? 0.5 + 0.12 * Math.sin(now * 0.004)
            : 0;
    }
    for(const [number,marker] of chainMarkers) {
      marker.spot.root.visible=now>=(marker.hideUntil||0);
      if(marker.spot.update(now,playbackRate()))removeChain(number);
    }
    if(attackDeclaration) {
      attackDeclaration.time.value=(now-attackDeclaration.start)/1000;
      for(const mesh of attackDeclaration.meshes)
        mesh.material.color.setHex(courtEffectColor(0x81ddf6,attackDeclaration.event.from.player));
    }
    for (let index = effects.length - 1; index >= 0; index--) {
      const effect = effects[index],
        t = THREE.MathUtils.clamp((now - effect.start)*(playbackRate()) / effect.duration, 0, 1);
      if(effect.nativeEffect) {
        const elapsed=(now-effect.start)*playbackRate();
        effect.nativeEffect.update(elapsed,camera);
        // Hit texture readiness owns its five-second retirement clock. Other
        // native effects retain their existing presentation-time deadline.
        const complete=effect.kind==='attack-impact'?effect.nativeEffect.isComplete(elapsed):t>=1;
        if(complete){releaseEffect(effect);effects.splice(index,1);}continue;
      }
      if(effect.kind==='summon-landing') {
        for(const {mesh,layer,parent,configured,layerTextures} of effect.layers) {
          const pose=nativeSummonLayerPose(layer,(now-effect.start)*playbackRate());
          mesh.visible=pose.visible && [...layerTextures].every(map=>map.userData.assetReady===true&&!!map.image);
          mesh.scale.fromArray(pose.scale);
          mesh.rotation.set(...pose.rotation,'YXZ');mesh.material.color.setRGB(...pose.particleColor.slice(0,3));mesh.material.opacity=pose.particleColor[3];
          configured.update?.((now-effect.start)*playbackRate()-layer.delay,pose.particleColor);
          // Unity RenderAlignment View/World cancel the emitter orientation;
          // Local retains it. Unsupported Facing/Velocity layers are omitted.
          if(layer.billboard && layer.alignment!==2) {
            const particleRotation=mesh.quaternion.clone();parent.updateWorldMatrix(true,false);
            mesh.quaternion.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert());
            if(layer.alignment===0)mesh.quaternion.multiply(camera.quaternion);
            mesh.quaternion.multiply(particleRotation);
          }
        }
        effect.mesh.visible=effect.layers.some(({mesh})=>mesh.visible);
        if(!effect.mesh.visible)delete effect.mesh.userData.presentationEventId;
        if(t>=1){releaseEffect(effect);effects.splice(index,1);}
        continue;
      }
      const materials=Array.isArray(effect.mesh.material)?effect.mesh.material:[effect.mesh.material];
      for(const material of materials) {
        material.opacity=(1-t)*(effect.kind==="ring"?.55:.9);
        if(effect.nativeColor!==undefined)material.color.setHex(['attack','attack-flash','attack-impact'].includes(effect.kind)?effect.nativeColor:courtEffectColor(effect.nativeColor,effect.player));
      }
      if (effect.kind === "ring") effect.mesh.scale.setScalar(3 + 7 * t);
      if (effect.kind === "value") effect.mesh.position.y+=delta*4;
      if (effect.kind === "dice") {
        const roll=Math.min(1,(now-effect.start)*(playbackRate())/600);
        const rotations={1:[0,0,0],2:[-Math.PI/2,0,0],3:[0,0,-Math.PI/2],4:[0,0,Math.PI/2],5:[Math.PI/2,0,0],6:[Math.PI,Math.PI/2,0]};
        const final=rotations[effect.result]||rotations[1];
        effect.mesh.rotation.set(final[0]+(1-roll)*Math.PI*8,final[1]+(1-roll)*Math.PI*3,final[2]);
        effect.mesh.position.y=3+Math.sin(roll*Math.PI)*12;
      }
      if(effect.kind==="coin") {
        const toss=Math.min(1,(now-effect.start)*(playbackRate())/1200);
        effect.mesh.rotation.x=(1-toss)*Math.PI*10+(effect.result===0?Math.PI:0);
        effect.mesh.position.y=3+Math.sin(toss*Math.PI)*18;
      }
      if(effect.kind==='attack'||effect.kind==='attack-flash') {
        const elapsed=(now-effect.start)*playbackRate(),pose=nativeAttackRotation(elapsed,effect.high);
        if(effect.kind==='attack') {
          const points=effect.trailPoints;
          for(let index=0;index<points.length;index++)points[index].fromArray(nativeAttackOffset(effect.vectorArray,Math.max(0,elapsed-(9-index)*16),effect.high).offset).add(effect.origin);
          ribbonGeometry(points,effect.high?5:3,effect.high?10:7,effect.mesh.geometry);
          effect.mesh.material.opacity=pose.tailVisible?.8:0;
        } else {
          if(effect.source) {
            effect.mesh.position.copy(effect.source.group.position).add(new THREE.Vector3(0,.12,0).applyQuaternion(effect.source.group.quaternion));
            effect.mesh.quaternion.copy(effect.source.group.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-Math.PI/2));
            effect.mesh.scale.copy(effect.source.group.scale);
          }
          effect.mesh.material.opacity=pose.tailVisible?.25+.15*Math.sin(elapsed*.018):0;
        }
      }
      if (effect.kind === "attack" && t >= effect.impactAt && !effect.impact) {
        playAttackImpact(effect,now);
      }
      if (t >= 1) {
        releaseEffect(effect);
        effects.splice(index, 1);
      }
    }
    const requestedFrameLimit = Number(state?.frame_limit),
      frameLimit = Number.isFinite(requestedFrameLimit)&&requestedFrameLimit>=10 ? requestedFrameLimit : 0,
      renderInterval = frameLimit ? 1000/frameLimit : 0;
    if(frameLimit!==renderCadenceLimit||frameNow<lastRenderTime)renderCadenceTime=null;
    renderCadenceLimit=frameLimit;
    const renderElapsed=renderCadenceTime===null ? Infinity : frameNow-renderCadenceTime,
      renderDue=!renderInterval||renderElapsed+.01>=renderInterval;
    if (renderDue) {
      const cameraAnchor=camera.position.clone();
      if(confirmationCamera) {
        const pose=nativeDecktopCameraPose(sideFor(confirmationCamera.player),(now-confirmationCamera.start)*playbackRate(),confirmationCamera.count);
        if(!pose.visible)confirmationCamera=null;else camera.position.z-=pose.z;
      }
      if(landingCameraShake) {
        const elapsed=(now-landingCameraShake.start)*playbackRate(),progress=elapsed/landingCameraShake.duration;
        if(progress>=1)landingCameraShake=null;
        else if(progress>=0) {
          const amplitude=landingCameraShake.strength*(1-progress),phase=progress*landingCameraShake.vibrato*Math.PI*2;
          camera.position.add(new THREE.Vector3(Math.sin(phase)*amplitude,Math.sin(phase*1.31)*amplitude,Math.sin(phase*.73)*amplitude));
        }
      }
      const dynamicFrame=animatedCards||!!activeSummonCutin||!!confirmationCamera||!!landingCameraShake||pileTimelineEffects.size>0||effects.some(effect=>effect.mesh.visible);
      try {postprocessing.render(Number.isFinite(lastRenderTime) ? Math.max(0, (frameNow-lastRenderTime)/1000) : 0,{isDynamic:dynamicFrame});chainResolve.render(renderer);effectApplied.render(renderer);}
      finally {camera.position.copy(cameraAnchor);camera.updateMatrixWorld(true);}
      if(renderer.getContext?.().isContextLost?.()) {
        onContextLost();
        return;
      }
      frameErrorReported=false;
      presentationNeedsRender=false;
      if(contextRestoring){contextRestoring=false;contextLost=false;notifyContextChange();}
      // Preserve the fractional cadence remainder instead of rounding caps
      // such as 45 FPS down to a divisor of the display refresh rate.
      renderCadenceTime=renderCadenceTime===null||!renderInterval ? frameNow :
        renderCadenceTime+Math.max(1,Math.floor((renderElapsed+.01)/renderInterval))*renderInterval;
      lastRenderTime = frameNow;
      fpsFrames++;
      fps.hidden=!state?.show_fps;
      if(frameNow-fpsAt>=500){fps.textContent=`${Math.round(fpsFrames*1000/(frameNow-fpsAt))} FPS`;fpsAt=frameNow;fpsFrames=0;}
    }
  }
  function tick(frameNow) {
    if(disposed)return;
    try {tickFrame(frameNow);}
    catch(error) {
      let recoveryError=null;
      try{settlePresentation();}catch(failure){recoveryError=failure;}
      // A failed canvas must not hold the authoritative game snapshot busy.
      // Keep retrying frames, but report only once until a render succeeds.
      presentationNeedsRender=false;
      if(!frameErrorReported){frameErrorReported=true;reportSceneError(recoveryError||error,{phase:'frame',recoverable:!recoveryError});}
    }
    finally {if(!disposed)animationFrame=requestAnimationFrame(tick);}
  }
  animationFrame = requestAnimationFrame(tick);
  mountCleanup.push(()=>cancelAnimationFrame(animationFrame));
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelTextureSources();
    const failures=[],release=callback=>{try{callback();}catch(error){failures.push(error);}};
    // Detach scheduling and DOM first. One failed GPU/resource disposal must
    // not strand an old scene after navigation or a renderer retry.
    release(()=>cancelAnimationFrame(animationFrame));
    release(()=>resizeObserver.disconnect());
    release(()=>window.removeEventListener?.("resize", resize));
    release(()=>window.visualViewport?.removeEventListener?.("resize", resize));
    for (const [type, handler] of Object.entries(inputHandlers))
      release(()=>canvas.removeEventListener(type, handler));
    release(()=>canvas.removeEventListener('webglcontextlost',onContextLost));
    release(()=>canvas.removeEventListener('webglcontextrestored',onContextRestored));
    release(()=>canvas.remove());release(()=>live.remove());release(()=>fps.remove());
    release(()=>releaseConfirmList(true));
    release(()=>releaseSummonCutin(true));
    release(()=>postprocessing.dispose());
    release(clearPresentation);
    release(()=>originalAppearance.dispose());
    release(()=>chainResolve.dispose());
    release(()=>effectApplied.dispose());
    release(clearAttackLine);
    for (const value of resources) release(()=>value.dispose?.());
    resources.clear();
    textures.clear();
    for(const {video} of videos.values()){
      release(()=>video.pause?.());release(()=>video.removeAttribute?.('src'));release(()=>video.load?.());
    }
    videos.clear();
    textureWaiters.clear();
    release(()=>renderer.dispose());
    release(()=>renderer.forceContextLoss());
    cards.clear();
    retiringCards.clear();
    movementGhosts.clear();
    for(const sequence of lifePointSequences)release(()=>sequence.popup?.remove());
    lifePointSequences.length=0;
    zones.clear();
    fixtures.clear();
    piles.clear();
    effects.length = 0;
    presentationQueue.length = 0;
    targetCues.length = 0;
    deferredEffects.length = 0;
    if(failures.length)reportSceneError(failures[0],{phase:'dispose',recoverable:true,count:failures.length});
  }
  function setSelection(references,selectionOptions={}) {
    if (!state || disposed) return;
    selectableActionIds=Array.isArray(selectionOptions.selectableActionIds) ? new Set(selectionOptions.selectableActionIds.map(String)) : null;
    state = {
      ...state,
      selected_cards: Array.isArray(references) ? references : [],
    };
    for (const record of cards.values()) record.selected = false;
    applyHighlights();
  }
  function project(reference) {
    if (disposed) return null;
    const record = cards.get(
      zoneKey(reference.player, reference.location, reference.sequence),
    );
    const object =
      record?.face ||
      zones.get(
        `${sideFor(reference.player)}:${Object.keys(FIELD_LOCATIONS).find((zone) => FIELD_LOCATIONS[zone] === (reference.location & 0x7f))}:${reference.sequence}`,
      );
    return object ? interactionUI(object, {}, "keyboard") : null;
  }
  function projectInstrumentPosition(id) {
    if(disposed)return null;
    const fixture=fixtures.get(id);if(!fixture)return null;
    camera.updateMatrixWorld();fixture.inscription.updateWorldMatrix(true,false);
    const point=fixture.inscription.getWorldPosition(new THREE.Vector3()).project(camera),viewport=measureDuelViewport(host),
      normalizedX=(point.x+1)*.5,normalizedY=(1-point.y)*.5;
    return {x:normalizedX*viewport.width,y:normalizedY*viewport.height,width:viewport.width,height:viewport.height,
      clientX:viewport.left+normalizedX*viewport.cssWidth,clientY:viewport.top+normalizedY*viewport.cssHeight,normalizedX,normalizedY};
  }
  // Successful mounts use dispose(); this rollback list only owns partial
  // initialization when WebGL allocation, sizing or host setup fails.
  mountCleanup.length=0;
  return {
    update,
    ready,
    dispose,
    setScene,
    playAttack,
    setSelection,
    setInfoHeld(value) {infoHeld=Boolean(value);},
    get openingDrawPlayed(){return openingConsumed;},
    get presentedLifePoints(){return presentedLifePoints();},
    get lifePointPopups(){const rate=playbackRate();return lifePointSequences.filter(sequence=>sequence.popup).map(sequence=>({player:sequence.player,delta:sequence.delta,elapsed:(presentationNow()-sequence.start)*rate,scene_feedback:state?.scene_enabled!==false}));},
    get pendingPublicEventCount(){return presentationQueue.length+deferredEffects.length+targetCues.length;},
    get pendingLifePointDuration(){const rate=playbackRate();return Math.max(0,...lifePointSequences.map(sequence=>2300/rate-(presentationNow()-sequence.start)));},
    project,
    projectInstrumentPosition,
    refreshLayout: resize,
    get canvas() {
      return canvas;
    },
    get contextLost(){return contextLost&&!disposed;},
    get camera() {
      return camera;
    },
    get pendingPresentationDuration() {
      if(disposed)return 0;
      if(contextLost)return 1;
      const now=presentationNow(),rate=playbackRate();
      const visual=Math.max(0,...[...cards.values(),...retiringCards].map(record=>{
        const motion=record.motion?Math.max(1,motionDuration(record.motion)/rate-(now-record.motion.start)):0,
          attack=record.attack?Math.max(1,(record.attack.high?1250:1000)/rate-(now-record.attack.start)):0,
          activation=record.activation?Math.max(1,record.activation.duration/rate-(now-record.activation.start)):0,
          bounce=record.landingBounce?Math.max(1,record.landingBounce.duration/rate-(now-record.landingBounce.start)):0,
          confirmation=record.confirmation?Math.max(1,record.confirmation.duration/rate-(now-record.confirmation.start)):0,
          shuffle=record.shuffle?Math.max(1,record.shuffle.duration/rate-(now-record.shuffle.start)):0;
        return Math.max(motion,attack,activation,bounce,confirmation,shuffle)+(record.movementSteps||[]).reduce((sum,step)=>sum+stepDuration(step)/rate,0);
      }));
      return Math.max(visual,queuedPresentationEnd(now)-now,presentationQueue.length?1:0,presentationNeedsRender?1:0,activeConfirmList||activeSummonCutin?1:0,targetCues.length?1:0);
    },
  };
}
