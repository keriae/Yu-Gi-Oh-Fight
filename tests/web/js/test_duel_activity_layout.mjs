import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {harness,humanDuel} from './helpers/client-harness.mjs';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

test('the real duel HUD puts actor and phase on one line with matching instruction backgrounds in both themes',{timeout:30000},async t=>{
  const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url)),temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-activity-layout-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      css=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>fs.readFileSync(path.join(directory,match[1]),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      h=harness(),states=[];
    humanDuel(h,{kind:10,actions:[]});Object.assign(h.S.duel,{turn:3,phase:'主要阶段 1'});
    for(const opponent of [false,true]) {
      h.S.duel.prompt.player=opponent?'ai-A':'A';
      states.push({opponent,markup:h.context.renderDuelTurn()});
    }
    const card={code:48800175,player:0,location:2,sequence:2};
    Object.assign(h.S.duel.prompt,{player:'A',actions:[{id:'set-left',kind:'set_spell',card},{id:'activate-left',kind:'activate',card}]});
    h.S.contextRef={...card,zone:'hand'};h.S.contextActions=['set-left','activate-left'];h.S.actionOpen=true;
    const frameLoop=fs.readFileSync(path.join(directory,'client-frame-loop.js'),'utf8').replaceAll('export function ','function '),
      clock=fs.readFileSync(path.join(directory,'duel-clock.js'),'utf8').replace(/^import .*;\s*$/m,'').replaceAll('export function ','function '),
      ui=fs.readFileSync(path.join(directory,'duel-ui.js'),'utf8').replace(/^export /gm,''),
      fixture=path.join(temporary,'activity.html');
    fs.writeFileSync(fixture,`<!doctype html><html><head><style>${css}</style></head><body><div class="client-stage in-duel">${h.context.duelPage()}</div><pre id="activity-result"></pre><script>
${frameLoop}\n(function(){${clock}\nwindow.mountDuelClock=mountDuelClock;})();\n(function(){${ui}\nwindow.layoutDuelPopup=layoutDuelPopup;})();
window.addEventListener('load',()=>{try {
 const stage=document.querySelector('.client-stage'),duel=document.querySelector('.native-duel'),clockHost=document.querySelector('#native-duel-clock'),results=[],rect=node=>{const r=node.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
 document.querySelector('#native-prompt-hint').textContent='点击卡片选择操作';document.querySelector('#native-prompt-hint').hidden=false;
 document.querySelector('#native-card-info').innerHTML='<p>卡片详情与效果说明</p>'.repeat(100);
 for(const theme of ['classic','light'])for(const width of [1280,1920,2560])for(const entry of ${JSON.stringify(states)}) {
  const height=width*9/16;document.documentElement.dataset.theme=theme;stage.dataset.density=width<1600?'compact':width>=2400?'large':'normal';stage.style.setProperty('--cw',width+'px');stage.style.setProperty('--ch',height+'px');stage.style.setProperty('--stage-scale','1');document.querySelector('.native-turn').outerHTML=entry.markup;
  const actor=entry.opponent?'B':'A',anchor=theme==='classic'?{normalizedX:.14013,normalizedY:.55842}:{normalizedX:.21209,normalizedY:.57305},mounted=mountDuelClock(clockHost,{state:{id:theme+width+actor,status:'playing',prompt:{player:actor},players:[{id:'A'},{id:'B'}],clock:{enabled:true,limit_seconds:300,remaining_ms:{A:299000,B:250000},active_player:actor}},selfId:'A',single:true,position:()=>anchor,now:()=>0,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}}),status=document.querySelector('#native-duel-operation-status');
  const panel=document.querySelector('#action-panel');panel.hidden=false;panel.dataset.mode='context';
  layoutDuelPopup(panel,document.querySelector('#duel-scene'),{mode:'context',contextRef:${JSON.stringify(h.S.contextRef)},prompt:${JSON.stringify(h.S.duel.prompt)},anchor:{anchorX:width*.55,anchorY:height*.65,bounds:{left:width*.52,right:width*.58,top:height*.55,bottom:height*.75}}});
  const buttons=[...panel.querySelectorAll('.native-card-command')].map(rect),gapPoint={x:(buttons[0].right+buttons[1].left)/2,y:(buttons[0].top+buttons[0].bottom)/2},gapHit=document.elementFromPoint(gapPoint.x,gapPoint.y);
  const header=document.querySelector('.native-turn'),hint=document.querySelector('#native-prompt-hint');
  results.push({theme,width,opponent:entry.opponent,owned:['#native-duel-clock','#native-prompt-hint','#native-card-info','#action-panel','#duel-result'].every(selector=>duel.contains(document.querySelector(selector))),commands:{direction:getComputedStyle(panel.querySelector('.native-card-commands')).flexDirection,pointer:getComputedStyle(panel).pointerEvents,background:getComputedStyle(panel).backgroundColor,buttons,gapPassesToField:!!gapHit?.closest('#duel-scene')},stage:rect(stage),phase:rect(document.querySelector('.native-turn-phase')),header:rect(header),headerBackground:getComputedStyle(header).backgroundColor,headerColor:getComputedStyle(header).color,status:rect(status),text:status.textContent,display:getComputedStyle(status).display,visibility:getComputedStyle(status).visibility,hint:rect(hint),hintBackground:getComputedStyle(hint).backgroundColor,hintColor:getComputedStyle(hint).color,timer:rect(clockHost.querySelector('.native-duel-clock:not([hidden])')),reader:rect(document.querySelector('#native-card-info')),near:rect(document.querySelector('.native-lp.near')),far:rect(document.querySelector('.native-lp.far'))});mounted.dispose();
 }
 document.querySelector('#activity-result').textContent=JSON.stringify(results);
 }catch(error){document.querySelector('#activity-result').textContent=JSON.stringify([{error:String(error.stack || error)}]);}
},{once:true});</script></body></html>`);
    const output=await dumpChromiumDOM(fixture,{resultId:'activity-result',windowSize:'2560,1440',signal:t.signal}),results=JSON.parse(output.match(/<pre id="activity-result">(.*?)<\/pre>/s)[1]);
    assert.equal(results[0].error,undefined,results[0].error);assert.equal(results.length,12);
    const separate=(a,b)=>a.right<=b.left+.1||b.right<=a.left+.1||a.bottom<=b.top+.1||b.bottom<=a.top+.1;
    for(const r of results) {
      const context=`${r.theme}/${r.width}/${r.opponent}`;
      assert.equal(r.owned,true,context+': the shipping duel markup keeps overlays inside their scene and theme wrapper');
      assert.equal(r.commands.direction,'row',context+': restore the original horizontal command icons');
      assert.equal(r.commands.pointer,'none',context+': the command panel cannot intercept clicks between cards');
      assert.equal(r.commands.background,'rgba(0, 0, 0, 0)',context+': commands have no rectangular popup backing');
      assert.ok(r.commands.buttons[0].right<r.commands.buttons[1].left,context+': command icons remain separate');
      assert.equal(r.commands.gapPassesToField,true,context+': empty command space lets a click reach the field');
      assert.equal(r.text,r.opponent?'对手正在思考':'我方正在操作');assert.notEqual(r.display,'none');assert.equal(r.visibility,'visible');
      assert.ok(r.status.height>0 && r.status.left>=r.header.left && r.status.right<=r.header.right && r.status.top>=r.header.top && r.status.bottom<=r.header.bottom,context+': the actor is visible inside the real HUD');
      assert.ok(Math.abs((r.phase.top+r.phase.bottom-r.status.top-r.status.bottom)/2)<.1,context+': phase and actor occupy the same line');
      assert.ok(r.phase.right<r.status.left,context+': actor follows the phase horizontally');
      assert.equal(r.hintBackground,r.headerBackground,context+': both top messages use the same translucent background');
      assert.equal(r.hintColor,r.headerColor,context+': instruction text remains as readable as the turn label');
      assert.ok(separate(r.phase,r.status) && separate(r.header,r.hint),context+': phase, actor and prompt remain readable');
      assert.ok(separate(r.header,r.reader) && separate(r.header,r.near) && separate(r.header,r.far),context+': the top does not cover portraits or the card reader');
      assert.ok(separate(r.timer,r.header) && separate(r.timer,r.reader),context+': the timer remains in its field dial');
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
