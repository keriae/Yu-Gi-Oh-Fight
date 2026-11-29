/** Stationary native UI wallpaper layers from UIManager.ChangeWallpaper.
 * The canvas scaler, fixed Wallpaper container, RectTransform hierarchy and
 * trimmed Sprite pixels stay source-authored; an atlas is never a background.
 */
const localImage = value => typeof value === 'string' && /^\/(?!\/)[^\\\u0000-\u001f]*$/.test(value) && !value.split(/[/?]/).includes('..');
const pair = (value, fallback = [0, 0]) => Array.isArray(value) ? value.slice(0, 2) : value && typeof value === 'object' ? [value.x, value.y] : fallback;
const finitePair = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const multiply = (a,b) => [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
const ordered = (a,b) => {const x=a.hierarchy_order||[],y=b.hierarchy_order||[];for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]??-1)-(y[i]??-1);if(d)return d;}return 0;};
const shown = layer => layer.enabled !== false && layer.active_in_hierarchy !== false;

export function nativeWallpaperUnavailableMessage(item) {
  return ['spine-atlas','native-spine-layers'].includes(item?.rendering_kind)
    ? '此壁纸的原生骨骼或图集尚未完整安装，暂不能预览或应用。'
    : '此壁纸的原生静态图层尚未完整安装，暂不能预览或应用。';
}
export function isNativeWallpaperSupported(item) {
  const staticLayers=!!item && item.background_supported !== false && ['native-ui-sprite-layers','native-spine-layers'].includes(item.rendering_kind)
    && Array.isArray(item.native_ui_layers) && item.native_ui_layers.length > 0
    && item.native_ui_layers.every(layer => localImage(layer.image) && Array.isArray(layer.transform_chain) && layer.transform_chain.length > 0
      && finitePair(layer.native_sprite?.rect) && layer.native_sprite.rect.every(v=>v>0)
      && finitePair(layer.native_sprite?.raw_size) && layer.native_sprite.raw_size.every(v=>v>0)
      && finitePair(layer.native_sprite?.texture_rect_offset));
  if(!staticLayers)return false;
  return item.rendering_kind==='native-ui-sprite-layers' || Array.isArray(item.native_spine_layers)&&item.native_spine_layers.length>0&&item.native_spine_layers.every(layer=>
    localImage(layer.json)&&localImage(layer.atlas)&&/^4\.2\./.test(layer.spine_version||'')&&typeof layer.animation==='string'&&layer.animation.length>0&&Number.isFinite(layer.skeleton_scale)&&layer.skeleton_scale>0
    &&Array.isArray(layer.transform_chain)&&layer.transform_chain.length>0&&Array.isArray(layer.atlas_pages)&&layer.atlas_pages.length>0&&layer.atlas_pages.every(page=>typeof page.name==='string'&&localImage(page.image)));
}

/** Resolve a native RectTransform in its parent's unscaled local rectangle. */
function rectNode(node, parent, allowEmpty=false) {
  const r=node.rect_transform || node,
    min=pair(r.m_AnchorMin),max=pair(r.m_AnchorMax),pivot=pair(r.m_Pivot,[.5,.5]),delta=pair(r.m_SizeDelta),position=pair(r.m_AnchoredPosition),
    size=parent.size.map((v,i)=>v*(max[i]-min[i])+delta[i]);
  if(![min,max,pivot,delta,position,size].every(finitePair)||size.some(v=>allowEmpty?v<0:v<=0))throw new Error('壁纸原生矩形数据无效');
  const translation=parent.size.map((v,i)=>v*(min[i]+(max[i]-min[i])*pivot[i]-parent.pivot[i])+position[i]),
    q=r.m_LocalRotation || {x:0,y:0,z:0,w:1},s=r.m_LocalScale || {x:1,y:1,z:1},
    local=[(1-2*(q.y*q.y+q.z*q.z))*s.x,2*(q.x*q.y+q.z*q.w)*s.x,2*(q.x*q.y-q.z*q.w)*s.y,(1-2*(q.x*q.x+q.z*q.z))*s.y,...translation];
  if(!local.every(Number.isFinite))throw new Error('壁纸原生变换数据无效');
  return {size,pivot,matrix:multiply(parent.matrix,local)};
}

/** Screen coordinates are CSS pixels; native local Y points upward. */
function wallpaperFrame(item,width,height) {
  if(!isNativeWallpaperSupported(item))throw new Error(nativeWallpaperUnavailableMessage(item));
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const reference=item.native_reference_canvas || {},resolution=reference.reference_resolution || [1920,1080],
    match=Math.max(0,Math.min(1,reference.match_width_or_height ?? 1)),
    scale=2**((1-match)*Math.log2(width/resolution[0])+match*Math.log2(height/resolution[1]));
  let container={size:[width/scale,height/scale],pivot:[.5,.5],matrix:[1,0,0,1,0,0]};
  // The scene's Wallpaper parent is fixed 1920x1080, centered in the canvas.
  // The serialized UI canvas has a zero initial scale/rect. CanvasScaler
  // replaces it at runtime; its raw parent chain is provenance, not layout.
  const original=reference.native_container_transform;
  if(original)container=rectNode(original,container);
  return {width,height,scale,container,screen:[scale,0,0,-scale,width/2,height/2]};
}
export function nativeWallpaperGeometry(item,width,height) {
  const {width:w,height:h,scale,container,screen}=wallpaperFrame(item,width,height);
  return {width:w,height:h,scale,layers:[...item.native_ui_layers].sort(ordered).filter(shown).map(layer=>{
    let rect=container;for(const node of layer.transform_chain)rect=rectNode(node,rect);
    let [w,h]=rect.size;
    const sprite=layer.native_sprite,[sw,sh]=sprite.rect,[rw,rh]=sprite.raw_size,[ox,oy]=sprite.texture_rect_offset;
    if(layer.native_preserve_aspect){const ratio=Math.min(w/sw,h/sh);w=sw*ratio;h=sh*ratio;}
    const x=-w*rect.pivot[0]+ox/sw*w,y=h*(1-rect.pivot[1])-(sh-oy-rh)/sh*h,
      matrix=multiply(multiply(screen,rect.matrix),[1,0,0,-1,x,y]),color=layer.color || layer.native_color || {r:1,g:1,b:1,a:1};
    return {layer,matrix,width:rw/sw*w,height:rh/sh*h,color};
  })};
}
/** Spine SkeletonGraphic may author a zero-size rect; its mesh has its own size.
 * SkeletonJson already applies SkeletonDataAsset.scale. Canvas pixels/unit then
 * scales mesh vertices before the original RectTransform hierarchy.
 */
export function nativeSpineWallpaperGeometry(item,width,height) {
  const frame=wallpaperFrame(item,width,height);
  return {...frame,layers:[...(item.native_spine_layers||[])].sort(ordered).filter(shown).map(layer=>{
    let rect=frame.container;for(const node of layer.transform_chain)rect=rectNode(node,rect,true);
    const graphic=layer.native_graphic||{},offset=pair(graphic.pivotOffset),meshScale=item.native_reference_canvas?.reference_pixels_per_unit??100;
    if(graphic.layoutScaleMode)throw new Error('壁纸原生骨骼布局模式尚未转换');
    return {layer,matrix:multiply(rect.matrix,[meshScale,0,0,meshScale,...offset])};
  })};
}

export function mountNativeWallpaper(host,item,options={}) {
  if(!host?.replaceChildren)throw new TypeError('壁纸容器不可用');
  const doc=host.ownerDocument || document;
  if(!item || String(item.id)==='0'){
    const note=doc.createElement('p');note.textContent='不显示壁纸';note.style.cssText='margin:auto;text-align:center';host.replaceChildren(note);
    return {ready:Promise.resolve(true),resize(){},dispose(){note.remove();}};
  }
  if(!isNativeWallpaperSupported(item)){
    const content=doc.createElement('div'),image=doc.createElement('img'),note=doc.createElement('p');
    content.className='native-wallpaper-capability';content.style.cssText='position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:20px;text-align:center;box-sizing:border-box';
    if(localImage(item.image)){image.src=item.image;image.alt=item.name || '壁纸缩略图';image.style.cssText='max-width:70%;max-height:55%;width:256px;object-fit:contain';content.appendChild(image);}
    note.textContent=nativeWallpaperUnavailableMessage(item);note.style.cssText='margin:0;max-width:520px';content.appendChild(note);host.replaceChildren(content);
    return {ready:Promise.resolve(true),supported:false,resize(){},dispose(){content.remove();}};
  }
  if(item.rendering_kind==='native-spine-layers'){
    let disposed=false,mounted=null;
    const ready=import('./native-spine-wallpaper.js').then(module=>{
      if(disposed)return null;mounted=module.mountNativeSpineWallpaper(host,item,options);return mounted.ready;
    });
    return {ready,supported:true,resize(){mounted?.resize?.();},dispose(){disposed=true;mounted?.dispose?.();}};
  }
  const canvas=doc.createElement('canvas'),context=canvas.getContext('2d'),images=new Map(),pending=new Set(),tints=new Map();
  if(!context)throw new Error('浏览器不支持壁纸静态图层');
  canvas.className='native-wallpaper-canvas';canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';canvas.setAttribute('aria-label',`${item.name || '原生壁纸'}静态图层`);host.replaceChildren(canvas);
  let disposed=false,loaded=false,observer=null;
  function tinted(image,color){
    if(['r','g','b'].every(key=>color[key]===undefined||Math.abs(color[key]-1)<1e-6))return image;
    const key=JSON.stringify([image.src,color.r,color.g,color.b]);if(tints.has(key))return tints.get(key);
    const copy=doc.createElement('canvas');copy.width=image.naturalWidth||image.width;copy.height=image.naturalHeight||image.height;
    const c=copy.getContext('2d');c.drawImage(image,0,0);const pixels=c.getImageData(0,0,copy.width,copy.height);
    for(let i=0;i<pixels.data.length;i+=4)for(let j=0;j<3;j++)pixels.data[i+j]=Math.round(pixels.data[i+j]*Math.max(0,color[['r','g','b'][j]]??1));
    c.putImageData(pixels,0,0);tints.set(key,copy);return copy;
  }
  function resize(){
    if(disposed||!loaded)return;
    const geometry=nativeWallpaperGeometry(item,host.clientWidth||640,host.clientHeight||360),dpr=Math.max(1,Math.min(2,options.devicePixelRatio ?? globalThis.devicePixelRatio ?? 1));
    canvas.width=Math.round(geometry.width*dpr);canvas.height=Math.round(geometry.height*dpr);
    context.setTransform(1,0,0,1,0,0);context.clearRect(0,0,canvas.width,canvas.height);
    for(const entry of geometry.layers){
      const image=images.get(entry.layer.image);if(!image)continue;
      context.setTransform(...entry.matrix.map(v=>v*dpr));context.globalAlpha=Math.max(0,Math.min(1,entry.color.a??1));
      context.drawImage(tinted(image,entry.color),0,0,entry.width,entry.height);
    }
    context.globalAlpha=1;
  }
  const ready=(async()=>{
    try{
      await Promise.all([...new Set(item.native_ui_layers.filter(shown).map(layer=>layer.image))].map(url=>new Promise((resolve,reject)=>{
        const image=options.createImage?options.createImage():new Image();
        const finish=(error)=>{pending.delete(cancel);image.onload=image.onerror=null;if(error)reject(error);else resolve();};
        const cancel=()=>finish();pending.add(cancel);
        image.onload=()=>{if(!disposed)images.set(url,image);finish();};image.onerror=()=>finish(new Error('壁纸原生图片无法加载'));image.src=url;
      })));
      if(disposed)return null;loaded=true;resize();
      const Observer=options.ResizeObserver || globalThis.ResizeObserver;observer=Observer?new Observer(resize):null;observer?.observe(host);return canvas;
    }catch(error){if(disposed)return null;options.onError?.(error);throw error;}
  })();
  return {ready,resize,supported:true,dispose(){if(disposed)return;disposed=true;observer?.disconnect();for(const cancel of [...pending])cancel();pending.clear();images.clear();tints.clear();canvas.width=canvas.height=0;canvas.remove();}};
}

/** Mount the account's saved menu wallpaper; drafts never enter this controller. */
export function createNativeWallpaperBackground(ambient, options={}) {
  let disposed=false,current=null;
  function remove(){
    if(!current)return;
    current.mounted?.dispose?.();current.host.remove();current=null;ambient.style.opacity="";
  }
  function update({epoch,wallpaper=null}={}) {
    if(disposed)return Promise.resolve(null);
    if(!isNativeWallpaperSupported(wallpaper)){remove();return Promise.resolve(null);}
    const key=JSON.stringify([epoch,wallpaper]);
    if(current?.key===key)return current.ready;
    remove();
    const doc=ambient.ownerDocument || document,host=doc.createElement("div");
    host.className="native-wallpaper-background";
    host.style.cssText="position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:1";
    ambient.appendChild(host);
    const mounted=(options.mount || mountNativeWallpaper)(host,wallpaper,options),entry={key,host,mounted};
    current=entry;ambient.style.opacity="1";
    entry.ready=Promise.resolve(mounted.ready).catch(error=>{
      if(current===entry)remove();options.onError?.(error);return null;
    });
    return entry.ready;
  }
  return {update,dispose(){if(disposed)return;disposed=true;remove();}};
}
