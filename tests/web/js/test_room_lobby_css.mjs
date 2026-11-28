/** Room seats, invitations and long names remain usable in the native canvas. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';
import {harness} from './helpers/client-harness.mjs';
import {renderRoomDirectory,renderCustomRoom} from '../../../clients/web/room-lobby.js';

test('custom room directory and waiting seats fit both themes and native canvas densities', {timeout:30000}, async t=>{
  const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url));
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-room-layout-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8');
    const css=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>fs.readFileSync(path.join(directory,match[1]),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n');
    const room={id:'ABCDEFG234',code:'ABCDEFG234',name:'与好友的自定义决斗房间',status:'waiting',host_id:'A',my_role:'player',my_deck_id:'blue',allow_spectators:true,visibility:'private',
      settings:{lp:12000,master_rule:5,starting_hand:5,draw_count:1},players:[{id:'A',name:'带有很长名称的决斗者 A',deck_name:'青眼白龙与多种融合展开',ready:true},{id:'B',name:'另一位名字较长的决斗者 B',deck_name:'黑魔术师',ready:true}],spectators:[{id:'C',name:'好友观众一'},{id:'D',name:'好友观众二'}]};
    const client=harness();client.S.route='rooms';client.S.duel=null;client.S.decks=[{id:'blue',name:'青眼白龙',main:[1],extra:[],side:[]}];client.S.selectedDeck='blue';client.S.battleMode='match';
    const contents={rooms:renderRoomDirectory({items:Array.from({length:4},(_,index)=>({...room,id:room.id+index,code:room.id+index,name:room.name+index})),activeRoomId:room.id,invitations:[{id:'invite-A',room_name:'好友邀请一场对战',code:room.id,role:'player',inviter:{name:'另一位决斗者',username:'unique_player'}}],decks:client.S.decks}),
      room:renderCustomRoom(room,{userId:'A',decks:[{id:'blue',name:'青眼白龙与多种融合展开'}],inviteUsername:'unique_player'}),battle:client.context.battleSetupPage(),modes:client.context.modesPage()};
    const shell=client.context.shell('');
    const results=await Promise.all([[1280,720,'compact',1280,720,1],[1920,1080,'normal',1920,1080,1],[2560,1600,'large',2560,1600,1],[720,1100,'compact',1280,1955.5556,.5625]].map(async([width,height,density,canvasWidth,canvasHeight,scale])=>{
      const fixture=path.join(temporary,`rooms-${density}-${width}-${height}.html`);
      fs.writeFileSync(fixture,`<!doctype html><html><head><meta charset="utf-8"><style>${css}*,*::before,*::after{transition:none!important;animation:none!important}</style></head><body><div class="client-stage" id="client-stage" data-density="${density}"></div><pre id="room-layout-result"></pre><script>
const results=[],stage=document.querySelector('#client-stage'),contents=${JSON.stringify(contents)},shell=${JSON.stringify(shell)};
stage.style.setProperty('--cw','${canvasWidth}px');stage.style.setProperty('--ch','${canvasHeight}px');stage.style.setProperty('--stage-scale','${scale}');
const rect=node=>{const b=node.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height};};
try {for(const theme of ['classic','light'])for(const route of ['rooms','room','battle','modes']) {
document.documentElement.dataset.theme=theme;stage.dataset.page=route;
const template=document.createElement('template');template.innerHTML=shell;stage.innerHTML=template.content.firstElementChild.innerHTML;const page=stage.querySelector('#page');page.innerHTML=contents[route];
const controls=[...page.querySelectorAll('button,input,select')].map(node=>({tag:node.tagName,...rect(node)}));
const panels=[...page.querySelectorAll('.room-seat,.room-invitations,.room-directory-card')].map(node=>({bounds:rect(node),scrollWidth:node.scrollWidth,clientWidth:node.clientWidth}));
const heading=page.querySelector('.page-heading'),code=heading?.querySelector('.room-code'),codeStyle=code?getComputedStyle(code):null;
const back=page.querySelector('.battle-back,.mode-back,.room-mode-back');const range=back?document.createRange():null;if(range)range.selectNodeContents(back);
const tabs=[...page.querySelectorAll('[data-battle-tab]')].map(node=>({mode:node.dataset.battleTab,...rect(node)}));
const notices=[...stage.querySelectorAll('.top-actions button')].map(rect);const nav=stage.querySelector('.nav');
results.push({theme,route,density:'${density}',viewport:'${width}x${height}',page:rect(page),scrollWidth:page.scrollWidth,clientWidth:page.clientWidth,controls,panels,heading:heading?rect(heading):null,back:back?{...rect(back),text:rect(range)}:null,tabs,notices,nav:nav?rect(nav):null,code:code?{...rect(code),display:codeStyle.display,visibility:codeStyle.visibility,opacity:codeStyle.opacity}:null});
}}catch(error){results.push({error:String(error.message || error)});}document.querySelector('#room-layout-result').textContent=JSON.stringify(results);
</script></body></html>`);
      const output=await dumpChromiumDOM(fixture,{resultId:'room-layout-result',windowSize:`${width},${height}`,timeout:20000,signal:t.signal});
      return JSON.parse(output.match(/<pre id="room-layout-result">(.*?)<\/pre>/s)[1]);
    }));
    for(const result of results.flat()) {
      const label=`${result.theme} ${result.route} ${result.density} ${result.viewport}`;
      assert.equal(result.error,undefined,result.error);
      assert.ok(result.scrollWidth<=result.clientWidth+1,label+': page does not overflow horizontally '+JSON.stringify({scroll:result.scrollWidth,width:result.clientWidth,controls:result.controls,page:result.page}));
      assert.ok(result.controls.length>=5,label+': real room controls measured');
      for(const control of result.controls) {
        assert.ok(control.width>30 && control.height>22,label+': room controls have usable hit areas');
        assert.ok(control.x>=result.page.x-1 && control.x+control.width<=result.page.x+result.page.width+1,label+': controls stay in the room page');
      }
      for(const panel of result.panels)assert.ok(panel.scrollWidth<=panel.clientWidth+1,label+': long names stay inside room panels');
      if(result.route!=='modes') {assert.equal(result.tabs.length,5,label+': all preparation modes are present');assert.equal(result.tabs[4].mode,'custom');}
      if(result.back){const b=result.back,t=b.text;assert.ok(t.x>=b.x-1 && t.x+t.width<=b.x+b.width+1,label+': back label stays inside its painted button');assert.ok(t.y>=b.y-1 && t.y+t.height<=b.y+b.height+1,label+': back label fits vertically');}
      for(let i=1;i<result.notices.length;i++)assert.ok(result.notices[i].x>=result.notices[i-1].x+result.notices[i-1].width-1,label+': header utilities do not overlap');
      assert.ok(result.notices[0].x>=result.nav.x+result.nav.width-1,label+': header utilities do not overlap navigation');
      if(result.route==='room') {
        assert.ok(result.code.width>30 && result.code.height>10,label+': room invitation code has visible bounds');
        assert.notEqual(result.code.display,'none',label+': room invitation code is displayed');
        assert.notEqual(result.code.visibility,'hidden',label+': room invitation code is visible');
        assert.notEqual(result.code.opacity,'0',label+': room invitation code is opaque');
        assert.ok(result.code.y>=result.page.y-1,label+': room invitation code is inside page clipping');
        assert.ok(result.code.y>=result.heading.y-1 && result.code.y+result.code.height<=result.heading.y+result.heading.height+1,label+': heading contains invitation code');
        assert.ok(result.heading.y+result.heading.height<=result.panels[0].bounds.y+1,label+': heading stays above player seats');
      }
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
