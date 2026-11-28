import * as THREE from './lib/three/three.module.min.js';
import { NATIVE_CHAIN_RESOLVE } from './assets/mac-duel-effects/chain-resolve-data.js';
import { sampleNativeChainTrack } from './native-chain-resolve.js';

const native = NATIVE_CHAIN_RESOLVE.chainSpot;

/** LabeledPlayableController's begin segment followed by its authored loop. */
export function nativeChainSpotTime(phase, elapsed, settled = false) {
  const begin = native.labels[phase === 'resolve' ? 'ChainResolveBegin' : phase === 'end' ? 'ChainResolveEnd' : 'ChainSetBegin'];
  if (phase === 'end') return Math.min(begin[1], begin[0] + Math.max(0, elapsed));
  const loop = native.labels[phase === 'resolve' ? 'ChainResolveLoop' : 'ChainSetLoop'];
  const intro = settled ? 0 : begin[1] - begin[0];
  return elapsed < intro ? begin[0] + Math.max(0, elapsed)
    : loop[0] + Math.max(0, elapsed - intro) % (loop[1] - loop[0]);
}

/** Original ChainSpot sprites and Timeline curves. The card wrap is omitted
 * at the user's request. Flattening the native hierarchy into world meshes
 * keeps every sprite's real plane/pivot and prevents it intercepting inputs. */
export function createNativeChainSpot({ number, loadTexture, position = new THREE.Vector3(), scale = 1, now = 0, settled = false } = {}) {
  const root = new THREE.Group(), hierarchy = new THREE.Group(), resources = new Set(),
    own = value => { resources.add(value); return value; }, nodes = native.nodes.map(node => {
      const group = new THREE.Group(); group.name = node.name;
      group.position.set(node.position[0], node.position[1], -node.position[2]);
      group.quaternion.set(-node.rotation[0], -node.rotation[1], node.rotation[2], node.rotation[3]).normalize();
      group.scale.fromArray(node.scale); group.visible = node.active; return group;
    }), renderers = new Map();
  let phase = 'set', start = now, initialSettled = settled, disposed = false, sampledTime = 0;
  root.name = 'native-chain-spot'; root.userData.kind = 'native-chain-spot';
  for (const [index, node] of native.nodes.entries()) (node.parent === null ? hierarchy : nodes[node.parent]).add(nodes[index]);
  function setScale(value) { Array.isArray(value) ? hierarchy.scale.fromArray(value) : hierarchy.scale.setScalar(value); }
  hierarchy.position.copy(position); setScale(scale);
  let numberMesh, baseMesh;
  for (const descriptor of native.renderers) {
    if (native.nodes[descriptor.node].path.includes('ChainWrap')) continue;
    let sprite = descriptor;
    if (descriptor.kind === 'digit') {
      const single = number < 10;
      if (descriptor.digit === 'single' ? !single : single) continue;
      const digit = descriptor.digit === 'tens' ? Math.floor(number / 10) % 10 : number % 10;
      sprite = native.digits[digit];
    }
    const [width, height] = sprite.size, [px, py] = sprite.pivot,
      geometry = own(new THREE.PlaneGeometry(width, height)),
      material = own(new THREE.MeshBasicMaterial({ map: loadTexture(sprite.sprite), transparent: true,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide })), mesh = new THREE.Mesh(geometry, material);
    geometry.translate((.5 - px) * width, (.5 - py) * height, 0);
    material.color.setRGB(...descriptor.color.slice(0, 3)); material.opacity = descriptor.color[3];
    mesh.visible = descriptor.enabled; mesh.name = native.nodes[descriptor.node].name;
    mesh.renderOrder = 109 + descriptor.sorting_order;
    mesh.userData.kind = descriptor.kind === 'digit' ? 'native-chain-digit' : 'native-chain-circle';
    root.add(mesh); renderers.set(descriptor.node, { mesh, descriptor });
    if (descriptor.kind === 'digit' && !numberMesh) { numberMesh = mesh; mesh.userData.chainNumber = number; mesh.renderOrder = 110; }
    if (mesh.name === 'ChainCircle_s_base') { baseMesh = mesh; mesh.userData.chainSpot = number; }
  }
  function update(time, rate = 1) {
    if (disposed) return true;
    const elapsed = Math.max(0, (time - start) * rate), sourceTime = nativeChainSpotTime(phase, elapsed, initialSettled);
    sampledTime = sourceTime;
    for (const track of native.tracks) {
      const node = nodes[track.node], value = sampleNativeChainTrack(track, sourceTime);
      if (track.property === 'position') node.position.set(value[0], value[1], -value[2]);
      else if (track.property === 'scale') node.scale.fromArray(value);
      else if (track.property === 'rotation') node.quaternion.set(-value[0], -value[1], value[2], value[3]).normalize();
      else if (track.property === 'active') node.visible = value[0] >= .5;
      else if (track.property === 'color') {
        const material = renderers.get(track.node)?.mesh.material;
        if (material) { material.color.setRGB(...value.slice(0, 3)); material.opacity = value[3]; }
      }
    }
    hierarchy.updateMatrixWorld(true);
    for (const [index, { mesh, descriptor }] of renderers) {
      const node = nodes[index]; node.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
      let visible = descriptor.enabled;
      for (let current = node; current; current = current.parent) if (!current.visible) { visible = false; break; }
      mesh.visible = visible;
    }
    return phase === 'end' && elapsed >= 1000;
  }
  function dispose() {
    if (disposed) return; disposed = true; root.removeFromParent();
    let failure;for (const resource of resources)try { resource.dispose(); }catch(error) { failure??=error; }
    resources.clear();if(failure)throw failure;
  }
  update(now);
  return { root, number: numberMesh, base: baseMesh, update, dispose,
    setPosition(value, nextScale = scale) { hierarchy.position.copy(value); setScale(nextScale); },
    resolve(time, alreadyResolving = false) { if (phase === 'end') return; phase = 'resolve'; start = time; initialSettled = alreadyResolving; },
    end(time) { if (phase === 'end') return; phase = 'end'; start = time; initialSettled = false; },
    get phase() { return phase; }, get sourceTime() { return sampledTime; },
  };
}
