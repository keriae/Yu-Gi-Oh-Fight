/** Installed native field geometry and real animated mates. Integrated scene
 * themes own field/grave/stand; mates retain the native default-field anchors.
 */
import {validateNativeMateModel,nativeMateTextureURL,buildNativeMateRig} from './mate-preview.js';
import {createNativeAppearanceMaterial,nativeTextureColorSpace} from './native-material.js';
import {mountNativeDuelLighting} from './native-duel-lighting.js';
import {publicResourceURL} from './resource-cache.js';

const integratedScenes=new Set(['duel-city','battle-academy','ancient-egypt','skyscraper','light-court']);
export function nativeCardBackImage(appearance, fallback='/assets/mac-appearance/sleeve/1070001.png') {
  const protector=appearance?.protector;
  return protector?.preview_unavailable===true ? fallback : protector?.image || fallback;
}
export function nativeDuelMateFieldDescriptor(appearance,side,{enabled=true,sceneId='duel-city'}={}) {
  if(enabled&&integratedScenes.has(sceneId))return {id:1090001,model:`/assets/mac-appearance/field/models/1090001/${side}/model.json`,authored_side:side};
  return nativeAppearanceDescriptor(appearance,'field',side)||{id:1090001,model:`/assets/mac-appearance/field/models/1090001/${side}/model.json`,authored_side:side};
}

/** DuelBGManager uses a stand's Avatar anchor only outside an integrated
 * theme. These are source-exported Transform chains, never fitted positions.
 */
export function nativeDuelMateAnchorChains(field,stand,side,{integrated=false,fieldSide=side,standSide=side}={}) {
  if(!integrated&&stand){
    const base=field?.anchors?.[`POS_AvatarStand_${fieldSide}`],top=stand?.anchors?.[`POS_Avatar_${standSide}`];
    if(base&&top)return [base,top];
  }
  const anchor=field?.anchors?.[`POS_Avatar_${fieldSide}`];
  return anchor?[anchor]:null;
}

export function nativeAppearanceDescriptor(appearance,category,side='near') {
  const item=appearance?.[category];
  if(!item||String(item.id)==='0')return null;
  const resolved=item.inherit_field||String(item.id)==='8888'?appearance?.field?.field_attachments?.[category]:item;
  if(!resolved)return null;
  const variant=resolved.side_models?.[side];
  if(variant?.model)return {...resolved,...variant,authored_side:side};
  return resolved.model?{...resolved,authored_side:resolved.side||'near'}:null;
}

export function mountNativeDuelAppearance(parent,{three:THREE,fetch:fetcher=globalThis.fetch,onError,onChange,sides=['near','far'],lighting=true,strictAnchors=false}={}) {
  if(!THREE)throw new TypeError('需要原生场景 Three.js 实例');
  const root=new THREE.Group(),cache=new Map(),resources=new Set(),abort=new AbortController();
  root.name='native-original-appearance';root.scale.z=-1;root.visible=false;parent.add(root);
  const nativeLighting=lighting?mountNativeDuelLighting(parent,THREE):null;
  let disposed=false,version=0,key=null,readySides=[],readyMateSides=[],active=[],rigs=[],elapsed=0;
  const own=value=>(resources.add(value),value);
  const matrix=chain=>{const result=new THREE.Matrix4();for(const transform of chain||[])result.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...transform.position),new THREE.Quaternion(...transform.rotation),new THREE.Vector3(...transform.scale)));return result;};
  const local=value=>typeof value==='string'&&/^\/(?!\/)[^\\\u0000-\u001f?#]*$/.test(value)&&!value.split('/').includes('..');
  function load(descriptor) {
    if(!local(descriptor?.model)||!fetcher)return Promise.resolve(null);
    const revision=typeof descriptor.model_revision==='string'&&/^[0-9a-f]{16,64}$/i.test(descriptor.model_revision)?descriptor.model_revision:'';
    const modelURL=descriptor.model+(revision?'?v='+revision:'');
    const identity=JSON.stringify([descriptor.model,revision,descriptor.model_textures]);
    if(cache.has(identity))return cache.get(identity);
    const promise=(async()=>{
      try {
        const response=await fetcher(modelURL,{credentials:'same-origin',signal:abort.signal});
        if(!response.ok)throw new Error('原生外观模型无法载入');
        const model=validateNativeMateModel(await response.json());if(disposed)return null;
        const group=new THREE.Group(),loader=new THREE.TextureLoader();
        const texture=(data,normal=false)=>{
          const url=nativeMateTextureURL(data,descriptor);if(!url)return null;
          const value=own(loader.load(publicResourceURL(url),loaded=>{if(disposed){loaded.dispose();return;}loaded.needsUpdate=true;},undefined,error=>{if(!disposed)onError?.(error);}));
          value.flipY=true;value.colorSpace=nativeTextureColorSpace(THREE,data,{normal});value.wrapS=value.wrapT=THREE.RepeatWrapping;
          value.repeat.set(...(data.scale||[1,1]));value.offset.set(...(data.offset||[0,0]));return value;
        };
        const materials=model.materials.map(data=>own(createNativeAppearanceMaterial(THREE,data,{texture})));
        for(const data of model.meshes){
          const geometry=own(new THREE.BufferGeometry());geometry.setAttribute('position',new THREE.Float32BufferAttribute(data.positions,3));geometry.setIndex(data.indices);
          if(data.normals?.length)geometry.setAttribute('normal',new THREE.Float32BufferAttribute(data.normals,3));else geometry.computeVertexNormals();
          if(data.uv?.length)geometry.setAttribute('uv',new THREE.Float32BufferAttribute(data.uv,2));
          const colors=data.colors?.length===data.positions.length/3*4?data.colors:Array(data.positions.length/3*4).fill(1);geometry.setAttribute('nativeColor',new THREE.Float32BufferAttribute(colors,4));
          for(const part of data.groups)geometry.addGroup(part.start,part.count,part.material);
          const mesh=new THREE.Mesh(geometry,materials);mesh.applyMatrix4(matrix(data.transforms));mesh.name=data.name;group.add(mesh);
        }
        return {group,model,descriptor,materials};
      }catch(error){if(!disposed&&error.name!=='AbortError')onError?.(error);return null;}
    })();cache.set(identity,promise);return promise;
  }
  const removeActive=()=>{for(const rig of rigs)rig.dispose();rigs=[];for(const group of active)root.remove(group);active=[];readySides=[];readyMateSides=[];};
  async function update(state,{viewer=0,enabled=state?.scene_enabled!==false,sceneId=state?.scene_id||'duel-city'}={}) {
    if(disposed)return;
    root.rotation.y=viewer===1?Math.PI:0;
    const descriptors=(state?.players||[]).slice(0,2).map((player,index)=>({appearance:player.appearance||{},side:index===0?'near':'far',index})).filter(entry=>sides.includes(entry.side));
    const integrated=enabled&&integratedScenes.has(sceneId),nextKey=JSON.stringify([enabled,sceneId,descriptors]);if(key===nextKey)return;key=nextKey;
    const current=++version;removeActive();root.visible=true;onChange?.({readySides:[],readyMateSides:[],enabled});
    for(const {index,appearance,side} of descriptors) {
      const mateDescriptor=nativeAppearanceDescriptor(appearance,'mate',side),
        descriptor=mateDescriptor?nativeDuelMateFieldDescriptor(appearance,side,{enabled,sceneId}):nativeAppearanceDescriptor(appearance,'field',side);
      if(enabled&&!mateDescriptor)continue;
      const field=await load(descriptor);
      if(disposed||current!==version)return;if(!field)continue;
      const sideRoot=new THREE.Group();sideRoot.name=(enabled?'native-appearance-':'native-field-')+side;
      // A custom provider can export one near-side model; mirror it only when
      // an authored far variant is absent. Shipped exports contain both sides.
      if(side==='far'&&descriptor.authored_side!=='far')sideRoot.rotation.y=Math.PI;
      root.add(sideRoot);active.push(sideRoot);
      if(!enabled){sideRoot.add(field.group.clone(true));readySides.push(index);}
      let stand=null;
      for(const category of integrated?[]:['grave','stand']) {
        if(enabled&&category!=='stand')continue;
        const childDescriptor=nativeAppearanceDescriptor(appearance,category,side),child=await load(childDescriptor);
        if(disposed||current!==version)return;if(!child)continue;
        if(category==='stand')stand=child;
        if(enabled)continue;
        const anchorName=(category==='grave'?'POS_Grave_':'POS_AvatarStand_')+side,
          anchor=new THREE.Group(),chain=field.model.anchors?.[anchorName];
        if(chain)anchor.applyMatrix4(matrix(chain));
        else if(strictAnchors){onError?.(new Error('原生'+category+'锚点尚未导出'));continue;}
        else anchor.position.set(category==='grave'?34:38,0,category==='grave'?-16:-10).multiplyScalar(side==='near'?1:-1);
        anchor.add(child.group.clone(true));sideRoot.add(anchor);
      }
      if(mateDescriptor){
        const mate=await load(mateDescriptor);if(disposed||current!==version)return;
        if(mate){
          const chains=nativeDuelMateAnchorChains(field.model,stand?.model,side,{integrated,fieldSide:descriptor.authored_side||side,standSide:stand?.descriptor?.authored_side||side});
          if(chains){
            const anchor=new THREE.Group();anchor.name='native-mate-anchor-'+side;
            const transform=new THREE.Matrix4();for(const chain of chains)transform.multiply(matrix(chain));anchor.applyMatrix4(transform);
            // Each side owns a rig; cloning a SkinnedMesh would share bones.
            // Native ResetMateTransform clears the wrapper's local pose and
            // leaves the authored model-root scale (including 1.2) intact.
            const rig=buildNativeMateRig(THREE,mate.model,mate.materials);rig.group.name='native-mate-'+side;
            anchor.add(rig.group);sideRoot.add(anchor);rig.update();rigs.push(rig);readyMateSides.push(index);
          }else onError?.(new Error('原生伙伴锚点尚未导出'));
        }
      }
      onChange?.({readySides:[...readySides],readyMateSides:[...readyMateSides],enabled});
    }
  }
  return {update,tick(delta=0){if(!disposed){const step=Math.max(0,Number(delta)||0);elapsed+=step;for(const rig of rigs)rig.update(step);for(const value of resources)value.userData?.nativeTick?.(elapsed);}},get readySides(){return [...readySides];},get readyMateSides(){return [...readyMateSides];},dispose(){if(disposed)return;disposed=true;version++;abort.abort();removeActive();parent.remove(root);nativeLighting?.dispose();for(const value of resources)value.dispose?.();resources.clear();cache.clear();}};
}
