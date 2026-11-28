import { Color } from './lib/three/three.module.min.js';
import { EffectComposer } from './lib/three/addons/postprocessing/EffectComposer.js';
import { Pass } from './lib/three/addons/postprocessing/Pass.js';
import { FXAAPass } from './lib/three/addons/postprocessing/FXAAPass.js';
import { SMAAPass } from './lib/three/addons/postprocessing/SMAAPass.js';
import { TAARenderPass } from './lib/three/addons/postprocessing/TAARenderPass.js';
import { OutputPass } from './lib/three/addons/postprocessing/OutputPass.js';

// These are the original SMAA preset threshold/search lengths. Three's WebGL
// port omits the native diagonal/corner/reprojection features; it remains a
// real edge/area/search/neighborhood pipeline rather than an MSAA switch.
export const NATIVE_SMAA_PRESETS = Object.freeze({
  2: Object.freeze({ threshold: .15, searchSteps: 4 }),
  3: Object.freeze({ threshold: .1, searchSteps: 8 }),
  4: Object.freeze({ threshold: .1, searchSteps: 16 }),
});

export function nativeAntialiasMode(value) {
  const mode = Number(value);
  return Number.isInteger(mode) && mode >= 0 && mode <= 5 ? mode : 0;
}

/** Keep the native background -> clearDepth -> scene order in every sample. */
export function nativeCompositionRenderer(renderer, scene, camera, background, backgroundCamera) {
  return new Proxy(renderer, {
    get(target, key) {
      if (key === 'render') return (drawScene, drawCamera) => {
        if (drawScene === scene && drawCamera === camera) {
          target.render(background, backgroundCamera);
          target.clearDepth();
        }
        return target.render(drawScene, drawCamera);
      };
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, key, value) { target[key] = value; return true; },
  });
}

class CompositionPass extends Pass {
  constructor(scene, camera, renderer) {
    super();
    this.scene = scene; this.camera = camera; this.renderer = renderer;
    this.needsSwap = false;
  }
  render(renderer, _write, read) {
    renderer.setRenderTarget(this.renderToScreen ? null : read);
    renderer.clear();
    this.renderer.render(this.scene, this.camera);
  }
}

/** Detect scene changes so Three TAA never accumulates an old moving pose.
 * The official TAA pass has jitter accumulation, but no motion reprojection.
 */
export function nativeTemporalChangeDetector(scene, camera, background, backgroundCamera) {
  let previous = [], initialized = false;
  const textureSlots = ['map', 'alphaMap', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'lightMap', 'bumpMap', 'displacementMap', 'envMap'];
  return () => {
    const values = [], visibility = new Map();
    let dynamicTexture = false;
    const add = value => values.push(typeof value === 'string' ? value : Number(value) || 0);
    const addAttribute = attribute => {
      add(attribute?.version); add(attribute?.data?.version);
      add(attribute?.count); add(attribute?.itemSize);
    };
    const addTexture = (texture, visible) => {
      add(texture?.id);
      if (!texture) return;
      add(texture.version); add(texture.source?.id); add(texture.source?.version);
      for (const vector of [texture.offset, texture.repeat, texture.center])
        for (const component of vector?.toArray?.() || []) add(component);
      add(texture.rotation); add(texture.matrixAutoUpdate);
      if (texture.matrixAutoUpdate === false)
        for (const component of texture.matrix?.elements || []) add(component);
      add(texture.wrapS); add(texture.wrapT); add(texture.flipY);
      values.push(texture.colorSpace);
      // Video uploads and render-target writes happen during GPU rendering,
      // after this snapshot. Their unchanged upload version is not evidence
      // that the next sample contains the same image.
      if (visible && (texture.isVideoTexture || texture.isRenderTargetTexture)) dynamicTexture = true;
    };
    const addUniform = (value, visible = true, seen = new Set()) => {
      if (value?.isTexture) {addTexture(value, visible); return;}
      if (typeof value?.toArray === 'function') {for (const component of value.toArray()) add(component); return;}
      if (Array.isArray(value) || ArrayBuffer.isView(value)) {
        for (const component of value) addUniform(component, visible, seen);
      } else if (value && typeof value === 'object') {
        if (seen.has(value)) return;
        seen.add(value);
        for (const component of Object.values(value)) addUniform(component, visible, seen);
      } else add(value);
    };
    for (const view of [camera, backgroundCamera]) {
      view?.updateMatrixWorld?.();
      for (const matrix of [view?.matrixWorld, view?.projectionMatrix])
        for (const value of matrix?.elements || []) add(value);
    }
    scene.updateMatrixWorld?.(); background.updateMatrixWorld?.();
    for (const world of [scene, background]) {
      addUniform(world.background); addUniform(world.environment);
      add(world.backgroundBlurriness); add(world.backgroundIntensity); add(world.environmentIntensity);
      addUniform(world.backgroundRotation); addUniform(world.environmentRotation);
      addUniform(world.fog?.color); add(world.fog?.near); add(world.fog?.far); add(world.fog?.density);
    }
    const visit = object => {
      const visible=object.visible&&visibility.get(object.parent)!==false;
      visibility.set(object,visible);
      add(object.id); add(object.visible ? 1 : 0);
      for (const value of object.matrixWorld?.elements || []) add(value);
      for (const value of object.morphTargetInfluences || []) add(value);
      add(object.geometry?.id);
      for (const attribute of Object.values(object.geometry?.attributes || {})) addAttribute(attribute);
      addAttribute(object.geometry?.index);
      if (object.isInstancedMesh) {
        // Deck stacks update their instance count or buffer uploads without
        // changing the stack mesh's world matrix or vertex attributes.
        add(object.count); addAttribute(object.instanceMatrix); addAttribute(object.instanceColor);
      }
      // Skinning changes the rendered pose without moving the mesh itself.
      // Bone transforms are current even before WebGL updates boneMatrices.
      for (const bone of object.skeleton?.bones || [])
        for (const value of bone.matrixWorld?.elements || []) add(value);
      const materials = object.material ? (Array.isArray(object.material) ? object.material : [object.material]) : [];
      for (const material of materials) {
        add(material.id); add(material.version); add(material.visible ? 1 : 0); add(material.opacity);
        add(material.color?.r); add(material.color?.g); add(material.color?.b);
        const materialVisible = visible && material.visible !== false && material.opacity !== 0;
        for (const slot of textureSlots) {
          // Card fronts and backs can have the same upload version. Identity
          // and UV changes must discard the old image just like a new upload.
          addTexture(material[slot], materialVisible);
        }
        if (materialVisible)
          for (const uniform of Object.values(material.uniforms || {})) addUniform(uniform.value);
        // MeshBasicMaterial's onBeforeCompile uniforms are not exposed on
        // material.uniforms. Share their live refs explicitly with the scene.
        if (materialVisible)
          for (const uniform of Object.values(material.userData?.nativeTemporalUniforms || {})) addUniform(uniform.value);
      }
    };
    scene.traverse?.(visit); background.traverse?.(visit);
    const changed = !initialized || values.length !== previous.length || values.some((value, index) => value !== previous[index]);
    previous = values; initialized = true;
    return changed || dynamicTexture;
  };
}

/** All postprocessing ends on the existing renderer canvas, including capture. */
export function mountNativeDuelAntialias(renderer, scene, camera, background, backgroundCamera, initialMode = 0) {
  const composition = nativeCompositionRenderer(renderer, scene, camera, background, backgroundCamera);
  const changed = nativeTemporalChangeDetector(scene, camera, background, backgroundCamera);
  let mode = 0, composer = null, passes = [], taa = null, disposed = false,
    historyInvalidated = false, dynamicBaselinePending = false;
  function release() {
    for (const pass of passes) pass.dispose?.();
    passes = []; taa = null;
    composer?.dispose(); composer = null;
  }
  function setMode(value) {
    const next = nativeAntialiasMode(value);
    if (disposed || next === mode) return;
    release(); mode = next;
    if (!mode) return;
    composer = new EffectComposer(renderer);
    const output = new OutputPass();
    if (mode === 5) {
      // TAA copies the complete background+scene using additive blending.
      // Its final accumulation clear must be zero, or the canvas clear colour
      // is added to every pixel and washes the entire field toward white.
      taa = new TAARenderPass(scene, camera, 0x000000, 0);
      taa.sampleLevel = 1;
      taa.accumulate = true;
      const render = taa.render;
      taa.render = function (_renderer, ...args) { return render.call(this, composition, ...args); };
      // The official base setter resizes only its sample target. Its temporal
      // hold target must also resize and start a fresh accumulation.
      const resize = taa.setSize;
      taa.setSize = function (width, height) {
        resize.call(this, width, height);
        this._holdRenderTarget?.setSize(width, height);
        this.accumulateIndex = -1;
      };
      passes = [taa, output];
    } else {
      const draw = new CompositionPass(scene, camera, composition);
      if (mode === 1) passes = [draw, output, new FXAAPass()];
      else {
        const smaa = new SMAAPass(), preset = NATIVE_SMAA_PRESETS[mode];
        smaa._materialEdges.defines.SMAA_THRESHOLD = String(preset.threshold);
        smaa._materialWeights.defines.SMAA_MAX_SEARCH_STEPS = String(preset.searchSteps);
        smaa.clear = true;
        // Edge detection discards fragments without an edge. Clear its targets
        // to zero each frame so a moving edge cannot survive in the next pose.
        const render = smaa.render;
        smaa.render = function (renderer, ...args) {
          const color = renderer.getClearColor(new Color()), alpha = renderer.getClearAlpha();
          renderer.setClearColor(0x000000, 0);
          try { return render.call(this, renderer, ...args); }
          finally { renderer.setClearColor(color, alpha); }
        };
        passes = [draw, smaa, output];
      }
    }
    for (const pass of passes) composer.addPass(pass);
  }
  function resize() {
    if (!composer || disposed) return;
    const size = renderer.getSize({ set(x, y) { this.width = x; this.height = y; return this; } });
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(size.width, size.height);
    invalidate();
  }
  function invalidate() { historyInvalidated = true; if (taa) taa.accumulateIndex = -1; }
  // Animation owners can mark pixels that change outside the scene snapshot
  // (for example, a live canvas or render callback). Never mix those frames.
  function render(delta = 0, {isDynamic = false} = {}) {
    if (disposed) return;
    const target=renderer.getRenderTarget?.()??null,autoClear=renderer.autoClear,
      clearColor=renderer.getClearColor?.(new Color()),clearAlpha=renderer.getClearAlpha?.(),
      view=taa&&camera.view?{...camera.view}:null;
    try {
      if (!composer) {renderer.clear(); composition.render(scene, camera);return;}
      if (taa) {
        let moving;
        if (isDynamic === true) {
          // The animation owner already knows this pose cannot use history.
          // Avoid scanning every scene object until that animation stops.
          dynamicBaselinePending = true;
          moving = true;
        } else {
          const sceneChanged = changed();
          // Always refresh the complete baseline on the first stopped frame,
          // even when the animation returned to its original transform. Only
          // a second matching snapshot may begin temporal accumulation.
          moving = sceneChanged || dynamicBaselinePending || historyInvalidated;
          dynamicBaselinePending = false;
        }
        if (moving) taa.accumulateIndex = -1;
        // Three TAA has no motion reprojection. Rebuilding its hold frame on
        // every moving pose renders the complete field four times; keep two
        // current-frame jitter samples during motion and accumulate only once
        // the pose settles, preserving AA without mixing earlier card poses.
        taa.accumulate = !moving;
      }
      composer.render(Math.max(0, Number(delta) || 0));
      historyInvalidated = false;
    } catch(error) {
      // A failed jitter sample can leave an offscreen target, camera offset
      // and weighted history active. Restore before retrying or changing AAA.
      invalidate();renderer.setRenderTarget?.(target);renderer.autoClear=autoClear;
      if(clearColor)renderer.setClearColor(clearColor,clearAlpha);
      if(taa){camera.view=view;camera.updateProjectionMatrix?.();}
      throw error;
    }
  }
  setMode(initialMode);
  return { setMode, resize, invalidate, render,
    get mode() { return mode; }, get passes() { return [...passes]; },
    dispose() { if (disposed) return; disposed = true; release(); } };
}
