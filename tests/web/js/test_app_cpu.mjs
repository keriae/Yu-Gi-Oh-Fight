/** Computer opponents and model duelists use distinct launch contracts. */
import test from 'node:test';
import {assert,copy,deferred,harness,localConfig,opening,flushMicrotasks} from './helpers/client-harness.mjs';

const deck=(id,name)=>({id,name,main:[89631139],extra:[],side:[]});
function preparedCPU(h,{custom=false}={}) {
  h.S.route='battle';h.S.battleMode='cpu';h.S.selectedDeck='player';
  h.S.decks=[deck('player','玩家卡组'),deck('custom-deck','自选电脑卡组')];
  h.S.cpuOpponents=[{id:custom?'custom':'preset',name:custom?'自选模式':'预设电脑',description:'电脑策略',cover:89631139,custom,deck:custom?null:deck('computer','预设电脑卡组')}];
  h.S.cpuOpponentsReady=true;h.S.cpuOpponentId=h.S.cpuOpponents[0].id;
  return h.S.cpuOpponents[0];
}

test('human computer entry and model duel entry select distinct preparation modes',()=>{
  const h=harness();h.S.config.engine_available=true;
  const html=h.context.modesPage();
  assert.match(html,/data-start-mode="cpu"/);assert.match(html,/data-start-mode="player-ai"/);
  assert.doesNotMatch(html,/data-start-mode="ai"/);
  preparedCPU(h);
  const cpu=h.context.battleSetupPage();
  assert.match(cpu,/预设电脑/);assert.match(cpu,/预设电脑卡组/);assert.match(cpu,/<small>电脑<\/small>/);
  assert.doesNotMatch(cpu,/data-manage-profiles|A profile|A persona/);
  h.S.battleMode='player-ai';assert.match(h.context.battleSetupPage(),/data-manage-profiles/);
});

test('CPU launch never loads browser model settings or attaches a model profile',async()=>{
  const h=harness(),calls=[],opened=[];preparedCPU(h);
  h.storage.set('ygo.A.ai.default',JSON.stringify(localConfig()));
  h.storage.set('ygo.A.duel-profiles',JSON.stringify({a:'old-A',b:'default'}));
  h.context.loadBrowserModelConfig=()=>{throw new Error('Computer launch read a model profile');};
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return {duel_id:'cpu-room',state:{mode:'cpu'}};});
  h.override('openDuel',async(...args)=>opened.push(args));
  await h.context.launchBattle();
  assert.deepEqual(calls,[{path:'/api/duels',method:'POST',body:{deck_id:'player',presentation_sync:true,loading_resources:true,mode:'cpu',settings:{},cpu_opponent_id:'preset'}}]);
  assert.equal(opened.length,1);assert.equal(h.S.duelProfiles,null);assert.equal(h.storage.has('ygo.A.duel'),false);
});

test('self selected computer deck belongs to CPU preparation and does not edit a model profile',async()=>{
  const h=harness(),calls=[];preparedCPU(h,{custom:true});
  const button=h.node('cpu-deck-button'),choice=h.node('cpu-deck-choice');
  button.dataset.battleDeck='b';choice.dataset.deckDetail='custom-deck';
  h.queryLists.set('[data-battle-deck]',[button]);h.queryLists.set('#modal-root [data-deck-detail]',[choice]);
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return path==='/api/preferences'?{...h.S.preferences,...body}:{duel_id:'custom-room',state:{mode:'cpu'}};});
  h.override('openDuel',async()=>{});
  h.bindMacPage();await button.click();await choice.click();await flushMicrotasks();
  assert.equal(h.S.cpuCustomDeckId,'custom-deck');assert.equal(h.S.profiles[0].deck_id,'starter');assert.deepEqual(calls,[{path:'/api/preferences',method:'PUT',body:{cpu_deck_id:'custom-deck'}}]);
  await h.context.launchBattle();
  assert.equal(calls[1].body.cpu_deck_id,'custom-deck');assert.equal(calls[1].body.cpu_opponent_id,'custom');
  assert.doesNotMatch(JSON.stringify(calls),/profile_id|ai_local|private-key/);
});

test('unavailable computers and missing custom decks cannot fall back to a model opponent',async()=>{
  for(const custom of [false,true]) {
    const h=harness(),calls=[];preparedCPU(h,{custom});
    if(!custom)h.S.cpuOpponents=[];
    h.override('api',async(...args)=>calls.push(args));
    assert.match(h.context.battleSetupPage(),/data-launch-battle disabled/);
    await h.context.launchBattle();assert.equal(calls.length,0);
    assert.match(h.node('#battle-error').textContent,/电脑|自选/);
  }
});

test('computer turn is waiting and cannot invoke browser AI or manual model takeover',async()=>{
  const h=harness(),calls=[];h.S.duel={...opening(),mode:'cpu'};
  h.override('api',async(...args)=>{calls.push(args);throw new Error('Unexpected model or response API');});
  h.context.requestDecision=()=>{throw new Error('Computer called a model');};
  await h.driveAI();await h.submitActions(['legal']);
  assert.equal(calls.length,0);assert.equal(h.actionPanel(),'');assert.equal(h.S.aiBusy,false);
  h.updateActionPanel();assert.equal(h.node('#action-panel').hidden,true);
  assert.equal(h.node('#native-prompt-hint').textContent,'等待电脑操作…');
});

test('paused and failed computers show independent recovery controls without private choices',()=>{
  for(const error of [null,'原版电脑运行时未安装']) {
    const h=harness();h.S.duel={...opening(),mode:'cpu',ai_status:{route:'cpu',autoplay:true,paused:true,error}};
    const html=h.actionPanel();
    assert.match(html,/对手状态/);assert.match(html,/对手 AI 已暂停，可重试继续对战/);
    assert.match(html,/继续对手 AI/);assert.doesNotMatch(html,/原版电脑运行时未安装/);
    assert.match(html,/data-cpu-resume/);assert.doesNotMatch(html,/data-action-id|data-ai-pause|data-ai-retry|手动|AI 决策/);
    h.updateActionPanel();assert.equal(h.node('#action-panel').hidden,false);
    assert.equal(h.node('#native-prompt-hint').textContent,'对手 AI 已暂停，可重试继续对战。');
    h.override('duelPresentationBusy',()=>true);h.updateActionPanel();
    assert.equal(h.actionPanel(),'');assert.equal(h.node('#action-panel').hidden,true);
  }
});

test('CPU recovery posts only room control and never starts the browser model driver',async()=>{
  for(const error of [null,'原版电脑执行失败']) {
    const h=harness(),calls=[];h.S.duel={...opening(),mode:'cpu',ai_status:{route:'cpu',autoplay:true,paused:true,error}};
    h.S.aiPaused=true;h.S.aiError=error;
    h.override('api',async(path,method,body)=>{
      calls.push(copy({path,method,body}));
      return {...h.S.duel,revision:2,ai_routes:{'ai-A':'cpu'},ai_status:{route:'cpu',autoplay:true,paused:false,error:null}};
    });
    h.override('driveAI',()=>{throw new Error('CPU recovery invoked the model driver');});
    h.context.requestDecision=()=>{throw new Error('CPU recovery requested a model');};
    h.bindDuelActions();await h.node('[data-cpu-resume]').click();await flushMicrotasks();
    assert.deepEqual(calls,[{path:'/api/duels/room-A/ai-control',method:'POST',body:{paused:false}}]);
    assert.equal(h.S.aiPaused,false);assert.equal(h.S.aiError,null);assert.equal(h.actionPanel(),'');
    h.override('driveAI',h.driveAI);await h.driveAI();await h.submitActions(['legal']);
    assert.equal(calls.length,1);assert.equal(h.S.aiBusy,false);
  }
});

test('explicit player versus model and model watch keep their chosen model launch flags',async()=>{
  for(const mode of ['player-ai','ai-vs-ai']) {
    const h=harness(),calls=[];preparedCPU(h);h.S.battleMode=mode;h.S.battleProfileA='default';
    h.storage.set('ygo.A.ai.default',JSON.stringify(localConfig()));
    h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return {duel_id:'model-room',state:{mode:'ai'}};});
    h.override('openDuel',async()=>{});await h.context.launchBattle();
    assert.equal(calls[0].body.mode,mode==='player-ai'?'ai':'ai-vs-ai');
    assert.equal(calls[0].body.profile_id,'default');assert.equal(calls[0].body.ai_local,true);
    assert.equal('cpu_opponent_id' in calls[0].body,false);
    assert.equal('profile_a_id' in calls[0].body,mode==='ai-vs-ai');
    assert.doesNotMatch(JSON.stringify(calls),/private-key|model-A.invalid/);
  }
});

test('a CPU roster arriving after account change cannot replace the next account preparation',async()=>{
  const h=harness(),pending=deferred();h.S.cpuOpponentsReady=false;
  h.override('api',()=>pending.promise);
  const work=h.context.loadCpuOpponents();h.clearAccountState();h.switchAccount('B');
  pending.resolve({items:[{id:'old-cpu',name:'过期电脑'}]});await work;
  assert.deepEqual(copy(h.S.cpuOpponents),[]);assert.equal(h.S.cpuOpponentsReady,false);assert.equal(h.S.cpuOpponentId,null);
});

test('loading the CPU roster does not repaint a model preparation opened meanwhile',async()=>{
  const h=harness(),pending=deferred(),paints=[];h.S.route='battle';h.S.battleMode='cpu';h.S.cpuOpponentsReady=false;
  h.override('api',()=>pending.promise);h.override('render',()=>paints.push(h.S.battleMode));
  const work=h.context.loadCpuOpponents();h.S.battleMode='player-ai';
  pending.resolve({items:[{id:'preset',name:'预设电脑'}]});await work;
  assert.equal(h.S.cpuOpponentId,'preset');assert.deepEqual(paints,[]);
});
