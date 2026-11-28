/** Measure the complete social screen with the production stylesheet cascade. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';
import {renderFriendsPanel} from '../../../clients/web/friends-panel.js';

const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url));
const friend={id:'B',username:'a_username_with_32_letters_abcdef',display_name:'很长很长很长的好友显示名称',online:true,unread_count:9,last_message:{id:20,sender_id:'B',text:'很长的聊天消息'.repeat(30),created_at:1700000000}};
const snapshot={
  items:[friend,...Array.from({length:34},(_,index)=>({...friend,id:'friend-'+index,display_name:'同行好友 '+index,online:index<8,unread_count:index%3}))],
  requests:{incoming:[{id:'request',user:friend,created_at:1}],outgoing:[{id:'outgoing',user:friend,created_at:1}]},
};
const state={selectedId:'B',tab:'friends',hasMore:{B:true},drafts:{B:'写了一半的消息'},messages:{B:Array.from({length:12},(_,index)=>({id:index+1,sender_id:index%2?'A':'B',text:'连着的长消息'.repeat(35)+'\n换行后继续聊天',created_at:1700000000+index}))}};

test('parchment social screen keeps lists and history scrolling while the composer remains visible',{timeout:60000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-friends-layout-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8');
    const sheets=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>match[1]);
    const css=sheets.map(file=>fs.readFileSync(path.join(directory,file),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n');
    const content=renderFriendsPanel(snapshot,{id:'A',username:'my_username_for_friends'},state);
    for(const [width,height,cw,ch,scale,density] of [[1280,600,1280,600,1,'compact'],[1280,720,1280,720,1,'compact'],[1920,1080,1920,1080,1,'normal'],[2560,1600,2560,1600,1,'large'],[720,1100,1280,1955.5556,.5625,'compact']]) {
      const fixture=path.join(temporary,`friends-${width}-${height}.html`);
      fs.writeFileSync(fixture,`<!doctype html><html><head><meta charset="utf-8"><style>${css}
*,*::before,*::after{animation:none!important;transition:none!important}
</style></head><body><div class="client-stage" id="stage" data-page="friends" data-density="${density}" style="--cw:${cw}px;--ch:${ch}px;--stage-scale:${scale}"><main id="page"><div id="friends-panel-host">${content}</div></main></div><pre id="friends-layout-result"></pre><script>
const result=[],rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,top:r.top,bottom:r.bottom,right:r.right};};
for(const theme of ['classic','light']) {
 document.documentElement.dataset.theme=theme;
 for(const tab of ['friends','requests','add']) {
  const page=document.querySelector('#page'),workspace=document.querySelector('.friends-workspace');page.scrollTop=0;workspace.scrollTop=0;
  document.querySelector('.friends-page').dataset.friendsTab=tab;
  document.querySelectorAll('[data-friends-view]').forEach(node=>node.hidden=node.dataset.friendsView!==tab);
  document.querySelectorAll('.friends-tab').forEach(node=>node.setAttribute('aria-selected',String(node.dataset.friendsTab===tab)));
  const pageBounds=rect(page),panel=document.querySelector('[data-friends-view="'+tab+'"]'),list=document.querySelector('[data-friends-list]');
  if(${width}<=850)workspace.scrollTop=workspace.scrollHeight;
  const controls=[...page.querySelectorAll('button,input,textarea,summary')].filter(node=>{const r=node.getBoundingClientRect();return r.width>0&&r.height>0;}).map(rect);
  let removeMenu=null;
  if(tab==='friends') {
   const details=document.querySelector('.friends-more'),button=document.querySelector('[data-friend-remove]');details.open=true;
   const bounds=rect(button),hit=document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
   removeMenu={menu:rect(details.querySelector('.friends-more-menu')),button:bounds,visible:hit?.closest('[data-friend-remove]')===button};details.open=false;
  }
  result.push({theme,tab,page:pageBounds,pageWidth:page.clientWidth,pageScrollWidth:page.scrollWidth,pageScrollHeight:page.scrollHeight,pageHeight:page.clientHeight,controls,panel:rect(panel),panelOverflow:panel.scrollWidth-panel.clientWidth,removeMenu,listHeight:list.clientHeight,listScrollHeight:list.scrollHeight,history:tab==='friends'?rect(document.querySelector('.friends-messages')):null,historyScroll:tab==='friends'?document.querySelector('.friends-messages').scrollHeight-document.querySelector('.friends-messages').clientHeight:0,send:tab==='friends'?rect(document.querySelector('[data-friend-send]')):null,compose:tab==='friends'?rect(document.querySelector('.friends-composer')):null,chatHeader:tab==='friends'?rect(document.querySelector('.friends-chat-heading')):null,visiblePanels:[...document.querySelectorAll('[data-friends-view]')].filter(node=>getComputedStyle(node).display!=='none').map(node=>node.dataset.friendsView)});
 }
}
document.querySelector('#friends-layout-result').textContent=JSON.stringify(result);
</script></body></html>`);
      const dom=await dumpChromiumDOM(fixture,{resultId:'friends-layout-result',windowSize:`${width},${height}`,signal:t.signal});
      const results=JSON.parse(dom.match(/<pre id="friends-layout-result">(.*?)<\/pre>/s)[1]);
      for(const value of results) {
        const label=`${value.theme} ${width}×${height} ${value.tab}`;
        assert.ok(value.pageScrollWidth<=value.pageWidth+1,label+': no horizontal page overflow');
        assert.ok(value.pageScrollHeight<=value.pageHeight+1,label+': the page keeps its own fixed screen');
        assert.ok(value.panelOverflow<=1,label+': panel fits its column; overflow='+value.panelOverflow);
        assert.ok(value.controls.length>=9,label+': visible social controls measured');
        for(const control of value.controls) {
          assert.ok(control.width>18 && control.height>18,label+': usable controls '+JSON.stringify(control));
          assert.ok(control.x>=value.page.x-1 && control.right<=value.page.right+1,label+': controls stay inside page width');
        }
        assert.ok(value.listScrollHeight>value.listHeight,label+': the long friend rail scrolls internally');
        assert.deepEqual(value.visiblePanels,[value.tab],label+': only the selected social panel is visible');
        if(value.tab==='friends') {
          assert.ok(value.send.y>=value.page.y-1 && value.send.bottom<=value.page.bottom+1,label+': send remains visible');
          assert.ok(value.compose.bottom<=value.page.bottom+1,label+': composer remains inside the screen');
          assert.ok(value.history.height>=90*scale,label+': message reading space remains useful');
          assert.ok(value.historyScroll>0,label+': long history scrolls internally');
          assert.ok(value.chatHeader.bottom<=value.history.top+1,label+': history does not overlap the conversation header');
          assert.ok(value.history.bottom<=value.compose.top+1,label+': history does not overlap the composer');
          assert.ok(value.removeMenu.visible,label+': opened delete menu paints above the history');
          assert.ok(value.removeMenu.button.width>=100*scale&&value.removeMenu.button.height>=32*scale,label+': delete action has a usable target');
          assert.ok(value.removeMenu.menu.x>=value.panel.x-1&&value.removeMenu.menu.right<=value.panel.right+1,label+': delete menu stays inside the conversation');
        }
      }
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
