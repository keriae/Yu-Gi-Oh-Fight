/** Measure the real homepage cascade, including short browser viewports. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';
import {renderLightHome} from '../../../clients/web/light-home.js';
import {renderHomeFriends} from '../../../clients/web/home-friends.js';
import {renderPlayerStats} from '../../../clients/web/player-progress.js';
import {icon} from '../../../clients/web/ui-icons.js';

const directory = fileURLToPath(new URL('../../../clients/web/', import.meta.url));

test('the populated handbook keeps its chapters separate and practice reachable at every density', {timeout:60000}, async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-home-alignment-'));
  try {
    const index = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');
    const rawCSS = [...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)]
      .map(match => fs.readFileSync(path.join(directory, match[1]), 'utf8')
        .replaceAll('/assets/', pathToFileURL(path.join(directory, 'assets')).href + '/')).join('\n');
    // Embed the real native PNGs so image decoding does not race local-file
    // requests against Chromium's virtual-time measurement deadline.
    const avatarFace = 'data:image/png;base64,' + fs.readFileSync(path.join(directory, 'assets/mac-appearance/avatar/1010001.png')).toString('base64');
    const avatarFrame = 'data:image/png;base64,' + fs.readFileSync(path.join(directory, 'assets/mac-appearance/frame/1030001.png')).toString('base64');
    const home = renderLightHome({esc:value=>String(value),icon,
      displayName:'与白龙同行的决斗者'.repeat(4),
      avatarHTML:`<div class="avatar portrait"><img src="${avatarFace}" alt="头像"><img class="portrait-frame" src="${avatarFrame}" alt="头像框"></div>`,
      statsHTML:renderPlayerStats({stats:{by_mode:{match:{duels:1234,wins:678,losses:456,draws:100}}}}),
      deck:{name:'青眼白龙',main:Array(40).fill(1),extra:Array(15).fill(2),side:[]},
      friendsHTML:renderHomeFriends({items:[],requests:{incoming:[],outgoing:[]}})});
    const many = renderHomeFriends({items:Array.from({length:24},(_,index)=>({id:`friend-${index}`,username:`friend_${index}`,display_name:index===0?'很长很长的好友名称'.repeat(4):`同行的决斗者 ${index + 1}`,online:index<8,unread_count:index<3?index+1:0,last_message:{id:24-index,text:'一起研究下一场决斗的卡组。'.repeat(8)}})),requests:{incoming:[{id:'new-request'}],outgoing:[]}});
    const characters=new Set([...home+many].map(character=>character.codePointAt(0)));
    const css=rawCSS.replace(/@font-face\s*\{[^{}]*\}/g,face=> {
      const ranges=face.match(/unicode-range:\s*([^;]+);/)?.[1];
      if(ranges && !ranges.split(',').some(range=> {
        const [start,end]=range.trim().replace(/^U\+/,'').split('-').map(value=>parseInt(value,16));
        return [...characters].some(point=>point>=start && point<=(end??start));
      }))return '';
      // Inline the real subsets used by the fixture. This keeps font decoding
      // deterministic under virtual time while testing the deployed glyphs.
      return face.replace(/url\("(file:[^"]+\.woff2)"\)/g,(match,source)=>
        `url("data:font/woff2;base64,${fs.readFileSync(fileURLToPath(source)).toString('base64')}")`);
    });
    const output = [];
    // Complete each browser's measurement and cleanup before starting the next.
    // Keep the authored-size edge cases and exercise the actual logical stage
    // dimensions used by common browser windows, including Retina scaling.
    const windows = [
      [1280,720,'compact'], [1280,600,'compact'], [1920,1080,'normal'],
      [2560,1600,'large'], [1280,1200,'compact'],
      [1366,768,'compact',1280.625,720], [1440,900,'compact',1280,800],
      [1280,600,'compact',1536,720], [1440,900,'large',2560,1600],
    ];
    for(const [width,height,density,logicalWidth=width,logicalHeight=height] of windows) {
      const scale = width/logicalWidth;
      const viewport = `${width}×${height} (${density}, stage ${logicalWidth}×${logicalHeight})`;
      const fixture = path.join(temporary, `${density}-${width}-${height}-${logicalWidth}.html`);
      fs.writeFileSync(fixture, `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><style>${css}
*,*::before,*::after{animation:none!important;transition:none!important}
</style></head><body><div class="client-stage" id="client-stage" data-page="home" data-density="${density}" style="--cw:${logicalWidth}px;--ch:${logicalHeight}px;--stage-scale:${scale}"><main id="page">${home}</main></div><pre id="home-alignment-result"></pre><script>
(async()=>{
await document.fonts.load('400 18px FightHomeRounded','与白龙同行的决斗者');
await document.fonts.ready;
await Promise.all([...document.querySelectorAll('.light-home-profile .avatar img')].map(image=>image.decode()));
const rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
const results=[];
for(const state of ['empty','many']) {
if(state==='many')document.querySelector('[data-home-friends]').outerHTML=${JSON.stringify(many).replaceAll('<', '\\u003c')};
const button=document.querySelector('.light-home-lesson-action'),text=button.querySelector('span'),arrow=button.querySelector('svg');
const range=document.createRange();range.selectNodeContents(text);
const handbook=document.querySelector('.light-home-handbook'),friends=document.querySelector('[data-home-friends]'),reader=friends.querySelector('.home-friends-reader'),tools=[...friends.querySelectorAll('.home-friends-tool')],all=friends.querySelector('.home-friends-all');
handbook.scrollTop=0;
const profile=document.querySelector('.light-home-profile'),avatar=profile.querySelector('.avatar'),name=profile.querySelector('h2'),stats=profile.querySelector('.player-stat-chips');
const face=avatar.querySelector('img:not(.portrait-frame)'),frame=avatar.querySelector('.portrait-frame');
const titleRange=document.createRange();titleRange.selectNodeContents(document.querySelector('.light-home-journey h1'));
const item={state,density:'${density}',viewport:'${viewport}',scale:${scale},button:rect(button),text:rect(range),arrow:rect(arrow),
  roundedFontLoaded:[...document.fonts].some(face=>face.family==='FightHomeRounded' && face.status==='loaded'),
  journey:rect(document.querySelector('.light-home-journey')),journeyCopy:rect(document.querySelector('.light-home-journey-copy')),journeyTitle:rect(titleRange),
  profile:rect(profile),avatar:rect(avatar),name:rect(name),stats:rect(stats),statItems:[...stats.children].map(rect),
  avatarFace:{...rect(face),loaded:face.complete && face.naturalWidth>0,position:getComputedStyle(face).position,zIndex:getComputedStyle(face).zIndex},
  avatarFrame:{...rect(frame),loaded:frame.complete && frame.naturalWidth>0,position:getComputedStyle(frame).position,zIndex:getComputedStyle(frame).zIndex},
  profileBackground:getComputedStyle(profile).backgroundColor,profileBackgroundImage:getComputedStyle(profile).backgroundImage,
  avatarBackground:getComputedStyle(avatar).backgroundColor,avatarBackgroundImage:getComputedStyle(avatar).backgroundImage,
  profileWidth:profile.clientWidth,profileScrollWidth:profile.scrollWidth,statsWidth:stats.clientWidth,statsScrollWidth:stats.scrollWidth,
  current:rect(document.querySelector('.light-home-current')),shortcuts:rect(document.querySelector('.light-home-shortcuts')),
  lessonHeadingCount:handbook.querySelectorAll('.light-home-lesson-heading').length,
  startingHandCount:handbook.querySelectorAll('.light-home-hand').length,
  align:getComputedStyle(button).alignItems,justify:getComputedStyle(button).justifyContent,
  friends:rect(friends),header:rect(friends.querySelector('.home-friends-heading')),
  reader:rect(reader),readerHeight:reader.clientHeight,readerScrollHeight:reader.scrollHeight,readerWidth:reader.clientWidth,readerScrollWidth:reader.scrollWidth,
  handbook:rect(handbook),handbookHeight:handbook.clientHeight,handbookScrollHeight:handbook.scrollHeight,tools:tools.map(rect),all:rect(all),
  rows:[...friends.querySelectorAll('.home-friend-row')].map(rect),
  empty:friends.querySelector('.home-friends-empty')?{direction:getComputedStyle(friends.querySelector('.home-friends-empty')).flexDirection,medal:rect(friends.querySelector('.home-friends-emblem')),copy:rect(friends.querySelector('.home-friends-empty > div')),titleSize:parseFloat(getComputedStyle(friends.querySelector('.home-friends-empty p')).fontSize)}:null};
reader.scrollTop=reader.scrollHeight;item.readerScrollTop=reader.scrollTop;
handbook.scrollTop=handbook.scrollHeight;item.allAfterScroll=rect(all);item.practiceAfterScroll=rect(button);
results.push(item);
}
document.querySelector('#home-alignment-result').textContent=JSON.stringify(results);
})().catch(error=>{document.querySelector('#home-alignment-result').textContent=JSON.stringify([{failure:String(error.stack || error)}]);});
</script></body></html>`);
      const dom = await dumpChromiumDOM(fixture,{resultId:'home-alignment-result',windowSize:`${width},${height}`,signal:t.signal,
        // Let asynchronous font loading settle before --dump-dom captures it.
        spawnBrowser:(browser,args,options)=>spawn(browser,['--virtual-time-budget=5000',...args],options)});
      output.push(...JSON.parse(dom.match(/<pre id="home-alignment-result">(.*?)<\/pre>/s)[1]));
    }
    for (const result of output) {
      assert.equal(result.failure,undefined,result.failure);
      const {button,text,arrow,current,shortcuts} = result, context = `${result.density} ${result.viewport} ${result.state}`;
      const fitsInside=(child,parent)=>child.x>=parent.x-1 && child.x+child.width<=parent.x+parent.width+1 && child.y>=parent.y-1 && child.y+child.height<=parent.y+parent.height+1;
      assert.ok(result.roundedFontLoaded,`${context}: layout measurements use the shipped homepage font`);
      assert.ok(fitsInside(result.journeyCopy,result.journey),`${context}: the complete journey copy fits within its artwork panel`);
      assert.ok(fitsInside(result.journeyTitle,result.journeyCopy),`${context}: the journey headline stays within its copy area`);
      assert.ok(result.avatar.width>0 && result.stats.height>0,`${context}: the real profile includes its avatar and match statistics`);
      assert.equal(result.profileBackground,'rgba(0, 0, 0, 0)',`${context}: identity details share the translucent handbook without a separate dark panel`);
      assert.equal(result.profileBackgroundImage,'none',`${context}: profile has no opaque background decoration`);
      assert.equal(result.avatarBackground,'rgba(0, 0, 0, 0)',`${context}: native appearance art has no added avatar backing`);
      assert.equal(result.avatarBackgroundImage,'none',`${context}: avatar has no added background decoration`);
      for(const image of [result.avatarFace,result.avatarFrame]) {
        assert.ok(image.loaded,`${context}: both the saved face and its frame are loaded`);
        assert.equal(image.position,'absolute',`${context}: native face and frame occupy the same avatar layer`);
        assert.ok(fitsInside(image,result.avatar),`${context}: appearance images stay within the native avatar bounds`);
      }
      assert.ok(Number(result.avatarFrame.zIndex)>(Number(result.avatarFace.zIndex)||0),`${context}: the native frame draws above the face`);
      assert.ok(result.avatarFrame.width>=result.avatarFace.width && result.avatarFrame.height>=result.avatarFace.height,`${context}: the frame surrounds the face art`);
      assert.ok(Math.abs(result.avatarFrame.x-result.avatar.x)<1 && Math.abs(result.avatarFrame.y-result.avatar.y)<1 && Math.abs(result.avatarFrame.width-result.avatar.width)<1 && Math.abs(result.avatarFrame.height-result.avatar.height)<1,`${context}: the frame aligns with the entire avatar`);
      for(const child of [result.avatar,result.name,result.stats])
        assert.ok(fitsInside(child,result.profile),`${context}: identity details remain within their profile chapter`);
      assert.ok(result.name.x>=result.avatar.x+result.avatar.width-1,`${context}: a long player name does not overlap the avatar`);
      assert.ok(result.stats.y>=result.name.y+result.name.height-1,`${context}: match statistics stay below the name`);
      assert.ok(result.profileScrollWidth<=result.profileWidth+1 && result.statsScrollWidth<=result.statsWidth+1,`${context}: identity text does not overflow horizontally`);
      for(const child of result.statItems)
        assert.ok(fitsInside(child,result.stats),`${context}: each statistic stays inside the wrapping stats row`);
      assert.ok(current.y>=result.profile.y+result.profile.height-1,`${context}: current deck follows the complete profile`);
      assert.equal(result.lessonHeadingCount,0,`${context}: the removed Blue-Eyes lesson heading is absent from the handbook`);
      assert.equal(result.startingHandCount,0,`${context}: the removed starting-hand cards are absent from the handbook`);
      assert.equal(result.align,'center',context);
      assert.equal(result.justify,'center',context);
      for(const sibling of [current,shortcuts]) {
        assert.ok(Math.abs(button.x-sibling.x)<1,`${context}: left edges align`);
        assert.ok(Math.abs(button.x+button.width-sibling.x-sibling.width)<1,`${context}: right edges align`);
      }
      assert.ok(Math.abs(text.x+text.width/2-button.x-button.width/2)<2,`${context}: label centers horizontally`);
      assert.ok(Math.abs(text.y+text.height/2-button.y-button.height/2)<2,`${context}: label centers vertically`);
      assert.ok(Math.abs(arrow.y+arrow.height/2-button.y-button.height/2)<1,`${context}: arrow centers vertically`);
      assert.ok(text.x+text.width<arrow.x,`${context}: text and arrow never overlap`);
      assert.ok(button.y+button.height<=shortcuts.y+1,`${context}: practice and shortcut rows never overlap`);
      assert.ok(result.friends.y>=current.y+current.height-1,`${context}: friends follow the current deck without overlapping it`);
      assert.ok(result.friends.y+result.friends.height<=button.y+1,`${context}: friends stay above fixed practice`);
      assert.ok(Math.abs(result.friends.x-current.x)<1 && Math.abs(result.friends.width-current.width)<1,`${context}: friends align to handbook chapters`);
      assert.ok(result.readerHeight>=24,`${context}: friend content has usable visible space`);
      assert.ok(result.readerScrollWidth<=result.readerWidth+1,`${context}: names and previews do not cause horizontal overflow`);
      assert.ok(result.all.y>=result.reader.y+result.reader.height-1,`${context}: footer never covers the friend reader`);
      for(const control of [...result.tools,result.all]) {
        assert.ok(control.width/result.scale>=23 && control.height/result.scale>=23,`${context}: add, requests and all-friends retain their authored control size`);
        assert.ok(control.x>=result.friends.x-1 && control.x+control.width<=result.friends.x+result.friends.width+1,`${context}: friend controls remain within the chapter`);
      }
      for(const control of [result.allAfterScroll,result.practiceAfterScroll])
        assert.ok(control.y>=result.handbook.y-1 && control.y+control.height<=result.handbook.y+result.handbook.height+1,`${context}: footer and practice remain reachable within the handbook`);
      if(result.state==='many') {
        assert.equal(result.rows.length,24,`${context}: every real friend appears in the reader`);
        assert.ok(result.readerScrollHeight>result.readerHeight+100,`${context}: a full list scrolls internally`);
        assert.ok(result.readerScrollTop>0,`${context}: the friend reader can reach later entries`);
        const empty=output.find(item=>item.viewport===result.viewport && item.state==='empty');
        assert.ok(result.handbookScrollHeight<=empty.handbookScrollHeight+2,`${context}: many friends do not stretch the entire handbook`);
      } else if(result.friends.height/result.scale>=360) {
        assert.equal(result.empty.direction,'column',`${context}: a tall invitation uses the designed vertical layout`);
        assert.ok(result.empty.medal.width/result.scale>=85,`${context}: tall invitation has a substantial framed emblem`);
        assert.ok(result.empty.titleSize>=13,`${context}: invitation text stays readable within the unified type scale`);
        assert.ok(result.empty.copy.y>=result.empty.medal.y+result.empty.medal.height+15*result.scale,`${context}: invitation title has comfortable space under the emblem`);
        assert.ok(result.empty.copy.y+result.empty.copy.height<=result.reader.y+result.reader.height+1,`${context}: centered invitation copy fits within its reader`);
      } else if(result.friends.height/result.scale<260) {
        assert.equal(result.empty.direction,'row',`${context}: short windows retain the compact horizontal invitation`);
      }
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
