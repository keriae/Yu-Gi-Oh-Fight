/** Full stylesheet cascade and viewport geometry for the live battle HUD. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url));

test('battle HUD stays clear and zone dialogs remain transparent in all fullscreen densities and themes',{timeout:30000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-duel-hud-css-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      sheets=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>match[1]),
      css=sheets.map(name=>fs.readFileSync(path.join(directory,name),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      controls=fs.readFileSync(path.join(directory,'duel-controls.js'),'utf8').replace(/^import .*;\s*$/m,'').replaceAll('export function ','function '),
      frameLoop=fs.readFileSync(path.join(directory,'client-frame-loop.js'),'utf8').replaceAll('export function ','function '),
      clock=fs.readFileSync(path.join(directory,'duel-clock.js'),'utf8').replace(/^import .*;\s*$/m,'').replaceAll('export function ','function '),
      fixture=path.join(temporary,'hud.html');
    fs.writeFileSync(fixture,`<!doctype html><html data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head><body>
<div id="app"><div class="client-stage in-duel" id="client-stage" data-page="duel"><main id="page"><div class="native-duel">
<div id="duel-scene" class="native-duel-scene"><span class="native-scene-fps">60 FPS</span></div>
<div class="native-duel-hud"><div class="native-lp near"><div class="avatar portrait"><img alt="玩家 A"></div><div><strong>玩家 A</strong><span><small>LP</small><b>8000</b></span></div></div><div class="native-lp far"><div class="avatar portrait"><img alt="玩家 B"></div><div><strong>玩家 B</strong><span><small>LP</small><b>8000</b></span></div></div></div>
<aside class="native-card-info" id="native-card-info"><h3>融合怪兽 · 完整效果阅读</h3><div class="native-card-stats"><img alt="卡片"><span>ATK 3000<br>DEF 2500</span></div><p></p></aside><div id="native-duel-clock" hidden></div><div id="hud-controls"></div>
</div></main></div></div>
<div id="modal-root"><div class="modal-backdrop native-zone-backdrop"><section class="modal wide native-zone-dialog"><header class="modal-header"><h2>墓地 · 2 张</h2><button class="icon-button">×</button></header><div class="modal-content"><div class="card-grid"><button class="card-image"><img alt="卡片"></button><button class="card-image"><img alt="卡片"></button></div></div></section></div></div>
<pre id="hud-result"></pre><script>window.onerror=message=>{document.querySelector('#hud-result').textContent=JSON.stringify([{error:String(message)}]);};</script><script>window.addEventListener('load',()=>{
${controls}\n${frameLoop}\n(function(){${clock}\nwindow.mountDuelClock=mountDuelClock;})();
const stage=document.querySelector('#client-stage'),duel=document.querySelector('.native-duel'),host=document.querySelector('#duel-scene'),reader=document.querySelector('#native-card-info'),fps=document.querySelector('.native-scene-fps'),clockHost=document.querySelector('#native-duel-clock'),root=document.querySelector('#modal-root'),results=[];
const rect=element=>{const bounds=element.getBoundingClientRect(),base=stage.getBoundingClientRect();return {left:bounds.left-base.left,top:bounds.top-base.top,right:bounds.right-base.left,bottom:bounds.bottom-base.top,width:bounds.width,height:bounds.height};};
const material=element=>{const style=getComputedStyle(element);return {background:style.backgroundColor,image:style.backgroundImage,backdrop:style.backdropFilter,shadow:style.boxShadow,border:style.borderTopWidth};};
const timerMetrics=node=>{const digit=node.querySelector('[data-duel-clock-seconds]'),face=node.querySelector('.native-duel-clock-face'),range=document.createRange();range.selectNodeContents(digit);const glyph=range.getBoundingClientRect(),base=stage.getBoundingClientRect();return {bounds:rect(node),digit:rect(digit),face:rect(face),glyph:{left:glyph.left-base.left,top:glyph.top-base.top,width:glyph.width,height:glyph.height},value:digit.textContent,urgent:node.dataset.urgent,color:getComputedStyle(digit).color,labelDisplay:getComputedStyle(face.querySelector('small')).display,ringDisplay:getComputedStyle(node.querySelector('.native-duel-clock-ring')).display};};
reader.querySelector('p').textContent=Array(120).fill('①：从卡组选择一张卡加入手牌。②：以场上一只怪兽为对象发动，选择融合素材后确认。').join(String.fromCharCode(10));
document.querySelector('#hud-controls').innerHTML=renderNativeDuelControls();
for(const theme of ['classic','light'])for(const width of [1280,1920,2560]) {
  const height=width*9/16;
  document.documentElement.dataset.theme=theme;stage.dataset.density=width<1600?'compact':width>=2400?'large':'normal';
  stage.style.setProperty('--cw',width+'px');stage.style.setProperty('--ch',height+'px');stage.style.setProperty('--stage-scale','1');root.style.setProperty('--dialog-scale','1');
  // These are shipping scene projections of the timer inscription center at
  // the actual 16:9 viewport, including the classic camera's wider field.
  const binding=bindNativeDuelControls(duel),near=duel.querySelector('.native-lp.near'),far=duel.querySelector('.native-lp.far'),anchor=theme==='classic'?{normalizedX:.14013,normalizedY:.55842}:{normalizedX:.21209,normalizedY:.57305},initialAnchor={...anchor},
    state={id:'css-'+theme+'-'+width,mode:'match',status:'playing',players:[{id:'A'},{id:'B'}],clock:{enabled:true,version:1,sampled_at:1,limit_seconds:300,remaining_ms:{A:300000,B:9000},active_player:'A'}},
    mounted=mountDuelClock(clockHost,{state,selfId:'A',document,single:true,position:()=>anchor,now:()=>0,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}}),
    visible=()=>[...clockHost.querySelectorAll('[data-duel-clock-player]')].filter(node=>!node.hidden),timerA=visible()[0],aRect=rect(timerA),
    modal=root.querySelector('.native-zone-dialog'),backdrop=root.querySelector('.native-zone-backdrop'),card=modal.querySelector('.card-image');
  const result={theme,width,height,initialAnchor,stage:rect(stage),host:rect(host),reader:{...rect(reader),scrollHeight:reader.scrollHeight,clientHeight:reader.clientHeight,overflow:getComputedStyle(reader).overflowY},fps:{...rect(fps),...material(fps),padding:getComputedStyle(fps).padding,pointer:getComputedStyle(fps).pointerEvents},near:rect(near),far:rect(far),avatars:[...duel.querySelectorAll('.native-lp .avatar')].map(rect),nestedClocks:duel.querySelectorAll('.native-lp [role="timer"]').length,clock:{single:clockHost.dataset.single,count:visible().length,player:timerA.dataset.duelClockPlayer,center:{x:(aRect.left+aRect.right)/2,y:(aRect.top+aRect.bottom)/2},face:material(timerA.querySelector('.native-duel-clock-face')),metrics:timerMetrics(timerA)},zone:{...material(modal),overlay:material(backdrop),heading:getComputedStyle(modal.querySelector('h2')).color,card:{...rect(card),...material(card),fit:getComputedStyle(card.querySelector('img')).objectFit}}};
  anchor.normalizedX=.61;anchor.normalizedY=.42;
  mounted.update({...state,clock:{...state.clock,version:2,sampled_at:2,active_player:'B'}});
  const timerB=visible()[0],bRect=rect(timerB);result.clock.next={count:visible().length,player:timerB.dataset.duelClockPlayer,center:{x:(bRect.left+bRect.right)/2,y:(bRect.top+bRect.bottom)/2},metrics:timerMetrics(timerB)};
  mounted.dispose();result.clock.releasedAnchor=duel.style.getPropertyValue('--duel-field-timer-y');results.push(result);binding.dispose();
}
document.querySelector('#hud-result').textContent=JSON.stringify(results);
},{once:true});</script></body></html>`);
    const output=await dumpChromiumDOM(fixture,{resultId:'hud-result',windowSize:'2560,1440',signal:t.signal}),
      results=JSON.parse(output.match(/<pre id="hud-result">(.*?)<\/pre>/s)[1]),
      transparent='rgba(0, 0, 0, 0)',close=(actual,expected,message)=>assert.ok(Math.abs(actual-expected)<.15,message+`: ${actual} ≠ ${expected}`);
    assert.equal(results[0].error,undefined,results[0].error);assert.equal(results.length,6);
    for(const result of results) {
      const context=`${result.theme}/${result.width}`,scale=result.height/1080;
      close(result.stage.width,result.width,context+': actual stage width');close(result.host.height,result.height,context+': fullscreen scene height');
      assert.equal(result.fps.background,transparent,context+': FPS has no plate');assert.equal(result.fps.image,'none');assert.equal(result.fps.backdrop,'none');assert.equal(result.fps.shadow,'none');assert.equal(result.fps.border,'0px');assert.equal(result.fps.padding,'0px');assert.equal(result.fps.pointer,'none');
      assert.ok(result.reader.scrollHeight>result.reader.clientHeight,context+': exercise the reader at its maximum height');assert.equal(result.reader.overflow,'auto');
      assert.ok(result.reader.bottom+12<=result.fps.top,context+': the fully expanded card reader never overlaps FPS');
      assert.ok(result.fps.bottom+4<=result.near.top,context+': FPS stays above the player portrait');
      assert.ok(result.near.left>=0 && result.near.left<=20,context+': near portrait stays against the left edge');
      assert.ok(result.width-result.far.right>=0 && result.width-result.far.right<=20,context+': far portrait stays against the right edge');
      for(const avatar of result.avatars){close(avatar.width,84*scale,context+': preserve native portrait width');close(avatar.height,84*scale,context+': preserve native portrait height');}
      assert.equal(result.nestedClocks,0,context+': timing never changes the portrait');
      assert.equal(result.clock.single,'true');assert.equal(result.clock.count,1);assert.equal(result.clock.player,'A');
      close(result.clock.center.x,result.width*result.initialAnchor.normalizedX,context+': timer follows projected x');close(result.clock.center.y,result.height*result.initialAnchor.normalizedY,context+': timer follows projected y');
      assert.ok(result.reader.bottom+4*scale<=result.clock.metrics.bounds.top,context+': the expanded reader leaves the real timer dial clear');
      assert.equal(result.clock.releasedAnchor,'',context+': disposal restores the reader layout');
      assert.equal(result.clock.face.background,transparent);assert.equal(result.clock.face.shadow,'none');assert.equal(result.clock.face.border,'0px');
      assert.equal(result.clock.next.count,1);assert.equal(result.clock.next.player,'B');
      close(result.clock.next.center.x,result.width*.61,context+': responder timer follows updated projection x');close(result.clock.next.center.y,result.height*.42,context+': responder timer follows updated projection y');
      for(const [player,metrics] of [['A',result.clock.metrics],['B',result.clock.next.metrics]]) {
        const {bounds,digit,face,glyph}=metrics,separate=(a,b)=>a.right<=b.left+.02 || b.right<=a.left+.02 || a.bottom<=b.top+.02 || b.bottom<=a.top+.02;
        assert.ok(bounds.left>=0 && bounds.top>=0 && bounds.right<=result.width+.02 && bounds.bottom<=result.height+.02,context+': projected timer stays inside the battlefield');
        assert.ok(separate(bounds,result.near) && separate(bounds,result.far),context+': timer never overlaps either LP plate');
        close(glyph.left+glyph.width/2,face.left+face.width/2,context+': centered numeral glyphs');close(digit.left+digit.width/2,face.left+face.width/2,context+': centered numeral box');
        close(digit.top+digit.height/2,face.top+face.height/2,context+': the number centers inside the field dial');
        assert.ok(glyph.top>=face.top-.1 && glyph.top+glyph.height<=face.bottom+.1,context+': numeral stays inside clock face');
        assert.ok(glyph.left>=face.left-.1 && glyph.left+glyph.width<=face.right+.1,context+': numeral width stays inside clock face '+JSON.stringify({glyph,face}));
        assert.equal(metrics.labelDisplay,'none',context+': the field dial leaves operation status to its independent HUD');
        assert.equal(metrics.ringDisplay,'none',context+': the projected field timer shows only its number');
        assert.equal(metrics.color,player==='B'?'rgb(139, 79, 29)':result.theme==='light'?'rgb(107, 84, 53)':'rgb(38, 62, 80)',context+': dark numerals remain readable on the dial including urgency');
        assert.equal(metrics.value,player==='A'?'300':'9');assert.equal(metrics.urgent,player==='A'?'false':'true');
      }
      assert.equal(result.zone.background,'rgba(19, 29, 43, 0.28)',context+': zone material survives global dialog themes');assert.equal(result.zone.image,'none');assert.equal(result.zone.backdrop,'none');assert.equal(result.zone.overlay.backdrop,'none');assert.equal(result.zone.overlay.background,transparent);assert.equal(result.zone.overlay.image,'none');assert.equal(result.zone.overlay.shadow,'none');assert.equal(result.zone.overlay.border,'0px');assert.equal(result.zone.shadow,'none');
      assert.equal(result.zone.heading,'rgb(244, 236, 217)',context+': light global headings cannot replace zone captions');
      assert.equal(result.zone.card.background,transparent);assert.equal(result.zone.card.image,'none');assert.equal(result.zone.card.shadow,'none');assert.equal(result.zone.card.border,'0px');assert.equal(result.zone.card.fit,'contain');close(result.zone.card.width,98,context+': pile card width');close(result.zone.card.height,142,context+': pile card height');
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
