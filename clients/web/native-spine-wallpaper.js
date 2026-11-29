/** Original Spine 4.2 SkeletonGraphic meshes, stationary like the mac client. */
import {mountNativeWallpaper,nativeSpineWallpaperGeometry} from './native-wallpaper.js';
const localURL=value=>typeof value==='string'&&/^\/(?!\/)[^\\\u0000-\u001f]*$/.test(value)&&!value.split(/[/?]/).includes('..');
export function mountNativeSpineWallpaper(host,item,options={}) {
  const doc=host.ownerDocument||document,back=doc.createElement('div'),canvas=doc.createElement('canvas');
  back.className='native-wallpaper-spine-backdrop';back.style.cssText='position:absolute;inset:0';
  canvas.className='native-wallpaper-spine-canvas';canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';canvas.setAttribute('aria-label',`${item.name||'原生壁纸'}骨骼首帧`);
  host.replaceChildren(back,canvas);
  const backdrop=mountNativeWallpaper(back,{...item,rendering_kind:'native-ui-sprite-layers'},options),backdropReady=backdrop.ready.then(value=>({value}),error=>({error})),controller=new AbortController(),pending=new Set(),textures=[],layers=[];
  let disposed=false,renderer=null,observer=null,loaded=false,runtime=null;
  const fetchAsset=options.fetch||globalThis.fetch;
  async function text(url,json=false){
    if(!localURL(url))throw new Error('壁纸骨骼资源路径无效');
    const response=await fetchAsset(url,{signal:controller.signal,credentials:'same-origin'});if(!response.ok)throw new Error('壁纸骨骼资源无法加载');return json?response.json():response.text();
  }
  function image(url){return new Promise((resolve,reject)=>{
    if(!localURL(url)){reject(new Error('壁纸图集资源路径无效'));return;}
    const value=options.createImage?options.createImage():new Image();
    const finish=error=>{pending.delete(cancel);value.onload=value.onerror=null;error?reject(error):resolve(disposed?null:value);},cancel=()=>finish();pending.add(cancel);
    value.onload=()=>finish();value.onerror=()=>finish(new Error('壁纸图集页面无法加载'));value.src=url;
  });}
  function resize(){
    if(disposed||!loaded)return;
    const geometry=nativeSpineWallpaperGeometry(item,host.clientWidth||640,host.clientHeight||360),dpr=Math.max(1,Math.min(2,options.devicePixelRatio??globalThis.devicePixelRatio??1));
    canvas.width=Math.round(geometry.width*dpr);canvas.height=Math.round(geometry.height*dpr);
    const gl=renderer.context.gl;gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
    renderer.camera.setViewport(geometry.width/geometry.scale,geometry.height/geometry.scale);
    renderer.begin();
    for(const entry of geometry.layers){
      const value=layers.find(x=>x.layer===entry.layer);if(!value)continue;const m=entry.matrix;
      renderer.drawSkeleton(value.skeleton,true,-1,-1,(vertices,length,stride)=>{for(let i=0;i<length;i+=stride){const x=vertices[i],y=vertices[i+1];vertices[i]=m[0]*x+m[2]*y+m[4];vertices[i+1]=m[1]*x+m[3]*y+m[5];}});
    }
    renderer.end();backdrop.resize();
  }
  const ready=(async()=>{
    try{
      runtime=await (options.loadRuntime?options.loadRuntime():import('./lib/spine/spine-player.mjs'));
      if(disposed)return null;
      const gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:true})||canvas.getContext('webgl',{alpha:true,premultipliedAlpha:true,antialias:true});
      if(!gl)throw new Error('浏览器不支持原生骨骼壁纸');renderer=new runtime.SceneRenderer(canvas,gl,true);
      for(const layer of item.native_spine_layers){
        if(layer.active_in_hierarchy===false||layer.enabled===false)continue;
        const [data,atlasText,pageImages]=await Promise.all([text(layer.json,true),text(layer.atlas),Promise.all(layer.atlas_pages.map(page=>image(page.image)))]);
        if(disposed)return null;
        const atlas=new runtime.TextureAtlas(atlasText),pageMap=new Map(layer.atlas_pages.map((page,i)=>[page.name,pageImages[i]]));
        if(atlas.pages.length!==pageMap.size||atlas.pages.some(page=>!pageMap.has(page.name)))throw new Error('壁纸图集页面与原生绑定不一致');
        for(const page of atlas.pages){const texture=new runtime.GLTexture(renderer.context,pageMap.get(page.name));textures.push(texture);page.setTexture(texture);}
        const parser=new runtime.SkeletonJson(new runtime.AtlasAttachmentLoader(atlas));parser.scale=layer.skeleton_scale;
        const skeletonData=parser.readSkeletonData(data),skeleton=new runtime.Skeleton(skeletonData),graphic=layer.native_graphic||{},color=graphic.m_SkeletonColor||{r:1,g:1,b:1,a:1},imageColor=graphic.m_Color||{r:1,g:1,b:1,a:1};
        skeleton.scaleX=graphic.initialFlipX?-1:1;skeleton.scaleY=graphic.initialFlipY?-1:1;
        for(const key of ['r','g','b','a'])skeleton.color[key]=(color[key]??1)*(imageColor[key]??1);
        if(graphic.initialSkinName)skeleton.setSkinByName(graphic.initialSkinName);
        skeleton.setSlotsToSetupPose();
        const stateData=new runtime.AnimationStateData(skeletonData);stateData.defaultMix=layer.native_skeleton_data?.defaultMix??.2;
        const state=new runtime.AnimationState(stateData);state.setAnimation(0,layer.animation,graphic.startingLoop!==0);state.update(0);state.apply(skeleton);skeleton.updateWorldTransform(runtime.Physics.update);
        layers.push({layer,skeleton,state});
      }
      const backReady=await backdropReady;if(disposed)return null;if(backReady.error)throw backReady.error;if(!backReady.value)throw new Error('壁纸原生底图无法加载');
      loaded=true;resize();const Observer=options.ResizeObserver||globalThis.ResizeObserver;observer=Observer?new Observer(resize):null;observer?.observe(host);return canvas;
    }catch(error){if(disposed)return null;dispose();options.onError?.(error);throw error;}
  })();
  function dispose(){if(disposed)return;disposed=true;controller.abort();observer?.disconnect();for(const cancel of [...pending])cancel();pending.clear();backdrop.dispose();for(const texture of textures)texture.dispose();textures.length=0;renderer?.dispose();renderer=null;layers.length=0;canvas.width=canvas.height=0;canvas.remove();back.remove();}
  return{ready,resize,supported:true,dispose};
}
