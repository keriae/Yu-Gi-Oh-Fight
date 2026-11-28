import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {harness,humanDuel,nativeCard} from './helpers/client-harness.mjs';
import {findChromium} from './helpers/chromium-layout.mjs';

const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));

test('Finish accepts a real pointer click spanning presentation refreshes',{timeout:30000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-confirmation-pointer-')),profile=path.join(temporary,'browser'),
    h=harness();humanDuel(h,{id:'next-prompt',kind:13,title:'是否发动效果？',actions:[{id:'yes',kind:'yes',label:'是'}]});
  h.S.duelConfirmEvent={id:12,type:'confirm',count:5,cards:Array.from({length:5},(_,sequence)=>({card:nativeCard(0,1,sequence)}))};
  const markup=h.actionPanel(),state={duel:JSON.parse(JSON.stringify(h.S.duel)),user:JSON.parse(JSON.stringify(h.S.user)),academy:JSON.parse(JSON.stringify(h.S.academy)),duelConfirmEvent:JSON.parse(JSON.stringify(h.S.duelConfirmEvent)),duelResourcesPreparing:false,duelResourceError:'',choices:[],popupFieldHidden:false,route:'duel',duelEpoch:h.S.duelEpoch,accountEpoch:h.S.accountEpoch,theme:'light'},
    functions=['duelConfirmPrompt','duelResourceWaiting','updateActionPanel','bindDuelActions','finishDuelCardConfirmation'].map(name=>(name==='updateActionPanel'?h.updateActionPanel:h.context[name]).toString()).join('\n'),
    fixture=path.join(temporary,'confirmation.html');
  fs.writeFileSync(fixture,`<!doctype html><html><head><style>
body{margin:0}#action-panel{position:absolute;left:100px;top:100px;width:800px;height:410px;background:#ddd}.duel-popup-header{height:50px}.prompt-actions{display:flex;height:260px}.prompt-actions button{width:150px}.prompt-actions img{width:110px;height:160px}.button-row{height:50px;display:flex;justify-content:flex-end}.button-row button{width:240px;height:44px}[hidden]{display:none!important}
</style></head><body><aside id="action-panel"></aside><div id="native-prompt-hint"></div><script>
const initial=${JSON.stringify(state)},markup=${JSON.stringify(markup)},$=selector=>document.querySelector(selector),duelScene=null,duelControls=null,duelPresentationSync=null;
let S,finished=0,waits=0;
const updateDuelOperationStatus=()=>{},duelOpponentAI=()=>false,autonomousDuelAI=()=>false,duelOwnAI=()=>false,cpuDuelRecovery=()=>false,
  duelPresentationBusy=()=>!!S.duelConfirmEvent,waitForDuelPresentation=()=>{waits++;},canManuallyActDuelPrompt=()=>true,nativeDuelFieldSelectionPrompt=()=>false,
  nativeCardSelectionPrompt=()=>false,contextualDuelCardPrompt=()=>null,promptIsAI=()=>false,chainEffectChoice=()=>false,
  nativeDuelPromptTitle=(_prompt,title)=>title,layoutCurrentDuelPopup=()=>{},currentDuelGuide=()=>({}),playDuelSound=name=>{if(name==='decide')finished++;},
  animateDuelPopupClose=()=>{},animateDuelPopupFieldView=()=>{},run=callback=>callback(),inspectSceneCard=()=>{};
const actionPanel=()=>!S.duelConfirmEvent?'':S.popupFieldHidden?'<button data-return-selection>返回选择</button>':markup;
${functions}
window.setup=()=>{S=structuredClone(initial);finished=0;waits=0;$('#action-panel').innerHTML='';$('#action-panel')._nativeAIMarkup=null;updateActionPanel();window.pressed=$('[data-finish-confirmation]');const box=pressed.getBoundingClientRect();return {x:box.left+box.width/2,y:box.top+box.height/2};};
window.refresh=changedPrompt=>{S.duel.revision++;if(changedPrompt)S.duel.prompt.id='newer-prompt';updateActionPanel();return {connected:pressed.isConnected,same:pressed===$('[data-finish-confirmation]'),waits};};
window.result=()=>({finished,confirmation:S.duelConfirmEvent?.id??null,waits});window.ready=true;
</script></body></html>`);
  const child=spawn(findChromium(),['--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--window-size=1200,800','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,
    ...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],{detached:process.platform!=='win32',stdio:'ignore'}),pending=new Map(),deadline=Date.now()+25000;
  let socket,startupError,nextId=0,exited=false;
  child.once('error',error=>{startupError=error;});const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(t.signal.aborted)throw new Error('Confirmation pointer test aborted');if(Date.now()>deadline)throw new Error('Confirmation pointer test exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)){check();if(startupError)throw startupError;if(exited)throw new Error('Owned Chromium exited before opening its debugger');await delay(25);}
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal:t.signal})).json();
    socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Confirmation pointer debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{const value=JSON.parse(event.data),request=pending.get(value.id);if(!request)return;pending.delete(value.id);clearTimeout(request.timer);value.error?request.reject(new Error(value.error.message)):request.resolve(value.result);});
    const call=(method,params={})=>new Promise((resolve,reject)=>{check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Confirmation pointer debugger timed out'));},Math.max(1,deadline-Date.now()));pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));}),
      evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,returnByValue:true});if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value;};
    await call('Page.navigate',{url:pathToFileURL(fixture).href});
    while(!await evaluate('window.ready===true')){check();await delay(25);}
    for(const changedPrompt of [false,true]) {
      const point=await evaluate('setup()');
      await call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...point});
      await delay(50);const first=await evaluate(`refresh(${changedPrompt})`);
      await delay(70);const second=await evaluate('refresh(false)');
      await call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,...point});
      const result=await evaluate('result()'),context=JSON.stringify({changedPrompt,first,second,result});
      assert.equal(first.same,true,context+': the pressed Finish DOM survives the first presentation refresh');
      assert.equal(second.same,true,context+': the pressed Finish DOM survives the next presentation refresh');
      assert.equal(result.finished,1,context+': one real pointer click finishes acknowledgement exactly once');
      assert.equal(result.confirmation,null,context+': acknowledgement releases the presentation queue');
    }
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Confirmation pointer browser closed'));}pending.clear();socket?.close();
    if(!exited&&child.pid) {
      if(process.platform==='win32')child.kill();else try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}
      await Promise.race([closed,delay(500)]);
      if(!exited){if(process.platform==='win32')child.kill('SIGKILL');else try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}}
    }
    if(!await Promise.race([closed.then(()=>true),delay(1500).then(()=>false)]))throw new Error('Owned confirmation-test Chromium did not close');
    fs.rmSync(temporary,{recursive:true,force:true});
  }
});
