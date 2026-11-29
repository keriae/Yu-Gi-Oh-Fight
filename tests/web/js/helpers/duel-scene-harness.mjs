/** Full shipping scene with real Three.js geometry; isolated DOM/GPU/time fault injection. */
import fs from "node:fs";
import vm from "node:vm";
import * as THREE from "../../../../clients/web/lib/three/three.module.min.js";
import { measureDuelViewport, duelClientPoint, nativeCardSelectionPrompt, nativeDuelCardCounters } from "../../../../clients/web/duel-ui.js";
import { nativeMoveSpec, nativeMovementTimelineSpec, nativeHandArrivalPose, nativeHandShufflePose, nativeSetSpec, nativeSummonSpec, nativeSummonPose, nativeSummonLandingSpec, nativeSummonEventContext, nativeSummonLayerPose, nativeLandingBounce, nativeActivationPose, nativeActivationDuration, nativeEffectPlaybackTime, nativeConfirmPose, nativeDecktopConfirmSpec, nativeDecktopConfirmPose, nativeDecktopCameraPose, nativeTargetSpec, nativeCurvePath, nativePathPoint, nativeAttackOffset, nativeAttackRotation, nativeAttackLinePoints, nativeBattleSpec, presentationEnabled, nativeLifePointPopupPose, NATIVE_LP_COLORS } from "../../../../clients/web/duel-native-motion.js";
import { mountNativeDuelAppearance, nativeCardBackImage } from "../../../../clients/web/duel-appearance.js";
import { mountNativeDuelAntialias } from "../../../../clients/web/native-duel-antialias.js";
import { createLightDuelCourt, LIGHT_DUEL_COURT } from "../../../../clients/web/light-duel-court.js";
import { createLightDuelInstrument } from "../../../../clients/web/light-duel-instruments.js";
import { nativeMovementEvents, reconcileHandOrigins, nativeMovementSkip, nativeMovementMessageSpec } from "../../../../clients/web/duel-movement.js";
import { createNativeChainResolve, nativeChainResolveSpec, nativeChainStackSpec, nativeChainPlaybackDuration, createNativeNegationEffect } from '../../../../clients/web/native-chain-resolve.js';
import { createNativeChainSpot } from '../../../../clients/web/native-chain-spot.js';
import { createNativeCardActivation, createNativeDeckConfirmEffect } from '../../../../clients/web/native-card-activation.js';
import { createNativePileTimeline } from '../../../../clients/web/native-pile-timeline.js';
import { nativeXyzMaterialSpec } from '../../../../clients/web/duel-native-motion.js';
import { NATIVE_XYZ_MATERIAL } from '../../../../clients/web/assets/mac-duel-effects/xyz-material-data.js';
import { nativeAttackAttributeSpec, nativeAttackImpactSpec, createNativeAttackImpact } from '../../../../clients/web/native-attack-impact.js';
import { createNativeEffectApplied } from '../../../../clients/web/native-effect-applied.js';
import { nativeSummonRingSupported, configureNativeSummonMaterial } from '../../../../clients/web/native-summon-material.js';
import { configureNativeSummonTexture } from '../../../../clients/web/native-summon-texture.js';
import { createDuelTextureSourceCache } from '../../../../clients/web/duel-texture-source-cache.js';
import {publicResourceURL,originalResourceURL} from '../../../../clients/web/resource-cache.js';
const source = fs
  .readFileSync(new URL("../../../../clients/web/duel-scene.js", import.meta.url), "utf8")
  .replace(/^import \* as THREE from .*;$/m, "")
  .replace(/^import .* from ["']\.\/duel-ui\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/duel-native-motion\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/duel-appearance\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/native-duel-antialias\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/light-duel-court\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/light-duel-instruments\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/duel-movement\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/native-chain-resolve\.js["'];$/m, "")
  .replace(/^import .* from ["']\.\/native-chain-spot\.js["'];$/m, "")
  .replace(/^import .* from ["\']\.\/native-card-activation\.js["\'];$/m, "")
  .replace(/^import .* from ["\']\.\/native-pile-timeline\.js["\'];$/m, "")
  .replace(/^import .* from ["']\.\/resource-cache\.js["'];$/m, "")
  .replace(/^import .* from ["\']\.\/assets\/mac-duel-effects\/xyz-material-data\.js["\'];$/m, "")
  .replace(/^import .* from ["\']\.\/native-attack-impact\.js["\'];$/m, "")
  .replace(/^import .* from ["\']\.\/native-effect-applied\.js["\'];$/m, "")
  .replace(/^import .* from ["\']\.\/native-summon-material\.js["\'];$/m, "")
  .replace(/^import .* from ["\']\.\/native-summon-texture\.js["\'];$/m, "")
  .replace(/^import .* from ["\']\.\/duel-texture-source-cache\.js["\'];$/m, "")
  .replace(/^export /gm, "");
// A browser imports this module once. Keep its immutable geometry cache across
// isolated DOM/GPU harnesses rather than cold-reloading it for every assertion.
export const sharedInstrumentBuffers=new Map();
export const nativeInstrumentMetadata=JSON.parse(fs.readFileSync(new URL('../../../../clients/web/assets/duel-scenes/native-instruments.json',import.meta.url),'utf8')),
  nativeInstrumentBytes=fs.readFileSync(new URL('../../../../clients/web/assets/duel-scenes/native-instruments.bin',import.meta.url));
for(const part of nativeInstrumentMetadata.parts) {
  if(!sharedInstrumentBuffers.has(part.kind))sharedInstrumentBuffers.set(part.kind,[]);
  sharedInstrumentBuffers.get(part.kind).push({name:part.name,attributes:Object.fromEntries(Object.entries(part.attributes).map(([name,data])=>[name,{array:new Float32Array(nativeInstrumentBytes.buffer,nativeInstrumentBytes.byteOffset+data.offset,data.length),itemSize:data.itemSize}])),boundingSphere:new THREE.Sphere(new THREE.Vector3(...part.sphere.center),part.sphere.radius)});
}

export function harness(options = {}) {
  const callbacks = {
      card: [],
      hover: [],
      zone: [],
      phase: [],
      background: [],
      context: [],
      sound: [],
      life: [],
    },
    requests = [],
    renderers = [],
    frames = new Map(),
    textCalls = [];
  const rect = { left: 48, top: 20, width: 960, height: 540, ...options.rect },
    draw = {
      fillRect() {},
      strokeRect() {},
      drawImage() {},
      clearRect() {},
      fillText(value,x,y,maxWidth) {textCalls.push({value:String(value),font:this.font,color:this.fillStyle,x,y,maxWidth});},
      createRadialGradient() {
        return { addColorStop() {} };
      },
    };
  let time = 0,
    id = 0;
  function element(tag = "div") {
    const listeners = new Map();
    const node={
      tag,
      width: 0,
      height: 0,
      clientWidth: options.width || 1280,
      clientHeight: options.height || 720,
      style: {},
      attributes: new Map(),
      listeners,
      parent: null,
      setAttribute(key, value) {
        this.attributes.set(key, String(value));
      },
      getContext() {
        return draw;
      },
      getBoundingClientRect() {
        return rect;
      },
      addEventListener(type, callback) {
        listeners.set(type, callback);
      },
      removeEventListener(type, callback) {
        if (listeners.get(type) === callback) listeners.delete(type);
      },
      focus() {},
      remove() {
        this.parent?.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
      },
      dispatch(type, event = {}) {
        let prevented = false;
        listeners.get(type)?.({
          clientX: rect.left + rect.width * 0.5,
          clientY: rect.top + rect.height * 0.5,
          button: 0,
          detail: 1,
          preventDefault() {
            prevented = true;
          },
          ...event,
        });
        return prevented;
      },
    };
    options.onElement?.(node);return node;
  }
  class Renderer {
    constructor() {
      this.domElement = element("canvas");
      this.capabilities = { getMaxAnisotropy: () => 8 };
      this.scenes = [];
      this.lost = 0;
      renderers.push(this);
      options.onRenderer?.(this);
    }
    setPixelRatio(value) {
      this.pixelRatio = value;
    }
    setClearColor() {}
    setSize(width, height) {
      this.size = { width, height };
      this.domElement.width = width * this.pixelRatio;
      this.domElement.height = height * this.pixelRatio;
    }
    clear() {}
    clearDepth() {}
    render(scene) {
      scene.updateMatrixWorld(true);
      this.scenes.push(scene);
      this.lastScene = scene;
    }
    dispose() {
      this.disposed = true;
    }
    forceContextLoss() {
      this.lost++;
    }
  }
  class Loader {
    load(url, success, _progress, error) {
      const texture = new THREE.Texture();
      const request={
        url,
        texture,
        finish(image = { width: 177, height: 254 }) {
          texture.image = image;
          texture.needsUpdate = true;
          success(texture);
        },
        fail: error,
      };
      requests.push(request);options.onTextureRequest?.(request);
      return texture;
    }
  }
  const host = {
    clientWidth: options.width || 1280,
    clientHeight: options.height || 720,
    children: [],
    getBoundingClientRect: () => rect,
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
    },
  };
  options.onHost?.(host);
  const windowListeners = new Map(),
    viewportListeners = new Map();
  const window = {
    devicePixelRatio: options.dpr || 1,
    addEventListener(type, callback) {
      windowListeners.set(type, callback);
    },
    removeEventListener(type, callback) {
      if (windowListeners.get(type) === callback) windowListeners.delete(type);
    },
    visualViewport: {
      addEventListener(type, callback) {
        viewportListeners.set(type, callback);
      },
      removeEventListener(type, callback) {
        if (viewportListeners.get(type) === callback)
          viewportListeners.delete(type);
      },
    },
  };
  host.ownerDocument = { defaultView: window };
  host.parentElement = { querySelectorAll: () => options.obstacles || [] };
  let observedResize;
  const context = vm.createContext({
    THREE: { ...THREE, WebGLRenderer: Renderer, TextureLoader: Loader },
    measureDuelViewport,
    duelClientPoint,
    nativeCardSelectionPrompt,
    nativeDuelCardCounters,
    nativeMoveSpec, nativeMovementTimelineSpec, nativeHandArrivalPose, nativeHandShufflePose, nativeSetSpec, nativeSummonSpec, nativeSummonPose, nativeSummonLandingSpec, nativeSummonEventContext, nativeSummonLayerPose, nativeLandingBounce, nativeActivationPose, nativeActivationDuration, nativeEffectPlaybackTime, nativeConfirmPose, nativeDecktopConfirmSpec, nativeDecktopConfirmPose, nativeDecktopCameraPose, nativeTargetSpec, nativeCurvePath, nativePathPoint, nativeAttackOffset, nativeAttackRotation, nativeAttackLinePoints, nativeBattleSpec, presentationEnabled, nativeLifePointPopupPose, NATIVE_LP_COLORS,
    mountNativeDuelAppearance,
    nativeCardBackImage,
    mountNativeDuelAntialias,
    createLightDuelCourt, LIGHT_DUEL_COURT,
    createLightDuelInstrument,
    nativeMovementEvents, reconcileHandOrigins, nativeMovementSkip, nativeMovementMessageSpec, createNativePileTimeline, nativeXyzMaterialSpec, NATIVE_XYZ_MATERIAL,
    createNativeChainResolve,nativeChainResolveSpec,nativeChainStackSpec,nativeChainPlaybackDuration,createNativeNegationEffect,createNativeCardActivation,createNativeDeckConfirmEffect,
    createNativeChainSpot,
    nativeAttackAttributeSpec,nativeAttackImpactSpec,createNativeAttackImpact,createNativeEffectApplied,
    nativeSummonRingSupported,configureNativeSummonMaterial,configureNativeSummonTexture,createDuelTextureSourceCache,publicResourceURL,originalResourceURL,
    sharedInstrumentBuffers: options.buffers||sharedInstrumentBuffers,
    document: { createElement: element, ...(options.FontFace?{fonts:{add(){}}}:{}) },
    ...(options.FontFace?{FontFace:options.FontFace}:{}),
    window,
    performance: { now: () => time },
    URLSearchParams,
    ResizeObserver: class {
      constructor(callback) {
        observedResize = callback;
        options.onResizeObserver?.(this);
      }
      observe() {}
      disconnect() {
        this.disconnected = true;
      }
    },
    requestAnimationFrame(callback) {
      frames.set(++id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    setTimeout() {
      throw new Error("Texture fallback must not create polling timers");
    },
    console,
  });
  vm.runInContext(source.replace('const CITY_INSTRUMENT_BUFFERS = new Map();','const CITY_INSTRUMENT_BUFFERS = sharedInstrumentBuffers;') + "\nglobalThis.mount=mountDuelScene;", context);
  const scene = context.mount(host, {
    textureSources: options.textureSources,
    fetch: options.fetch,
    presentationClock: options.presentationClock,
    openingDraw: options.openingDraw,
    condition:options.condition,
    onConfirmCards:options.onConfirmCards,
    isConfirmCardsBusy:options.isConfirmCardsBusy,
    onConfirmCardsCanceled:options.onConfirmCardsCanceled,
    onConfirmCard:options.onConfirmCard,
    onPresentationCard:options.onPresentationCard,
    playCutin:options.playCutin,
    onSummonCutinCanceled:options.onSummonCutinCanceled,
    onError:options.onError,
    onContextChange:options.onContextChange,
    onCancel:options.onCancel,
    onSound: (...args)=>callbacks.sound.push(args),
    onLifePointsChange:(...args)=>callbacks.life.push(args),
    playerId: options.playerId || "A",
    onCard: (...args) => callbacks.card.push(args),
    onHover: (...args) => callbacks.hover.push(args),
    onZone: (...args) => callbacks.zone.push(args),
    onPhase: (...args) => callbacks.phase.push(args),
    onBackground: (...args) => callbacks.background.push(args),
    onContextMenu: (...args) => callbacks.context.push(args),
  });
  const renderer = renderers[0];
  function tick(step = 200) {
    time += step;
    const [key, callback] = frames.entries().next().value || [];
    if (callback) {
      frames.delete(key);
      callback(time);
    }
  }
  function objects(predicate) {
    const found = [];
    for(const scene of new Set(renderer.scenes))scene.traverse((object) => {
      if (predicate(object)) found.push(object);
    });
    return found;
  }
  function point(position) {
    const p = new THREE.Vector3(...position).project(scene.camera);
    return {
      clientX: rect.left + (p.x + 1) * rect.width * 0.5,
      clientY: rect.top + (1 - p.y) * rect.height * 0.5,
    };
  }
  return {
    scene,
    host,
    callbacks,
    requests,
    textCalls,
    renderer,
    tick,
    objects,
    point,
    rect,
    frames,
    window,
    windowListeners,
    viewportListeners,
    resize: () => observedResize(),
    advanceTime:step=>{time+=step;},
  };
}
export function snapshot({
  viewer = 0,
  hand = 1,
  monster = false,
  prompt = null,
  animations = false,
} = {}) {
  const card = {
    code: 89631139,
    position: 1,
    sequence: 0,
    location: 4,
    name: "青眼白龙",
    atk: 3000,
    def: 2500,
  };
  return {
    id: "test",
    turn: 1,
    phase: "主要阶段1",
    status: "playing",
    board: { viewer_side: viewer },
    events: [],
    animations_enabled: animations,
    prompt,
    players: [
      {
        id: "A",
        name: "A",
        zones: {
          hand: Array.from({ length: hand }, (_, sequence) => ({
            ...card,
            location: 2,
            sequence,
          })),
          monster: monster ? [card] : [],
          spell: [],
          deck: Array.from({ length: 40 }, () => ({ code: 0 })),
          extra: Array.from({ length: 15 }, () => ({ code: 0 })),
        },
      },
      {
        id: "B",
        name: "B",
        zones: { hand: [], monster: [], spell: [], deck: [], extra: [] },
      },
    ],
  };
}
