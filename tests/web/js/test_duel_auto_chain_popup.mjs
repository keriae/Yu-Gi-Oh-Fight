import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url));

test('automatic chain responses change the top hint without sliding a cloned window over the hand',{timeout:30000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-auto-chain-popup-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      css=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>
        fs.readFileSync(path.join(directory,match[1]),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      // Keep the complete shipping application and its real DOM/layout code.
      // Only skip account boot and inject a local, deterministic API response.
      app=fs.readFileSync(path.join(directory,'app.js'),'utf8').replace(/^init\(\);\s*$/m,'')
        .replace(/from\s+(["'])\.\/([^"']+)\1/g,(_match,quote,name)=>`from ${quote}${pathToFileURL(path.join(directory,name)).href}${quote}`),
      module=path.join(temporary,'application.mjs'),fixture=path.join(temporary,'popup.html');
    fs.writeFileSync(module,app+`
const popupResults=[],popupRequests=[],pendingUI=[];
render=()=>{};playDuelSound=()=>{};run=callback=>{const result=callback();pendingUI.push(Promise.resolve(result));return result;};
let finishResponse;
api=async(url,method,body)=>{popupRequests.push({url,method,body});return new Promise(resolve=>{finishResponse=resolve;});};
const rectangle=element=>{const r=element.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height};};
const zones={hand:[],monster:[],spell:[],deck:[],extra:[],grave:[],banished:[]};
for(const theme of ['classic','light'])for(const automatic of [true,false]) {
  S.theme=theme;setTheme(theme);
  Object.assign(S,{user:{id:'A'},route:'duel',duelEpoch:0,accountEpoch:0,preferences:{client_settings:{}},chainTiming:'smart',
    aiPaused:false,aiError:null,aiBusy:false,actionSubmitting:false,actionOpen:false,fieldView:false,popupFieldHidden:false,
    duelConfirmEvent:null,contextActions:null,contextRef:null,contextAnchor:null,contextCardKind:null,choices:[],autoChainAttempt:null});
  const waiting={id:'local-popup-'+theme+'-'+automatic,revision:1,turn:12,status:'playing',mode:'match',phase:'主要阶段1',events:[],log:[],
    players:[{id:'A',ai:false,zones},{id:'B',ai:false,zones}],prompt:{id:'waiting',kind:11,player:'B',controller:'B',actions:[]}};
  S.duel=waiting;updateActionPanel();
  const hint=$('#native-prompt-hint'),panel=$('#action-panel'),waitingHint=hint.textContent;
  const prompt={id:'response',kind:automatic?16:13,player:'A',controller:'A',title:'是否发动效果？',min:1,max:1,
    actions:automatic?[{id:'pass',kind:'pass',label:'不发动'}]:[{id:'no',kind:'no',label:'否'},{id:'yes',kind:'yes',label:'是'}]};
  S.duel={...waiting,revision:2,prompt};updateActionPanel();
  const displayed=rectangle(panel),nativePrompt=panel.dataset.nativePrompt;
  if(automatic)maybeAutoChain();else pendingUI.push(submitActions(['no']));
  const ghosts=[...document.querySelectorAll('[data-popup-ghost]')],ghost=ghosts[0],motion=ghost?.getAnimations()[0];
  let trajectory=null;
  if(motion) {
    motion.pause();motion.currentTime=0;const before=rectangle(ghost);
    motion.currentTime=100;const after=rectangle(ghost);
    trajectory={before,after,frames:motion.effect.getKeyframes().map(frame=>frame.translate)};
  }
  popupResults.push({theme,automatic,waitingHint,submittingHint:hint.textContent,hintHidden:hint.hidden,
    displayed,nativePrompt,ghostCount:ghosts.length,trajectory,hiddenDuringSubmission:panel.hidden,
    submission:popupRequests.at(-1)});
  finishResponse({...waiting,revision:3});await Promise.all(pendingUI.splice(0));
  for(const item of ghosts){for(const animation of item.getAnimations())animation.cancel();item.remove();}
  for(const animation of panel.getAnimations())animation.cancel();
}
$('#popup-result').textContent=JSON.stringify(popupResults);
`);
    fs.writeFileSync(fixture,`<!doctype html><html data-theme="light"><head><meta name="theme-color"><style>${css}</style></head><body>
<div class="client-stage in-duel" style="position:relative!important;inset:auto!important;transform:none!important;--cw:1280px;--ch:800px;--stage-scale:1">
<div class="native-duel"><div id="duel-scene" style="width:1280px;height:800px"></div><div class="native-turn">回合 12　主要阶段1</div>
<div id="native-prompt-hint"></div><aside id="action-panel" class="panel native-action-panel"></aside></div></div>
<div id="modal-root"></div><div id="toast"></div><pre id="popup-result"></pre>
<script>window.onerror=message=>{document.querySelector('#popup-result').textContent=JSON.stringify([{error:String(message)}]);};</script>
<script type="module" src="${pathToFileURL(module).href}"></script></body></html>`);
    const output=await dumpChromiumDOM(fixture,{resultId:'popup-result',windowSize:'1350,900',signal:t.signal}),
      results=JSON.parse(output.match(/<pre id="popup-result">(.*?)<\/pre>/s)[1]);
    assert.equal(results[0].error,undefined,results[0].error);assert.equal(results.length,4);
    for(const result of results) {
      const context=`${result.theme}/${result.automatic?'automatic':'manual'}`;
      assert.equal(result.waitingHint,'等待对手操作…',context);
      assert.equal(result.submittingHint,'正在提交操作…',context);
      assert.ok(result.displayed.width>200 && result.displayed.height>40,context+': exercise a real visible rule window');
      assert.equal(result.hiddenDuringSubmission,true,context+': response controls remain hidden while the engine handles the action');
      assert.equal(result.submission.method,'POST');assert.equal(result.submission.body.prompt_id,'response');
      if(result.automatic) {
        assert.equal(result.ghostCount,0,context+': an automatic pass cannot clone a dark window that slides through the battlefield');
        assert.deepEqual(result.submission.body.action_ids,['pass']);
      }else {
        assert.equal(result.ghostCount,1,context+': manual confirmations retain their native closing animation');
        assert.ok(result.trajectory.after.top>result.trajectory.before.top+100,context+': preserve the real downward window motion');
        assert.deepEqual(result.submission.body.action_ids,['no']);
      }
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
