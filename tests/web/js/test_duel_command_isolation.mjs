/** Phase commands, card choices and engine-issued targets are separate steps. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,nativeCard,settleDuelUI} from './helpers/client-harness.mjs';

function commandFixture(kind=10) {
  const h=harness(),card=nativeCard(0,4,0),other=nativeCard(0,4,1),calls=[];
  humanDuel(h,{kind,title:kind===10?'选择战斗阶段操作':'选择主要阶段操作',actions:[
    {id:'effect-0',kind:'activate',label:'发动 · 青眼白龙 · 第一效果',description:'第一效果',card},
    {id:'effect-1',kind:'activate',label:'发动 · 青眼白龙 · 第二效果',description:'第二效果',card},
    {id:'attack-0',kind:'attack',label:'攻击 · 青眼白龙',card},
    {id:'attack-1',kind:'attack',label:'攻击 · 青眼白龙',card:other},
    {id:'phase',kind:'phase',label:kind===10?'进入主要阶段 2':'进入战斗阶段'},
    {id:'end',kind:'end',label:'结束回合'},
  ]});
  h.override('layoutCurrentDuelPopup',()=>{});
  h.override('api',async(_path,_method,body)=>{
    calls.push(copy(body));
    return {...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:null};
  });
  return {h,card,other,calls};
}

test('the battle menu separates attack and activation before offering cards or effects',()=>{
  const {h}=commandFixture();
  const html=h.actionPanel();
  assert.equal((html.match(/data-open-context-choice="activate"/g)||[]).length,1);
  assert.equal((html.match(/data-open-context-choice="attack"/g)||[]).length,1);
  assert.match(html,/data-action-id="phase"/);
  assert.match(html,/data-action-id="end"/);
  assert.doesNotMatch(html,/data-action-id="(?:effect|attack)-[01]"|第一效果|第二效果|card-image/);
});

test('attack confirmation, target confirmation and declining a damage-step effect submit independent responses',async()=>{
  const {h,card,calls}=commandFixture(),targets=[nativeCard(1,4,0),nativeCard(1,4,1)];
  const nextPrompts=[
    {id:'attack-target',kind:15,title:'请选择攻击的对象',min:1,max:1,cancelable:true,
      actions:targets.map((card,index)=>({id:`target-${index}`,kind:'select',label:`攻击对象 ${index}`,card}))},
    {id:'damage-effect',kind:12,title:'是否发动伤害计算时的效果？',min:1,max:1,
      actions:[{id:'yes',kind:'yes',label:'是',card},{id:'no',kind:'no',label:'否'}]},
    {id:'battle-again',kind:10,title:'选择战斗阶段操作',min:1,max:1,
      actions:[{id:'end',kind:'end',label:'结束回合'}]},
  ];
  h.override('api',async(_path,_method,body)=>{
    calls.push(copy(body));
    const prompt=nextPrompts[calls.length-1];
    return {...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:{player:'A',controller:'A',...prompt}};
  });
  h.openDuelContextChoice('attack');
  assert.match(h.actionPanel(),/data-action-id="attack-0"/);
  assert.doesNotMatch(h.actionPanel(),/data-action-id="effect-[01]"|第一效果|第二效果/);
  h.chooseDuelAction('attack-0',{clickedAt:1000});
  assert.deepEqual(copy(h.S.choices),['attack-0']);
  assert.equal(calls.length,0);
  await h.confirmDuelActions();
  assert.equal(h.S.duel.prompt.id,'attack-target');
  assert.deepEqual(copy(h.S.choices),[]);
  assert.equal(h.S.fieldView,true);
  h.bindDuelActions();
  await h.node('[data-view-candidates]').click();
  h.chooseDuelAction('target-1',{clickedAt:2000});
  assert.equal(calls.length,1);
  await h.confirmDuelActions();
  assert.equal(h.S.duel.prompt.id,'damage-effect');
  await h.chooseDuelAction('no');
  assert.equal(h.S.duel.prompt.id,'battle-again');
  assert.deepEqual(calls,[
    {prompt_id:'human-p1',action_ids:['attack-0']},
    {prompt_id:'attack-target',action_ids:['target-1']},
    {prompt_id:'damage-effect',action_ids:['no']},
  ]);
});

test('canceling a card or effect choice locally still permits an attack from the same battle prompt',async()=>{
  const {h,calls}=commandFixture();
  h.openDuelContextChoice('activate');
  assert.equal((h.actionPanel().match(/data-action-id="effect-/g)||[]).length,1,'one physical card precedes its two effects');
  h.chooseDuelAction('effect-0',{clickedAt:1000});
  await h.confirmDuelActions();
  assert.match(h.actionPanel(),/第一效果/);
  assert.match(h.actionPanel(),/第二效果/);
  assert.doesNotMatch(h.actionPanel(),/data-action-id="attack-/);
  h.closeDuelContext();
  assert.equal(h.S.duel.prompt.id,'human-p1');
  assert.equal(calls.length,0);
  assert.deepEqual(copy(h.S.choices),[]);
  h.openDuelContextChoice('attack');
  h.chooseDuelAction('attack-1',{clickedAt:2000});
  h.closeDuelContext();
  assert.equal(calls.length,0,'canceling attacker selection also remains local');
  h.openDuelContextChoice('attack');
  h.chooseDuelAction('attack-1',{clickedAt:3000});
  await h.confirmDuelActions();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['attack-1']}]);
});

test('main-phase commands filter summoning, setting, position changes and activation separately',()=>{
  const h=harness(),card=nativeCard(),kinds=['summon','special','set','set_spell','position','activate'];
  humanDuel(h,{actions:[
    {id:'summon',kind:'summon',label:'通常召唤',card},
    {id:'special',kind:'special',label:'特殊召唤',card:nativeCard(0,64,0)},
    {id:'set',kind:'set',label:'盖放怪兽',card},
    {id:'set_spell',kind:'set_spell',label:'盖放卡片',card},
    {id:'position',kind:'position',label:'改变表示',card:nativeCard(0,4,0)},
    {id:'activate',kind:'activate',label:'发动效果',card},
  ]});
  for(const kind of kinds) {
    assert.match(h.actionPanel(),new RegExp(`data-open-context-choice="${kind}"`));
    h.openDuelContextChoice(kind);
    const html=h.actionPanel();
    assert.match(html,new RegExp(`data-action-id="${kind}"`));
    for(const other of kinds.filter(item=>item!==kind))
      assert.doesNotMatch(html,new RegExp(`data-action-id="${other}"`));
    assert.match(html,/data-close-duel-context/);
    h.closeDuelContext();
  }
});

test('the global position command appears once for monsters in different battle positions',()=>{
  const h=harness(),attack={...nativeCard(0,4,0),position:1},defense={...nativeCard(0,4,1),position:4};
  humanDuel(h,{actions:[
    {id:'to-defense',kind:'position',label:'改变表示',card:attack},
    {id:'to-attack',kind:'position',label:'改变表示',card:defense},
  ]});
  assert.equal((h.actionPanel().match(/data-open-context-choice="position"/g)||[]).length,1);
  h.openDuelContextChoice('position');
  assert.match(h.actionPanel(),/data-action-id="to-defense"/);
  assert.match(h.actionPanel(),/data-action-id="to-attack"/);
});

test('a scene card click in a pile activation picker cannot select its earlier special summon response',async()=>{
  const h=harness(),card=nativeCard(0,16,0),calls=[];
  humanDuel(h,{actions:[
    {id:'special',kind:'special',label:'特殊召唤',card},
    {id:'effect',kind:'activate',label:'发动效果',card},
  ]});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  h.selectSceneZone({player:0,location:16,zone:'grave',actions:h.S.duel.prompt.actions});
  h.openDuelContextChoice('activate');
  await h.selectSceneCard(card,{player:0,location:16,sequence:0,zone:'grave'});
  assert.deepEqual(copy(h.S.choices),['effect']);
  await h.confirmDuelActions();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['effect']}]);
});

test('queued buttons from the global menu expire when a card selection opens under the same prompt',async()=>{
  for(const oldControl of ['phase','attack']) {
    const {h,calls}=commandFixture(),button=h.node(`old-${oldControl}`);
    if(oldControl==='phase') {
      button.dataset.actionId='phase';
      h.queryLists.set('[data-action-id]',[button]);
    }else {
      button.dataset.openContextChoice='attack';
      h.queryLists.set('[data-open-context-choice]',[button]);
    }
    h.bindDuelActions();
    const queued=button.onclick;
    h.openDuelContextChoice('activate');
    await queued({detail:1});
    await settleDuelUI();
    assert.equal(calls.length,0);
    assert.equal(h.S.contextCardKind,'activate');
    assert.doesNotMatch(h.actionPanel(),/data-action-id="attack-/);
  }
});

function pendulumActivationFixture() {
  const h=harness(),card={...nativeCard(),type:0x1000001},calls=[];
  humanDuel(h,{actions:[
    {id:'set-pendulum',kind:'activate',command_kind:'set_pendulum',label:'灵摆发动',card},
    {id:'effect-0',kind:'activate',label:'第一怪兽效果',description:'第一怪兽效果',card},
    {id:'effect-1',kind:'activate',label:'第二怪兽效果',description:'第二怪兽效果',card},
  ]});
  h.override('api',async(_path,_method,body)=>{
    calls.push(copy(body));
    return {...copy(h.S.duel),revision:2,prompt:null};
  });
  return {h,card,calls};
}

test('a physical pendulum card has a separate set command and ordinary multiple-effect command',async()=>{
  for(const command of ['set_pendulum','activate']) {
    const {h,card,calls}=pendulumActivationFixture();
    await h.selectSceneCard(card,{player:0,location:2,sequence:0,zone:'hand'});
    const html=h.actionPanel();
    assert.match(html,/data-native-command="set_pendulum"[^>]*data-action-id="set-pendulum"/);
    assert.match(html,/data-native-command="activate"[^>]*data-open-context-choice="activate"/);
    assert.doesNotMatch(html,/data-action-id="effect-[01]"/);
    assert.ok(h.S.duel.prompt.actions.every(action=>action.kind==='activate'),'presentation groups preserve authoritative action kinds');
    if(command==='set_pendulum')await h.chooseDuelAction('set-pendulum');
    else {
      h.openDuelContextChoice('activate');
      assert.match(h.actionPanel(),/第一怪兽效果/);
      assert.match(h.actionPanel(),/第二怪兽效果/);
      assert.doesNotMatch(h.actionPanel(),/set-pendulum|灵摆发动/);
      await h.chooseDuelAction('effect-1');
    }
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:[command==='set_pendulum'?'set-pendulum':'effect-1']}]);
  }
});

test('global pendulum activation and ordinary effect pickers filter their semantic command separately',async()=>{
  for(const command of ['set_pendulum','activate']) {
    const {h,calls}=pendulumActivationFixture();
    assert.match(h.actionPanel(),/data-open-context-choice="set_pendulum"/);
    assert.match(h.actionPanel(),/data-open-context-choice="activate"/);
    h.openDuelContextChoice(command);
    if(command==='set_pendulum') {
      assert.match(h.actionPanel(),/data-action-id="set-pendulum"/);
      assert.doesNotMatch(h.actionPanel(),/data-action-id="effect-[01]"/);
      h.chooseDuelAction('set-pendulum',{clickedAt:1000});
      await h.confirmDuelActions();
    }else {
      assert.equal((h.actionPanel().match(/data-action-id="effect-/g)||[]).length,1);
      assert.doesNotMatch(h.actionPanel(),/data-action-id="set-pendulum"/);
      h.chooseDuelAction('effect-0',{clickedAt:1000});
      await h.confirmDuelActions();
      assert.doesNotMatch(h.actionPanel(),/set-pendulum|灵摆发动/);
      await h.chooseDuelAction('effect-1');
    }
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:[command==='set_pendulum'?'set-pendulum':'effect-1']}]);
  }
});

test('pendulum summons use live field position and the active rules while retaining special-summon response IDs',async()=>{
  for(const [masterRule,sequence] of [[5,0],[5,4],[3,6],[3,7]])for(const command of ['pendulum','special']) {
    const h=harness(),pendulum={...nativeCard(0,8,sequence),type:0x1000001},ordinary=nativeCard(0,64,0),calls=[];
    humanDuel(h,{actions:[
      {id:'pendulum-response',kind:'special',label:'特殊召唤',card:pendulum},
      {id:'ordinary-response',kind:'special',label:'特殊召唤',card:ordinary},
    ]});
    h.S.duel.settings={master_rule:masterRule};
    h.S.duel.players[0].zones={spell:[{...pendulum,position:1}]};
    h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
    const html=h.actionPanel();
    assert.match(html,/data-open-context-choice="pendulum"/);
    assert.match(html,/data-open-context-choice="special"/);
    assert.ok(h.S.duel.prompt.actions.every(action=>action.kind==='special'));
    h.openDuelContextChoice(command);
    const expected=command==='pendulum'?'pendulum-response':'ordinary-response',excluded=command==='pendulum'?'ordinary-response':'pendulum-response';
    assert.match(h.actionPanel(),new RegExp(`data-action-id="${expected}"`));
    assert.doesNotMatch(h.actionPanel(),new RegExp(`data-action-id="${excluded}"`));
    assert.deepEqual(copy(h.S.choices),[expected],'one eligible summon response is preselected locally');
    assert.equal(calls.length,0);
    await h.confirmDuelActions();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:[expected]}]);
  }
});

test('face-down cards and slots outside the active pendulum rules stay in ordinary special summon',()=>{
  for(const [masterRule,location,sequence,type,position] of [
    [5,8,0,0x1000001,8],
    [5,8,6,0x1000001,1],
    [3,8,0,0x1000001,1],
    [5,8,0,1,1],
    [5,0x88,0,0x1000001,1],
  ]) {
    const h=harness(),card={...nativeCard(0,location,sequence),type,position:1};
    humanDuel(h,{actions:[{id:'special',kind:'special',label:'特殊召唤',card}]});
    h.S.duel.settings={master_rule:masterRule};
    h.S.duel.players[0].zones={spell:[{...card,position}]};
    assert.match(h.actionPanel(),/data-open-context-choice="special"/);
    assert.doesNotMatch(h.actionPanel(),/data-open-context-choice="pendulum"/);
  }
});

test('a paused AI retains its resume control alongside the global grouped command menu',async()=>{
  const {h}=commandFixture(),calls=[];
  h.S.duel.players[0].ai=true;
  h.S.duel.ai_routes={A:'server'};
  h.S.duel.ai_status={autoplay:true,paused:true,route:'server'};
  h.S.aiPaused=true;
  h.override('driveAI',()=>{});
  h.override('api',async(path,method,body)=>{
    calls.push({path,method,body:copy(body)});
    return {...copy(h.S.duel),ai_status:{...copy(h.S.duel.ai_status),paused:false}};
  });
  const html=h.actionPanel();
  assert.match(html,/AI 已暂停，可手动操作/);
  assert.match(html,/data-ai-pause>继续 AI/);
  assert.match(html,/data-open-context-choice="activate"/);
  assert.match(html,/data-open-context-choice="attack"/);
  h.bindDuelActions();
  await h.node('[data-ai-pause]').click();
  await settleDuelUI();
  assert.deepEqual(calls,[{path:'/api/duels/room-A/ai-control',method:'POST',body:{paused:false}}]);
});
