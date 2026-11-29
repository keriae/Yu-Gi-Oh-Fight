/** Original Unity mate geometry and textures, rendered in the browser.
 * Shader translation uses Three's material model. Idle and blend shapes use
 * original exported curves; interaction is available only for exported clips.
 */
import {createNativeAppearanceMaterial,nativeTextureColorSpace} from "./native-material.js";
import {createClientFrameLoop} from "./client-frame-loop.js";

const localURL = value => typeof value === "string" && /^\/(?!\/)[^\\\u0000-\u001f?#]*$/.test(value) && !value.split("/").includes("..") ? value : "";
const finiteArray = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);

export function validateNativeMateModel(model) {
  if (model?.schema !== 1 || !Array.isArray(model.meshes) || !model.meshes.length || model.meshes.length > 256 || !Array.isArray(model.materials) || model.materials.length > 256) throw new Error("伙伴模型格式不受支持");
  let totalVertices = 0;
  for (const mesh of model.meshes) {
    const vertices=mesh.positions?.length/3;
    if (!Number.isInteger(vertices) || vertices<3 || (totalVertices+=vertices)>1000000 || !mesh.positions.every(Number.isFinite)) throw new Error("伙伴顶点数据无效");
    if (!Array.isArray(mesh.indices) || mesh.indices.length%3 || !mesh.indices.every(i=>Number.isInteger(i)&&i>=0&&i<vertices)) throw new Error("伙伴三角形数据无效");
    if (!Array.isArray(mesh.transforms) || mesh.transforms.length>128 || !mesh.transforms.every(t=>finiteArray(t.position,3)&&finiteArray(t.rotation,4)&&finiteArray(t.scale,3))) throw new Error("伙伴坐标数据无效");
    for (const [key,size] of [["normals",3],["uv",2]]) if (mesh[key]?.length && (!finiteArray(mesh[key],vertices*size))) throw new Error("伙伴表面数据无效");
    if (!Array.isArray(mesh.groups) || !mesh.groups.length || !mesh.groups.every(g=>Number.isInteger(g.start)&&g.start>=0&&g.start%3===0&&Number.isInteger(g.count)&&g.count>0&&g.count%3===0&&g.start+g.count<=mesh.indices.length&&Number.isInteger(g.material)&&g.material>=0&&g.material<model.materials.length)) throw new Error("伙伴材质分组无效");
    if(mesh.morphs && (!Array.isArray(mesh.morphs)||mesh.morphs.length>256||!mesh.morphs.every(m=>finiteArray(m.positions,vertices*3)&&(!m.normals||finiteArray(m.normals,vertices*3)))))throw new Error("伙伴形变数据无效");
    if(mesh.morph_weights && (!finiteArray(mesh.morph_weights,mesh.morphs?.length||0)))throw new Error("伙伴形变权重无效");
  }
  const animation=model.animation;
  if(animation){
    const nodes=animation.nodes;
    if(!Array.isArray(nodes)||!nodes.length||nodes.length>4096||!Number.isFinite(animation.duration)||animation.duration<0||animation.duration>3600)throw new Error("伙伴动画数据无效");
    const validNode=i=>Number.isInteger(i)&&i>=0&&i<nodes.length;
    for(let i=0;i<nodes.length;i++){
      const node=nodes[i];
      if(!finiteArray(node.position,3)||!finiteArray(node.rotation,4)||!finiteArray(node.scale,3)||(node.parent!==null&&!validNode(node.parent)))throw new Error("伙伴骨骼数据无效");
      const seen=new Set([i]);let parent=node.parent;
      while(parent!==null){if(seen.has(parent))throw new Error("伙伴骨骼存在循环");seen.add(parent);parent=nodes[parent]?.parent;if(parent!==null&&!validNode(parent))throw new Error("伙伴骨骼数据无效");}
    }
    const validSamples=(track,size)=>Array.isArray(track.times)&&track.times.length>0&&track.times.length<=216001&&track.times.every((v,i)=>Number.isFinite(v)&&v>=0&&v<=animation.duration+.001&&(!i||v>track.times[i-1]))&&finiteArray(track.values,track.times.length*size);
    if(!Array.isArray(animation.tracks)||animation.tracks.length>12288||!animation.tracks.every(t=>validNode(t.node)&&["position","rotation","scale"].includes(t.property)&&validSamples(t,t.property==="rotation"?4:3)))throw new Error("伙伴动画曲线无效");
    if(animation.morph_tracks&&(!Array.isArray(animation.morph_tracks)||animation.morph_tracks.length>4096||!animation.morph_tracks.every(t=>Number.isInteger(t.mesh)&&model.meshes[t.mesh]&&Number.isInteger(t.morph)&&model.meshes[t.mesh].morphs?.[t.morph]&&validSamples(t,1))))throw new Error("伙伴形变曲线无效");
    for(const mesh of model.meshes){
      if(mesh.node!==undefined&&!validNode(mesh.node))throw new Error("伙伴模型骨骼引用无效");
      const skin=mesh.skin;if(!skin)continue;
      const vertices=mesh.positions.length/3;
      if(!Array.isArray(skin.bone_nodes)||!skin.bone_nodes.length||skin.bone_nodes.length>4096||!skin.bone_nodes.every(validNode)||!Array.isArray(skin.inverse_bind_matrices)||skin.inverse_bind_matrices.length!==skin.bone_nodes.length||!skin.inverse_bind_matrices.every(m=>finiteArray(m,16))||!finiteArray(skin.positions,vertices*3)||(skin.normals?.length&&!finiteArray(skin.normals,vertices*3))||!finiteArray(skin.weights,vertices*4)||!Array.isArray(skin.indices)||skin.indices.length!==vertices*4||!skin.indices.every(i=>Number.isInteger(i)&&i>=0&&i<skin.bone_nodes.length)||skin.weights.some(v=>v<0||v>1.001))throw new Error("伙伴蒙皮数据无效");
    }
  }else if(model.meshes.some(m=>m.skin))throw new Error("伙伴蒙皮缺少骨骼");
  return model;
}

/** Assemble native local coordinates first. Attached skinning cancels the
 * display group's world transform, so Unity's Z reflection is applied once.
 */
export function buildNativeMateRig(THREE,model,materialList){
  validateNativeMateModel(model);
  const group=new THREE.Group(),geometries=[],meshes=[],skeletons=[],animation=model.animation;
  const nodes=(animation?.nodes||[]).map((data,index)=>{
    const bone=new THREE.Bone();bone.name=`native-node-${index}`;
    bone.position.fromArray(data.position);bone.quaternion.fromArray(data.rotation);bone.scale.fromArray(data.scale);return bone;
  });
  nodes.forEach((node,index)=>{const parent=animation.nodes[index].parent;(parent===null?group:nodes[parent]).add(node);});
  for(const data of model.meshes){
    const skin=data.skin,geometry=new THREE.BufferGeometry();geometries.push(geometry);
    geometry.setAttribute("position",new THREE.Float32BufferAttribute(skin?.positions||data.positions,3));
    if((skin?.normals||data.normals)?.length)geometry.setAttribute("normal",new THREE.Float32BufferAttribute(skin?.normals||data.normals,3));
    if(data.uv?.length)geometry.setAttribute("uv",new THREE.Float32BufferAttribute(data.uv,2));geometry.setIndex(data.indices);
    for(const entry of data.groups)geometry.addGroup(entry.start,entry.count,entry.material);
    if(data.morphs?.length){
      geometry.morphTargetsRelative=true;
      geometry.morphAttributes.position=data.morphs.map(m=>new THREE.Float32BufferAttribute(m.positions,3));
      if(data.morphs.every(m=>m.normals))geometry.morphAttributes.normal=data.morphs.map(m=>new THREE.Float32BufferAttribute(m.normals,3));
    }
    if(!geometry.getAttribute("normal"))geometry.computeVertexNormals();
    let mesh;
    if(skin){
      geometry.setAttribute("skinIndex",new THREE.Uint16BufferAttribute(skin.indices,4));geometry.setAttribute("skinWeight",new THREE.Float32BufferAttribute(skin.weights,4));
      mesh=new THREE.SkinnedMesh(geometry,materialList);group.add(mesh);
      const skeleton=new THREE.Skeleton(skin.bone_nodes.map(i=>nodes[i]),skin.inverse_bind_matrices.map(m=>new THREE.Matrix4().fromArray(m)));
      mesh.bind(skeleton,new THREE.Matrix4());skeletons.push(skeleton);
      // Idle can move outside the bind-pose bounds; the stage frames the native
      // first pose and should never cull a visible animated limb.
      mesh.frustumCulled=false;
    }else{
      mesh=new THREE.Mesh(geometry,materialList);
      if(nodes[data.node])nodes[data.node].add(mesh);
      else{const matrix=new THREE.Matrix4();for(const t of data.transforms)matrix.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...t.position),new THREE.Quaternion(...t.rotation),new THREE.Vector3(...t.scale)));mesh.applyMatrix4(matrix);group.add(mesh);}
    }
    mesh.name=data.name||"native-mesh";meshes.push(mesh);
    data.morph_weights?.forEach((weight,index)=>{mesh.morphTargetInfluences[index]=weight;});
  }
  const tracks=(animation?.tracks||[]).map(t=>new (t.property==="rotation"?THREE.QuaternionKeyframeTrack:THREE.VectorKeyframeTrack)(`${nodes[t.node].uuid}.${t.property==="rotation"?"quaternion":t.property}`,t.times,t.values));
  for(const t of animation?.morph_tracks||[])tracks.push(new THREE.NumberKeyframeTrack(`${meshes[t.mesh].uuid}.morphTargetInfluences[${t.morph}]`,t.times,t.values));
  const mixer=tracks.length?new THREE.AnimationMixer(group):null;
  if(mixer){const clip=new THREE.AnimationClip(animation.name||"native-idle",animation.duration,tracks);const action=mixer.clipAction(clip);action.setLoop(animation.loop===false?THREE.LoopOnce:THREE.LoopRepeat,Infinity);action.clampWhenFinished=true;action.play();mixer.update(0);}
  function update(delta=0){mixer?.update(delta);group.updateMatrixWorld(true);for(const skeleton of skeletons)skeleton.update();}
  update();
  return {group,nodes,meshes,geometries,mixer,update,dispose(){mixer?.stopAllAction();mixer?.uncacheRoot(group);for(const geometry of geometries)geometry.dispose();for(const skeleton of skeletons)skeleton.dispose();}};
}

/** Native isolated-mate framing uses an orthographic camera. Fit width as
 * well as height so the original model remains visible in a resized stage.
 */
export function nativeMateFraming(bounds, width, height, padding=1.12) {
  const size=bounds.max.map((v,i)=>v-bounds.min[i]), center=bounds.min.map((v,i)=>(v+bounds.max[i])/2),
    aspect=Math.max(.05,width/Math.max(1,height)), span=Math.max(.01,size[1],Math.hypot(size[0],size[2])/aspect)*padding,
    distance=Math.max(10,...size.map(v=>v*5));
  return {center,span,left:-span*aspect/2,right:span*aspect/2,top:span/2,bottom:-span/2,distance};
}

export function nativeMateTextureURL(texture,item={}) {
  const mapped=localURL(item.model_textures?.[texture?.path]);
  if(mapped)return mapped;
  const path=texture?.path;
  return typeof path==="string" && !path.startsWith("/") && !path.split("/").includes("..") && /^[a-zA-Z0-9_./-]+$/.test(path) ? "/assets/mac-appearance/"+path : "";
}

export function mountNativeMatePreview(host,item,options={}) {
  if(!host||typeof host.appendChild!=="function")throw new TypeError("伙伴预览容器不可用");
  const doc=host.ownerDocument||document, abort=new AbortController(), textures=new Set(), geometries=new Set(), materials=new Set();
  let disposed=false, renderer=null, scene=null, camera=null, modelGroup=null, displayGroup=null, framing=null, observer=null, rotation=0,rig=null;
  const reducedMotion=options.matchMedia?options.matchMedia("(prefers-reduced-motion: reduce)"):globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
  const status=doc.createElement("div");status.className="native-mate-preview-status";status.textContent="正在载入伙伴模型…";status.setAttribute("role","status");host.replaceChildren(status);
  const draw=()=>{if(!disposed&&renderer&&camera)renderer.render(scene,camera);};
  const frames=createClientFrameLoop(({delta})=>{rig.update(Math.min(.1,delta));draw();},
    {frameLimit:options.frameLimit,requestAnimationFrame:options.requestAnimationFrame,cancelAnimationFrame:options.cancelAnimationFrame,document:doc,autoStart:false,
      enabled:()=>!disposed&&options.animate!==false&&!reducedMotion?.matches&&!!rig?.mixer});
  const motionPreference=()=>frames.refresh();
  reducedMotion?.addEventListener?.("change",motionPreference);
  function resize(){
    if(!renderer||!framing||disposed)return;
    const width=Math.max(1,host.clientWidth||640),height=Math.max(1,host.clientHeight||460),fit=nativeMateFraming(framing,width,height);
    renderer.setSize(width,height,false);camera.left=fit.left;camera.right=fit.right;camera.top=fit.top;camera.bottom=fit.bottom;camera.updateProjectionMatrix();draw();
  }
  const ready=(async()=>{
    try {
      const modelURL=localURL(item?.model)||localURL(item?.model_url)||( /^\d{1,10}$/.test(String(item?.id))?`/assets/mac-appearance/mate/models/${item.id}/model.json`:"");
      if(!modelURL)throw new Error("所选伙伴尚未导出模型");
      const revision=/^[a-f0-9]{16,64}$/.test(item?.model_revision||"")?`?v=${item.model_revision}`:"";
      const [THREE,response]=await Promise.all([options.three?Promise.resolve(options.three):import("./lib/three/three.module.min.js"),(options.fetch||fetch)(modelURL+revision,{signal:abort.signal,credentials:"same-origin"})]);
      if(disposed)return null;
      if(!response.ok)throw new Error("所选伙伴尚未导出模型");
      const model=validateNativeMateModel(await response.json());if(disposed)return null;
      scene=new THREE.Scene();camera=new THREE.OrthographicCamera(-1,1,1,-1,.01,10000);
      renderer=new THREE.WebGLRenderer({alpha:true,antialias:false,powerPreference:"low-power"});renderer.setPixelRatio(Math.min(2,globalThis.devicePixelRatio||1));renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.NoToneMapping;renderer.toneMappingExposure=1;
      renderer.domElement.setAttribute("aria-label",`${item.name||"伙伴"}三维预览`);host.replaceChildren(renderer.domElement);
      const ambient=new THREE.AmbientLight(0xffffff,1.4);scene.add(ambient);
      const warm=new THREE.DirectionalLight(0xfff4de,2.2);warm.position.set(3,6,4);scene.add(warm);
      const fill=new THREE.DirectionalLight(0xd9efff,1.2);fill.position.set(-4,3,-3);scene.add(fill);
      displayGroup=new THREE.Group();scene.add(displayGroup);
      const loader=new THREE.TextureLoader();
      const loadTexture=async(data,normal=false)=>{
        const url=nativeMateTextureURL(data,item);if(!url)return null;
        const texture=await loader.loadAsync(url);
        if(disposed){texture.dispose();return null;}textures.add(texture);
        // Unity UV's origin is opposite the decoded PNG origin.
        texture.flipY=true;texture.colorSpace=nativeTextureColorSpace(THREE,data,{normal});
        texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
        texture.repeat.set(...(data.scale||[1,1]));texture.offset.set(...(data.offset||[0,0]));
        return texture;
      };
      const materialList=await Promise.all(model.materials.map(async data=>{
        const [map,normalMap]=await Promise.all([loadTexture(data.textures?.color),loadTexture(data.textures?.normal,true)]);
        if(disposed){map?.dispose();normalMap?.dispose();return null;}
        const material=createNativeAppearanceMaterial(THREE,data,{texture:(info,normal=false)=>info ? normal ? normalMap : map : null});
        materials.add(material);return material;
      }));if(disposed)return null;
      rig=buildNativeMateRig(THREE,model,materialList);modelGroup=rig.group;displayGroup.add(modelGroup);
      renderer.domElement.dataset.nativeMateAnimation=model.animation_support||"static";
      renderer.domElement.dataset.nativeMateSkinnedMeshes=String(rig.meshes.filter(mesh=>mesh.isSkinnedMesh).length);
      modelGroup.scale.z=-1;rig.update();
      const bounds=new THREE.Box3().setFromObject(modelGroup);if(bounds.isEmpty())throw new Error("伙伴模型为空");
      framing={min:bounds.min.toArray(),max:bounds.max.toArray()};
      const fit=nativeMateFraming(framing,host.clientWidth||640,host.clientHeight||460);
      modelGroup.position.set(-fit.center[0],-fit.center[1],-fit.center[2]);
      // Native isolated stage presents the model from its front, at eye level.
      camera.position.set(0,0,-fit.distance);camera.lookAt(0,0,0);resize();
      const Observer=options.ResizeObserver||globalThis.ResizeObserver;observer=Observer?new Observer(resize):null;observer?.observe(host);
      frames.start();
      return modelGroup;
    }catch(error){
      if(!disposed){status.textContent=error.message||"伙伴模型无法载入";host.replaceChildren(status);options.onError?.(error);}
      return null;
    }
  })();
  return {ready,resize,
    rotate(degrees){if(disposed||!modelGroup)return false;rotation+=Number(degrees)||0;displayGroup.rotation.y=-rotation*Math.PI/180;rig.update();draw();return true;},
    dispose(){if(disposed)return;disposed=true;abort.abort();observer?.disconnect();frames.dispose();reducedMotion?.removeEventListener?.("change",motionPreference);rig?.dispose();for(const value of textures)value.dispose();for(const value of geometries)value.dispose();for(const value of materials)value.dispose();renderer?.dispose();renderer?.forceContextLoss();host.replaceChildren();},
  };
}
