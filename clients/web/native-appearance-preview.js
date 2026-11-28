/** FightClient.Collection near-field preview, using native models and anchors.
 * Draft values stay in the collection controller; this module only renders.
 */
import {findNativeAppearanceItem,nativeAppearanceUnavailableMessage} from './collection-native.js';
import {mountNativeDuelAppearance,nativeAppearanceDescriptor} from './duel-appearance.js';
import {createClientFrameLoop} from './client-frame-loop.js';

export const NATIVE_APPEARANCE_CAMERA=Object.freeze({position:[0,95,55],rotation:[-62,0,0],fov:40,near:.1,far:1200});
export const NATIVE_APPEARANCE_LIGHTS=Object.freeze([[123,-28,-40],[-80,-140,0]]);

export function resolveNativeAppearancePreview(catalog,values={}) {
  const result={};
  for(const category of ['field','grave','stand','mate']){
    const raw=String(values[category]??catalog?.defaults?.[category]??'0');
    if(raw==='0'&&(category==='stand'||category==='mate'))continue;
    if(raw==='8888'&&(category==='grave'||category==='stand')){result[category]={id:raw,inherit_field:true};continue;}
    const id=raw==='0'?String(catalog?.defaults?.[category]||'0'):raw;
    let item=findNativeAppearanceItem(catalog,category,id);
    // Early exports expose default grave geometry as the default field's
    // attachment. Zero still means the default grave, not same-as-this-field.
    if(!item&&category==='grave'&&raw==='0')item=findNativeAppearanceItem(catalog,'field',catalog?.defaults?.field)?.field_attachments?.grave;
    if(!item)throw new Error(`所选${{field:'场地',grave:'墓地外观',stand:'台座',mate:'伙伴'}[category]}资源尚未安装`);
    const unavailable=nativeAppearanceUnavailableMessage(item);
    if(unavailable)throw new Error(unavailable);
    result[category]=item;
  }
  for(const category of Object.keys(result))if(!nativeAppearanceDescriptor(result,category,'near'))throw new Error(`所选${{field:'场地',grave:'墓地外观',stand:'台座',mate:'伙伴'}[category]}尚未导出三维模型`);
  return result;
}

/** Directional rays follow Unity's Z-X-Y Euler rotation, reflected across Z.
 * Three directional lights use position/target instead of their rotation.
 */
export function nativeAppearanceLightDirection(THREE,angles) {
  const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(...angles.map(value=>value*Math.PI/180),'YXZ')),
    direction=new THREE.Vector3(0,0,1).applyQuaternion(q);
  direction.z=-direction.z;return direction;
}

export function mountNativeAppearancePreview(host,{values={},catalog,category}={},options={}) {
  if(!host||typeof host.replaceChildren!=='function')throw new TypeError('外观预览容器不可用');
  let disposed=false,renderer=null,scene=null,camera=null,appearance=null,observer=null;
  const draw=()=>{if(!disposed&&renderer&&scene&&camera)renderer.render(scene,camera);};
  const frames=createClientFrameLoop(({delta})=>{appearance?.tick(Math.min(.05,delta));draw();},
    {frameLimit:options.frameLimit,requestAnimationFrame:options.requestAnimationFrame,cancelAnimationFrame:options.cancelAnimationFrame,document:host.ownerDocument,autoStart:false});
  function resize(){
    if(disposed||!renderer||!camera)return;
    const width=Math.max(1,host.clientWidth||640),height=Math.max(1,host.clientHeight||360);
    renderer.setSize(width,height,false);camera.aspect=width/height;camera.updateProjectionMatrix();draw();
  }
  const ready=(async()=>{
    const selectedItem=findNativeAppearanceItem(catalog,category,values[category]??catalog?.defaults?.[category]),
      unavailable=nativeAppearanceUnavailableMessage(selectedItem);
    if(unavailable)throw new Error(unavailable);
    const selected=resolveNativeAppearancePreview(catalog,values),THREE=options.three||await import('./lib/three/three.module.min.js');
    if(disposed)return null;
    scene=new THREE.Scene();camera=new THREE.PerspectiveCamera(NATIVE_APPEARANCE_CAMERA.fov,1,NATIVE_APPEARANCE_CAMERA.near,NATIVE_APPEARANCE_CAMERA.far);
    camera.position.fromArray(NATIVE_APPEARANCE_CAMERA.position);camera.rotation.set(...NATIVE_APPEARANCE_CAMERA.rotation.map(value=>value*Math.PI/180));
    renderer=new THREE.WebGLRenderer({alpha:true,antialias:false,powerPreference:'low-power'});renderer.setPixelRatio(Math.min(2,globalThis.devicePixelRatio||1));renderer.outputColorSpace=THREE.SRGBColorSpace;
    // FightClient.Collection disables post-processing on its isolated camera.
    renderer.toneMapping=THREE.NoToneMapping;renderer.toneMappingExposure=1;
    renderer.domElement.setAttribute('aria-label','原生场地、墓地、台座与伙伴外观预览');renderer.domElement.style.width='100%';renderer.domElement.style.height='100%';host.replaceChildren(renderer.domElement);
    for(const angles of NATIVE_APPEARANCE_LIGHTS){const light=new THREE.DirectionalLight(new THREE.Color(1,.92,.8),.9);light.position.copy(nativeAppearanceLightDirection(THREE,angles)).multiplyScalar(-1);scene.add(light,light.target);}
    const errors=[];
    appearance=mountNativeDuelAppearance(scene,{three:THREE,fetch:options.fetch,sides:['near'],lighting:false,strictAnchors:true,onError:error=>errors.push(error),onChange:draw});
    await appearance.update({scene_enabled:false,players:[{appearance:selected},{}]},{viewer:0,enabled:false,sceneId:'classic'});
    if(disposed)return null;
    if(errors.length)throw errors[0];
    if(!appearance.readySides.includes(0))throw new Error('场地三维模型无法加载');
    resize();const Observer=options.ResizeObserver||globalThis.ResizeObserver;observer=Observer?new Observer(resize):null;observer?.observe(host);frames.start();
    return scene;
  })();
  return {ready,resize,get scene(){return scene;},get camera(){return camera;},dispose(){if(disposed)return;disposed=true;frames.dispose();observer?.disconnect();appearance?.dispose();renderer?.dispose();renderer?.forceContextLoss?.();host.replaceChildren();}};
}
