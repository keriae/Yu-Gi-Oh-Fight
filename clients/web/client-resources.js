/** Apply installed native translations and local resource preferences. */
import {publicResourceURL,cardImageURL,originalResourceURL} from './resource-cache.js';
const originals = new WeakMap();
export function applyNativeLocale(root, translations = {}) {
  if (!root?.ownerDocument) return;
  const doc = root.ownerDocument;
  if(typeof doc.createTreeWalker!=="function")return;
  const walker = doc.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('script,style,textarea,[data-user-content],.native-inspector-effect,.native-card-dialog-reading,.editor-effect-reader')) continue;
    const original = originals.get(node) ?? node.nodeValue;
    originals.set(node, original);
    const key = original.trim(), replacement = translations[key];
    const next = replacement ? original.replace(key, replacement) : original;
    if (node.nodeValue !== next) node.nodeValue = next;
  }
  root.querySelectorAll('[placeholder],[title],[aria-label]').forEach(node => {
    // Raw card/player/deck data keeps its own language, including hover hints.
    if (node.closest('[data-user-content]')) return;
    const rawAttributes = new Set((node.getAttribute('data-user-content-attributes') || '').split(/\s+/));
    const original = originals.get(node) || {};
    for (const attribute of ['placeholder','title','aria-label']) {
      if (!node.hasAttribute(attribute)) {delete original[attribute];continue;}
      if (rawAttributes.has(attribute)) continue;
      const current = node.getAttribute(attribute), previous = original[attribute];
      // Components update these attributes as their state changes. Retain the
      // source only while the DOM still contains our last translated value.
      const source = previous && current === previous.rendered ? previous.source : current;
      const value = translations[source] || source;
      original[attribute] = {source,rendered:value};
      if (current !== value) node.setAttribute(attribute,value);
    }
    originals.set(node,original);
  });
}
function cardVideoStyle(code, card, style, video) {
  const type=Number(card?.type)||0, pendulum=type & 0x1000000,
    rush=style==='RUSH_DUEL'||code>=120000000&&code<130000000;
  // CardBuilderOCG/RushDuel artwork coordinates, also used by the duel canvas.
  let box=[89.5465,196,544,544];
  if(rush) {
    const height=pendulum&&video.videoWidth<video.videoHeight?829.6315:pendulum&&video.videoWidth>video.videoHeight?513.3859:652,
      center=height===829.6315?517:height===513.3859?362:431;
    box=[35.5465,center-height/2,652,height];
  }else if(pendulum) {
    const height=video.videoWidth===video.videoHeight?622.2:video.videoWidth>video.videoHeight?467.16:797.64,
      center=height===622.2?500:height===467.16?423:589.22;
    box=[50.4465,center-height/2,622.2,height];
  }
  const special={10000000:'Obelisk',10000010:'Ra',10000020:'Osiris',69890967:'Raviel',6007213:'Uria',32491822:'Hamon'},
    kinds=pendulum?[[0x800000,'Xyz'],[0x2000,'Synchro'],[0x80,'Ritual'],[0x40,'Fusion'],[0x10,'Normal']]:[[0x4000000,'Link'],[0x800000,'Xyz'],[0x2000,'Synchro'],[0x80,'Ritual'],[0x40,'Fusion'],[0x4000,'Token'],[0x10,'Normal'],[2,'Spell'],[4,'Trap']];
  let name=special[card?.alias||code]||kinds.find(([flag])=>type&flag)?.[1]||'Effect';
  if(pendulum)name='Pendulum'+name;
  const frame=publicResourceURL(rush?`/assets/mac-rush-templates/rd_Frame_${name==='Osiris'?'Slifer':name}.png`:`/assets/mac-card-templates/cardFrame${name}OF.png`),
    [x,y,w,h]=box.map((value,index)=>value/(index%2?1054:723.093));
  // Invert the native frame's alpha at full-card scale so its borders, link
  // arrows and pendulum text remain visible above the animated illustration.
  return `position:absolute;left:${x*100}%;top:${y*100}%;width:${w*100}%;height:${h*100}%;object-fit:cover;pointer-events:none;mask-image:linear-gradient(#000 0 0),url("${frame}");mask-size:100% 100%,${100/w}% ${100/h}%;mask-position:0 0,${x/(1-w)*100}% ${y/(1-h)*100}%;mask-repeat:no-repeat;mask-composite:exclude;-webkit-mask-composite:xor`;
}
export function applyNativeCardResources(root, settings, resources = {}, {cardForCode = () => null} = {}) {
  const videos = new Set((resources.dynamic_cards || []).map(item => Number(typeof item === 'object' ? item.code ?? item.id : item)));
  root.querySelectorAll('img').forEach(img => {
    const requested=originalResourceURL(img.getAttribute('src'));
    if (typeof requested !== 'string' || !/^\/card-image\/\d+(?:\?|$)/.test(requested)) return;
    const path = requested.split('?')[0], code = Number(path.slice('/card-image/'.length));
    const source = cardImageURL(requested,{locale:settings.card_language,style:settings.card_style});
    if (img.getAttribute('src') !== source) img.setAttribute('src',source);
    const video = img.parentElement.querySelector(':scope > video[data-native-video]');
    if (!settings.video_card || !videos.has(code) || !img.parentElement.matches(".card-image,.native-inspector-art,.editor-inspected-image,.native-deck-card")) {
      video?.remove(); img.style.visibility = ''; return;
    }
    const next = video || img.ownerDocument.createElement('video');
    next.nativeUpdateStyle=()=>{next.style.cssText=cardVideoStyle(code,cardForCode(code),settings.card_style,next);};
    next.nativeUpdateStyle();
    // The installed clips contain artwork only. Keep the complete static face
    // underneath while loading, playing and recovering from a video error.
    img.style.visibility='';
    if (video) return;
    next.dataset.nativeVideo=String(code);next.src=publicResourceURL(`/card-video/${code}`);next.muted=true;next.loop=true;next.autoplay=true;next.playsInline=true;next.preload='metadata';next.setAttribute('aria-label',img.alt);next.setAttribute('data-user-content-attributes','aria-label');
    next.addEventListener('loadedmetadata',()=>next.nativeUpdateStyle(),{once:true});
    next.addEventListener('loadeddata',()=>{next.play().catch(()=>{});},{once:true});
    next.addEventListener('error',()=>{next.remove();img.style.visibility='';},{once:true});
    img.parentElement.style.position='relative';img.parentElement.appendChild(next);
  });
}
export function chooseNativeBackground(settings, resources, custom) {
  const value=String(settings.background || '0');
  if (value==='custom') return settings.expansions === false ? '' : custom || '';
  return (resources.backgrounds || []).find(item=>String(item.id)===value)?.image || '';
}
