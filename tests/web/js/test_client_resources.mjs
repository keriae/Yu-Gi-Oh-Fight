import test from 'node:test';
import assert from 'node:assert/strict';
import {configureResourceCache,cardImageURL} from '../../../clients/web/resource-cache.js';
const moduleOf=async name=>import(new URL(`../../../clients/web/${name}.js`,import.meta.url));
const {applyNativeLocale,applyNativeCardResources,chooseNativeBackground}=await moduleOf('client-resources');
const {renderAcademyPreview,renderAcademyTutorial}=await moduleOf('academy-view');
const {renderNativeInspector,renderNativeDeckDetail,renderNativeCardDialog}=await moduleOf('native-deck-detail');
const {normalizeCollectionCatalog,createNativeCollectionState,renderNativeCollection,renderNativeAppearanceReview}=await import('../../../clients/web/collection-native.js');

// A DOM fixture tests the generated markup through the actual locale walker.
function documentOf(html) {
  const decode=value=>value.replace(/&(?:amp|lt|gt|quot|#39);/g,c=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"})[c]);
  const nodes=[];
  class Element {
    constructor(tag,attributes={}) {
      this.tag=tag;this.attributes=attributes;this.children=[];this.parentElement=null;this.style={};this.events=new Map();
      const attribute=key=>'data-'+key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
      this.dataset=new Proxy({},{get:(_,key)=>this.getAttribute(attribute(key)),set:(_,key,value)=>{this.setAttribute(attribute(key),value);return true;}});
    }
    getAttribute(key){return this.attributes[key]??null;}
    setAttribute(key,value){this.attributes[key]=String(value);}
    hasAttribute(key){return key in this.attributes;}
    matches(selector){
      if(selector.includes(','))return selector.split(',').some(value=>this.matches(value));
      if(selector[0]==='.')return(this.attributes.class||'').split(/\s+/).includes(selector.slice(1));
      const match=selector.match(/^(\w+)?(?:\[([^=\^\]]+)(\^?=)?(?:"([^"]*)")?\])?$/);
      if(!match||match[1]&&match[1]!==this.tag||match[2]&&!this.hasAttribute(match[2]))return false;
      return!match[3]||(match[3]==='^='?this.getAttribute(match[2]).startsWith(match[4]):this.getAttribute(match[2])===match[4]);
    }
    closest(selector){return selector.split(',').some(s=>this.matches(s))?this:this.parentElement?.closest(selector)||null;}
    querySelectorAll(selector){const values=[];const visit=node=>{for(const child of node.children)if(child instanceof Element){if(selector.split(',').some(s=>child.matches(s)))values.push(child);visit(child);}};visit(this);return values;}
    querySelector(selector){return selector.startsWith(':scope > ')?this.children.find(child=>child instanceof Element&&child.matches(selector.slice(9)))||null:this.querySelectorAll(selector)[0]||null;}
    appendChild(node){node.parentElement=this;this.children.push(node);return node;}
    addEventListener(type,listener){this.events.set(type,[...(this.events.get(type)||[]),listener]);}
    async dispatch(type){for(const listener of this.events.get(type)||[])await listener();}
    remove(){this.parentElement.children=this.parentElement.children.filter(child=>child!==this);this.parentElement=null;}
    get alt(){return this.getAttribute('alt')||'';}
    get textContent(){return this.children.map(child=>child instanceof Element?child.textContent:child.nodeValue).join('');}
  }
  const root=new Element('main'),stack=[root];
  for(const token of html.match(/<[^>]*>|[^<]+/g)||[]) {
    if(token.startsWith('</')){stack.pop();continue;}
    if(token.startsWith('<')){
      const match=token.match(/^<([\w-]+)\b([^>]*)>/);if(!match)continue;
      const attributes={};for(const attr of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g))attributes[attr[1]]=decode(attr[2]||'');
      const node=new Element(match[1],attributes);node.parentElement=stack.at(-1);node.parentElement.children.push(node);nodes.push(node);
      if(!['img','input','br','hr','source'].includes(node.tag)&&!token.endsWith('/>'))stack.push(node);
    }else stack.at(-1).children.push({nodeValue:decode(token),parentElement:stack.at(-1)});
  }
  const doc={createElement(tag){const node=new Element(tag);node.ownerDocument=doc;return node;},createTreeWalker(node){const text=[];const visit=item=>{for(const child of item.children)child instanceof Element?visit(child):text.push(child);};visit(node);let i=0;return{nextNode:()=>text[i++]||null};}};
  for(const node of [root,...nodes])node.ownerDocument=doc;
  return {root,nodes,find:selector=>nodes.find(node=>node.matches(selector))};
}
const translations={'融合':'Fusion','设置':'Settings','返回':'Back','我的卡组':'My Decks','默认分组':'Default Group','卡片效果':'Card Effect','已应用':'Applied','待应用':'Pending','使用默认名称':'Use Default Name','不显示':'Hidden','与场地一致':'Same as Field'};
const card={code:24094653,name:'融合',desc:'设置',type:2};
test('card names/effects keep card language while inspector UI follows UI language',()=>{
  for(const markup of [renderNativeInspector(card),renderNativeCardDialog(card)]){
    const {root,nodes}=documentOf(markup);applyNativeLocale(root,translations);
    assert.equal(nodes.find(n=>n.tag==='h2'||n.tag==='h3').textContent,'融合');
    assert.equal(nodes.find(n=>n.hasAttribute('data-user-content')&&n.tag==='p').textContent,'设置');
    assert.match(root.textContent,/Card Effect/);
  }
});
test('a type label matching a card name translates without translating the card name',()=>{
  const {root,nodes}=documentOf(renderNativeInspector({...card,type:0x61,race:0x2000,attribute:16,level:8,atk:3000,def:2500}));applyNativeLocale(root,translations);
  assert.equal(nodes.find(n=>n.tag==='h2').textContent,'融合');assert.match(nodes.find(n=>n.matches('.native-inspector-type')).textContent,/Fusion/);
});
test('deck and personal group names remain raw in a translated detail page',()=>{
  const {root,find}=documentOf(renderNativeDeckDetail({name:'设置',group:'返回',main:[card.code],extra:[],side:[]},{personal:true,card}));applyNativeLocale(root,translations);
  assert.equal(find('h1').textContent,'设置');assert.equal(find('.native-detail-source').textContent,'My Decks · 返回');
});
test('raw ancestors protect descendant title and accessible name attributes',()=>{
  const {root,nodes}=documentOf('<section data-user-content><button title="设置" aria-label="返回">融合</button></section><button title="设置" aria-label="返回">融合</button>');applyNativeLocale(root,translations);
  const buttons=nodes.filter(n=>n.tag==='button');assert.equal(buttons[0].getAttribute('title'),'设置');assert.equal(buttons[0].getAttribute('aria-label'),'返回');assert.equal(buttons[0].textContent,'融合');
  assert.equal(buttons[1].getAttribute('title'),'Settings');assert.equal(buttons[1].getAttribute('aria-label'),'Back');assert.equal(buttons[1].textContent,'Fusion');
});
test('replay sorting hints follow state changes, repeated translation and switching back to source language',()=>{
  const time='当前按修改时间排序；点击切换为名称升序。',name='当前按名称升序排列；点击切换为最新优先。';
  const {root,find}=documentOf(`<button class="replay-browser-sort" title="${time}">时间 · 最新优先</button>`),sort=find('button');
  const english={[time]:'Newest first; switch to name order.',[name]:'Name order; switch to newest first.'};
  applyNativeLocale(root,{});sort.setAttribute('title',name);
  applyNativeLocale(root,{});assert.equal(sort.getAttribute('title'),name);
  applyNativeLocale(root,english);applyNativeLocale(root,english);assert.equal(sort.getAttribute('title'),english[name]);
  applyNativeLocale(root,{[name]:'名称順。最新順に切り替え。'});assert.equal(sort.getAttribute('title'),'名称順。最新順に切り替え。');
  applyNativeLocale(root,{});assert.equal(sort.getAttribute('title'),name);
  sort.setAttribute('title',time);applyNativeLocale(root,english);assert.equal(sort.getAttribute('title'),english[time]);
  sort.setAttribute('title',name);applyNativeLocale(root,english);assert.equal(sort.getAttribute('title'),english[name]);
  applyNativeLocale(root,{});assert.equal(sort.getAttribute('title'),name);
});
test('playback and speed state updates replace cached title and accessible names without changing raw attributes',()=>{
  const {root,nodes}=documentOf('<button title="暂停回放" aria-label="暂停回放">播放</button><button title="加速回放" aria-label="加速回放">速度</button><button data-user-content-attributes="title" title="设置" aria-label="暂停回放">原始资源</button>');
  const [playback,speed,raw]=nodes.filter(node=>node.tag==='button'),english={'暂停回放':'Pause playback','继续回放':'Resume playback','加速回放':'Accelerate playback','正常速度':'Normal speed','设置':'Settings'};
  applyNativeLocale(root,english);
  for(const [button,label] of[[playback,'继续回放'],[speed,'正常速度']]){button.setAttribute('title',label);button.setAttribute('aria-label',label);}
  raw.setAttribute('title','返回');applyNativeLocale(root,english);
  assert.equal(playback.getAttribute('title'),'Resume playback');assert.equal(playback.getAttribute('aria-label'),'Resume playback');
  assert.equal(speed.getAttribute('title'),'Normal speed');assert.equal(speed.getAttribute('aria-label'),'Normal speed');assert.equal(raw.getAttribute('title'),'返回');
  applyNativeLocale(root,{});assert.equal(playback.getAttribute('title'),'继续回放');assert.equal(playback.getAttribute('aria-label'),'继续回放');
  assert.equal(speed.getAttribute('title'),'正常速度');assert.equal(speed.getAttribute('aria-label'),'正常速度');assert.equal(raw.getAttribute('title'),'返回');
  delete playback.attributes['aria-label'];applyNativeLocale(root,english);
  playback.setAttribute('aria-label','暂停回放');applyNativeLocale(root,english);assert.equal(playback.getAttribute('aria-label'),'Pause playback');
});
test('attribute-only raw markers keep resource hints while translating state badges',()=>{
  const catalog=normalizeCollectionCatalog({items:[{category:'mate',id:1000001,name:'融合',image:'/asset.png'}]});
  const state=createNativeCollectionState({catalog,route:'appearance',state:{category:'mate'}}),{root,find}=documentOf(renderNativeCollection(state,catalog));applyNativeLocale(root,translations);
  assert.equal(find('.cn-resource').getAttribute('title'),'Hidden');assert.equal(find('.cn-resource-caption').textContent,'Hidden');
  const resource=root.querySelectorAll('.cn-resource').find(n=>n.getAttribute('data-cn-item')==='1000001');assert.equal(resource.getAttribute('title'),'融合');assert.equal(resource.querySelectorAll('.cn-resource-caption')[0].textContent,'融合');
  assert.equal(resource.querySelectorAll('.cn-resource-state')[0].textContent,'Applied');assert.equal(find('.cn-preview-caption').textContent,'融合');
});
test('player names and review values remain raw but default name and review labels translate',()=>{
  const catalog=normalizeCollectionCatalog({}),state=createNativeCollectionState({catalog,route:'appearance',preferences:{player_names:{Duel:{'0':'返回'}}},state:{category:'player_name'}});
  state.draft.values.player_name='设置';const view=documentOf(renderNativeCollection(state,catalog));applyNativeLocale(view.root,translations);assert.equal(view.find('.cn-preview-caption').textContent,'设置');
  const review=documentOf(renderNativeAppearanceReview(state,catalog));applyNativeLocale(review.root,translations);assert.match(review.root.textContent,/Applied：返回/);assert.match(review.root.textContent,/Pending：设置/);
  state.draft.values.player_name='';const empty=documentOf(renderNativeCollection(state,catalog));applyNativeLocale(empty.root,translations);assert.equal(empty.find('.cn-preview-caption').textContent,'Use Default Name');
});
test('animation card names retain their card language',()=>{
  const catalog=normalizeCollectionCatalog({}),animations=[{id:'1',name:'融合',image:'/art.png'}],state=createNativeCollectionState({catalog,route:'animations',animations});
  const {root,find}=documentOf(renderNativeCollection(state,catalog,{animations}));applyNativeLocale(root,translations);assert.equal(find('strong').textContent,'融合');assert.equal(find('.cn-preview-caption').textContent,'融合');
});
test('generated dynamic card video keeps its accessible name in the card language',()=>{
  const {root,find}=documentOf('<div class="native-inspector-art"><img src="/card-image/1" alt="融合"></div><span>卡片效果</span>');
  applyNativeCardResources(root,{card_language:'zh-CN',card_style:'OCG_TCG',video_card:true},{dynamic_cards:[1]});
  const video=find('.native-inspector-art').querySelector('video');assert.ok(video);assert.equal(video.src,'/card-video/1');
  applyNativeLocale(root,translations);assert.equal(video.getAttribute('aria-label'),'融合');assert.match(root.textContent,/Card Effect/);
});
test('installed artwork videos retain the complete face while loading, playing, failing and being disabled',async()=>{
  const {root,find}=documentOf('<div class="native-inspector-art"><img src="/card-image/14558127" alt="灰流丽"></div>'),
    settings={card_language:'zh-CN',card_style:'OCG_TCG',video_card:true},resources={dynamic_cards:[14558127]},
    options={cardForCode:()=>({type:0x1021})},img=find('img'),parent=find('.native-inspector-art');
  applyNativeCardResources(root,settings,resources,options);
  const video=parent.querySelector('video');let plays=0;video.play=async()=>{plays++;};
  assert.equal(img.getAttribute('src'),'/card-image/14558127?locale=zh-CN&style=OCG_TCG');
  assert.equal(img.style.visibility,'');assert.match(video.style.cssText,/cardFrameEffectOF\.png/);
  assert.match(video.style.cssText,/object-fit:cover/);assert.match(video.style.cssText,/mask-composite:exclude/);
  const percentage=property=>Number(video.style.cssText.match(new RegExp(`(?:^|;)${property}:([\\d.]+)%`))[1]);
  assert.ok(Math.abs(percentage('left')-89.5465/723.093*100)<.001);
  assert.ok(Math.abs(percentage('top')-196/1054*100)<.001);
  assert.ok(Math.abs(percentage('width')-544/723.093*100)<.001);
  assert.ok(Math.abs(percentage('height')-544/1054*100)<.001);
  await video.dispatch('loadeddata');assert.equal(plays,1);assert.equal(img.style.visibility,'');
  applyNativeCardResources(root,settings,resources,options);assert.equal(parent.querySelectorAll('video').length,1);
  await video.dispatch('error');assert.equal(parent.querySelector('video'),null);assert.equal(img.style.visibility,'');
  applyNativeCardResources(root,settings,resources,options);
  applyNativeCardResources(root,{...settings,video_card:false},resources,options);
  assert.equal(parent.querySelector('video'),null);assert.equal(img.style.visibility,'');
});
test('animated illustration masks follow Link, Pendulum and RUSH faces when card settings change',async()=>{
  const {root,find}=documentOf('<div class="native-deck-card"><img src="/card-image/4731783" alt="连接卡"></div>'),
    settings={card_language:'zh-CN',card_style:'OCG_TCG',video_card:true},resources={dynamic_cards:[4731783]};
  let card={type:0x4000021};const options={cardForCode:()=>card};
  applyNativeCardResources(root,settings,resources,options);
  const video=find('.native-deck-card').querySelector('video');
  assert.match(video.style.cssText,/cardFrameLinkOF\.png/);
  card={type:0x1000021};video.videoWidth=512;video.videoHeight=768;
  applyNativeCardResources(root,settings,resources,options);await video.dispatch('loadedmetadata');
  assert.match(video.style.cssText,/cardFramePendulumEffectOF\.png/);
  assert.ok(video.style.cssText.includes(`height:${797.64/1054*100}%`));
  applyNativeCardResources(root,{...settings,card_style:'RUSH_DUEL'},resources,options);
  assert.match(video.style.cssText,/rd_Frame_PendulumEffect\.png/);
  assert.ok(video.style.cssText.includes(`height:${829.6315/1054*100}%`));
  assert.equal(find('.native-deck-card').querySelectorAll('video').length,1);
  assert.equal(find('img').style.visibility,'');
});
test('tutorial card captions and hover names preserve card language during UI translation',()=>{
  const lesson={id:'lesson',name:'教学',starter_hand:[1],main:[1],steps:[]};
  for(const render of [renderAcademyPreview,renderAcademyTutorial]) {
    const {root}=documentOf(render(lesson,{cardName:()=> '融合'})),images=root.querySelectorAll('img[src^="/card-image/"]');
    assert.ok(images.length>0);
    for(const image of images) {
      assert.equal(image.getAttribute('src'),'/card-image/1?width=352');
      assert.equal(image.getAttribute('loading'),'lazy');assert.equal(image.getAttribute('decoding'),'async');
    }
  }
  const {root,find}=documentOf(renderAcademyTutorial(lesson,{cardName:()=> '融合'}));
  applyNativeLocale(root,translations);assert.equal(find('.academy-tutorial-card-name').textContent,'融合');assert.equal(find('.academy-tutorial-card-name').getAttribute('title'),'融合');
});
test('card resource settings retain thumbnails while enlarged card readers stay full resolution',()=>{
  const {root,find}=documentOf('<button class="card-image"><img src="/card-image/89631139?locale=zh-CN&style=OCG_TCG&width=352"></button><div class="native-inspector-art"><img src="/card-image/38517737"></div>'),
    settings={card_language:'ja-JP',card_style:'RUSH_DUEL',video_card:false};
  applyNativeCardResources(root,settings,{});
  assert.equal(find('.card-image').querySelector('img').getAttribute('src'),'/card-image/89631139?locale=ja-JP&style=RUSH_DUEL&width=352');
  assert.equal(find('.native-inspector-art').querySelector('img').getAttribute('src'),'/card-image/38517737?locale=ja-JP&style=RUSH_DUEL');
  let changes=0;const thumbnail=find('.card-image').querySelector('img'),set=thumbnail.setAttribute.bind(thumbnail);
  thumbnail.setAttribute=(name,value)=>{if(name==='src')changes++;set(name,value);};
  applyNativeCardResources(root,settings,{});
  assert.equal(changes,0,'reapplying the same settings must not restart the thumbnail request');
});

test('disabling local expansions suppresses imported backgrounds and retains server resources',()=>{
  const resources={backgrounds:[{id:'installed',image:'/assets/background.png'}]};
  assert.equal(chooseNativeBackground({background:'custom',expansions:false},resources,'data:image/png;base64,local'),'');
  assert.equal(chooseNativeBackground({background:'custom',expansions:true},resources,'data:image/png;base64,local'),'data:image/png;base64,local');
  assert.equal(chooseNativeBackground({background:'installed',expansions:false},resources,''),'/assets/background.png');
});

test('the first card source matches resource preferences without a second image request',()=>{
  const revision='a'.repeat(64),settings={card_language:'ja-JP',card_style:'RUSH_DUEL',video_card:false};
  configureResourceCache({revision,assets:{}},{cardLanguage:settings.card_language,cardStyle:settings.card_style});
  try {
    const source=cardImageURL(89631139,{width:352}),{root,find}=documentOf(`<button class="card-image"><img src="${source}"></button>`);
    const image=find('img'),set=image.setAttribute.bind(image);let changes=0;
    image.setAttribute=(name,value)=>{if(name==='src')changes++;set(name,value);};
    applyNativeCardResources(root,settings);applyNativeCardResources(root,settings);
    assert.equal(image.getAttribute('src'),source);assert.equal(changes,0);
  }finally{configureResourceCache(null,{cardLanguage:null,cardStyle:null});}
});

test('resource preferences retain a matching content version and replace it when the card variant changes',()=>{
  const revision='a'.repeat(64),sha='b'.repeat(64),settings={card_language:'zh-CN',card_style:'OCG_TCG',video_card:false};
  configureResourceCache({revision,assets:{}});
  try {
    const source=`/card-image/89631139?locale=zh-CN&style=OCG_TCG&width=352&v=${sha}&other=kept`,{root,find}=documentOf(`<button class="card-image"><img src="${source}"></button>`);
    applyNativeCardResources(root,settings);assert.equal(find('img').getAttribute('src'),source);
    applyNativeCardResources(root,{...settings,card_language:'ja-JP'});
    const query=new URL(find('img').getAttribute('src'),'https://local.invalid').searchParams;
    assert.equal(query.get('locale'),'ja-JP');assert.equal(query.get('width'),'352');assert.equal(query.get('other'),'kept');
    assert.equal(query.has('v'),false);assert.equal(query.get('rv'),revision);
  }finally{configureResourceCache(null,{cardLanguage:null,cardStyle:null});}
});
