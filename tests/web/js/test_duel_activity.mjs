import test from 'node:test';
import {assert,copy,harness,humanDuel,localConfig} from './helpers/client-harness.mjs';
import {duelActivityStatus,duelVisibleAINote,duelViewingPlayer} from '../../../clients/web/duel-activity.js';

test('the top status uses the responder rather than the turn or a stale clock, including untimed duels',()=>{
  const h=harness();humanDuel(h,{kind:16,actions:[]});
  h.S.duel.turn_player='ai-A';h.S.duel.clock={enabled:false,active_player:'ai-A'};
  h.updateActionPanel();assert.equal(h.node('#native-duel-operation-status').textContent,'我方正在操作');
  assert.match(h.context.renderDuelTurn(),/role="status" aria-live="polite">我方正在操作/);
  h.S.duel.prompt.player='ai-A';h.updateActionPanel();
  assert.equal(h.node('#native-duel-operation-status').textContent,'对手正在思考');
  assert.equal(h.node('#native-duel-operation-status').dataset.side,'far');
});

test('AI A remains the watched and manually controlled participant from the second core seat',()=>{
  const h=harness();humanDuel(h);h.S.user={id:'owner'};
  h.S.duel.players[0].ai=true;
  h.S.duel.players.reverse();
  Object.assign(h.S.duel,{mode:'ai-vs-ai',primary_player:'A',board:{viewer_side:1},ai_routes:{A:'browser','ai-A':'browser'}});
  Object.assign(h.S.duel.prompt,{player:'A',controller:'owner'});
  assert.equal(duelViewingPlayer(h.S.duel,'owner').id,'A');
  assert.equal(h.context.canTakeOverDuelAI(),true);
  assert.equal(h.context.canManuallyActDuelPrompt(),true);
  assert.equal(h.context.duelSceneView(),h.S.duel);
  assert.equal(duelActivityStatus(h.S.duel,'owner').side,'near');
  assert.match(h.context.duelPage(),/native-lp near" data-hud-player="A"/);
  h.S.duel.prompt.player='ai-A';
  assert.equal(h.context.canTakeOverDuelAI(),false);
  assert.equal(h.context.canManuallyActDuelPrompt(),false);
  assert.equal(h.context.duelSceneView().prompt,null);
  assert.equal(duelActivityStatus(h.S.duel,'owner').side,'far');
  Object.assign(h.S.duel,{status:'finished',winner:'A',prompt:null});
  h.context.updateDuelResult();assert.match(h.node('#duel-result').innerHTML,/VICTORY/);
});

test('computer first still identifies the human second seat as an actor',()=>{
  const h=harness();humanDuel(h);h.S.duel.players.reverse();
  Object.assign(h.S.duel,{mode:'cpu',primary_player:'A',board:{viewer_side:1}});
  assert.equal(duelActivityStatus(h.S.duel,'A').label,'我方正在操作');
  h.S.duel.prompt.player='ai-A';
  assert.equal(duelActivityStatus(h.S.duel,'A').label,'对手正在思考');
});

test('the top explains animations, confirmation, submission, pause and reconnection while input is gated',()=>{
  const h=harness();humanDuel(h,{kind:10,actions:[]});
  const scene={pendingPresentationDuration:300,setSelection(){}};h.setScene(scene);h.updateActionPanel();
  assert.equal(h.node('#native-duel-operation-status').textContent,'我方等待演出结束');
  h.S.duelConfirmEvent={cards:[{card:{code:89631139}}]};h.updateActionPanel();
  assert.equal(h.node('#native-duel-operation-status').textContent,'我方正在确认卡片');
  h.S.duelConfirmEvent=null;scene.pendingPresentationDuration=0;h.S.actionSubmitting=true;h.updateActionPanel();
  assert.equal(h.node('#native-duel-operation-status').textContent,'我方正在提交操作');
  h.S.actionSubmitting=false;h.override('duelPresentationClock',{paused:true});h.updateActionPanel();
  assert.equal(h.node('#native-duel-operation-status').textContent,'播放已暂停');
  h.S.duelConnection='reconnecting';h.updateActionPanel();
  assert.match(h.node('#native-duel-operation-status').textContent,/恢复连接/);
});

for(const mode of ['player-ai','ai-vs-ai','cpu'])test(`${mode}: the opponent exposes no decision notes or manual candidate buttons`,async()=>{
  const h=harness();h.S.duel.mode=mode;
  h.S.aiNote='秘密手牌及后续计划';h.S.aiNotePlayer='ai-A';h.S.aiNotePromptId='p1';
  h.updateActionPanel();assert.equal(h.node('#action-panel').hidden,true);
  assert.doesNotMatch(h.actionPanel(),/AI 决策|秘密|data-action-id|data-ai-running-note/);
  const calls=[];h.override('api',async()=>calls.push('sent'));
  await h.chooseDuelAction('legal');await h.submitActions(['legal']);assert.deepEqual(calls,[]);
  h.S.aiPaused=true;h.S.aiError='模型返回秘密手牌';h.updateActionPanel();
  assert.equal(h.node('#action-panel').hidden,false);assert.match(h.actionPanel(),/继续对手 AI/);
  assert.doesNotMatch(h.actionPanel(),/秘密|data-action-id|AI 决策/);
  assert.doesNotMatch(h.node('#native-prompt-hint').textContent,/秘密/);
});

test('own AI records require the exact actor and prompt and cannot leak across an opponent response',()=>{
  const h=harness();h.S.duel.mode='ai-vs-ai';h.S.duel.players[0].ai=true;h.S.duel.prompt.player='A';
  const note={text:'我方计划',player:'A',promptId:'p1'};
  assert.equal(duelVisibleAINote(h.S.duel,'A',note),'我方计划');
  for(const invalid of [{...note,player:'ai-A'},{...note,promptId:'old'},{text:note.text}])
    assert.equal(duelVisibleAINote(h.S.duel,'A',invalid),'');
  Object.assign(h.S,{aiNote:note.text,aiNotePlayer:note.player,aiNotePromptId:note.promptId});h.updateActionPanel();
  assert.equal(h.node('[data-ai-running-note]').textContent,'我方计划');
  h.S.duel.prompt.player='ai-A';h.updateActionPanel();assert.equal(h.node('#action-panel').hidden,true);
  assert.doesNotMatch(h.actionPanel(),/我方计划/);
});

test('a browser opponent still receives its private model input without installing it in the visible duel',async()=>{
  const h=harness(),visible=copy(h.S.duel),calls=[];visible.mode='player-ai';visible.prompt.actions=[];h.S.duel=visible;
  h.storage.set('ygo.A.ai.default',JSON.stringify(localConfig()));
  h.override('api',async(path,_method,body)=>{
    calls.push({path,body});
    if(path.endsWith('ai-context'))return {...copy(visible),ai_profile_id:'default',private_hand:'秘密手牌',prompt:{...visible.prompt,actions:[{id:'legal',label:'秘密动作'}]}};
    return {...copy(visible),revision:2,prompt:null};
  });
  h.context.requestDecision=async(_config,context)=>{
    assert.equal(context.private_hand,'秘密手牌');return {action_ids:['legal'],reason:'秘密思路'};
  };
  await h.driveAI();assert.deepEqual(copy(calls[1].body.action_ids),['legal']);
  assert.equal(h.S.duel.private_hand,undefined);assert.doesNotMatch(JSON.stringify(h.S.duel),/秘密/);
  h.updateActionPanel();assert.doesNotMatch(h.actionPanel(),/秘密|AI 决策/);
});

test('same-revision AI control and terminal snapshots update the independent top status',()=>{
  const h=harness();h.S.duel.ai_status={route:'server',paused:true};h.S.aiPaused=true;
  h.applyState({...copy(h.S.duel),ai_status:{route:'server',paused:false}});
  assert.equal(h.node('#native-duel-operation-status').textContent,'对手正在思考');
  h.applyState({...copy(h.S.duel),status:'finished',prompt:null});
  assert.equal(h.node('#native-duel-operation-status').textContent,'对局已结束');
});

test('the app mounts one projected field timer and keeps operation status in the separate HUD',()=>{
  const h=harness(),anchor={normalizedX:.21209,normalizedY:.57305};let options;
  h.setScene({pendingPresentationDuration:0,projectInstrumentPosition:name=>{assert.equal(name,'timer');return anchor;}});
  h.override('mountDuelClock',(_host,config)=>{options=config;return {update(){},dispose(){}};});
  h.context.updateDuelClock();assert.equal(options.single,true);assert.notEqual(options.compact,true);
  assert.equal(options.position(),anchor);assert.equal(h.node('#native-duel-operation-status').textContent,'对手正在思考');
});

test('spectators identify the active player by name and see no AI process',()=>{
  const h=harness();h.S.duel.spectator=true;h.S.duel.players[1].name='对战分身';
  h.updateActionPanel();assert.equal(h.node('#native-duel-operation-status').textContent,'对战分身 · 正在思考');
  assert.equal(h.actionPanel(),'');
  assert.equal(duelActivityStatus({...h.S.duel,prompt:null},'viewer').label,'正在处理对战');
});

for(const mode of ['player-ai','ai-vs-ai','cpu'])test(`${mode}: paused and failed AI stay read-only for spectators`,async()=>{
  for(const status of [{paused:true,error:null},{paused:false,error:'秘密模型错误'}]) {
    const h=harness();h.S.user={id:'observer'};
    Object.assign(h.S.duel,{mode,spectator:true,ai_status:{route:mode==='cpu'?'cpu':'server',...status}});
    h.S.duel.players[1].name='公开分身';h.S.duel.prompt.actions=[];
    h.S.aiPaused=status.paused;h.S.aiError=status.error;
    h.updateActionPanel();
    assert.equal(h.actionPanel(),'');assert.equal(h.node('#action-panel').hidden,true);
    assert.equal(h.node('#native-duel-operation-status').textContent,'公开分身 · AI 已暂停');
    assert.doesNotMatch(h.node('#native-prompt-hint').textContent,/秘密/);
    const calls=[];h.override('api',async()=>calls.push('sent'));
    await h.context.setDuelAIPaused(false);await h.driveAI();
    assert.deepEqual(calls,[]);
  }
});
