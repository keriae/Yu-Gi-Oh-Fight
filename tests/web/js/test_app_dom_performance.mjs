/** Exercise DOM reuse against the shipping app, including binding lifetimes. */
import test from 'node:test';
import vm from 'node:vm';
import {assert, copy, harness, humanDuel, nativeCard, nativeSettingsModule, settleDuelUI} from './helpers/client-harness.mjs';

function humanUI(prompt={kind:15,min:1,max:1,actions:[{id:'pick',label:'青眼白龙',card:nativeCard()}]}) {
  const h=harness();humanDuel(h,prompt);
  h.S.duel.mode='custom';h.S.duel.players.forEach(player=>player.ai=false);
  h.override('layoutCurrentDuelPopup',()=>{});
  return h;
}
function observePanel(h,{realBindings=false}={}) {
  const panel=h.node('#action-panel');let markup='',writes=0,bindings=0;
  Object.defineProperty(panel,'innerHTML',{configurable:true,get:()=>markup,set(value){markup=value;writes++;}});
  h.override('bindDuelActions',()=>{bindings++;if(realBindings)h.bindDuelActions();});
  return {panel,get markup(){return markup;},get writes(){return writes;},get bindings(){return bindings;}};
}

test('thumbnail settings retain renderer defaults and malformed-value behavior without normalizing the whole schema',()=>{
  const h=humanUI();let normalizations=0;
  h.override('rendererOptions',()=>{normalizations++;throw new Error('thumbnail rebuilt the complete schema');});
  for(const values of [undefined,null,{}, {CardLanguage:null,CardStyle:null},{CardLanguage:'en-US'},
    {CardStyle:'RUSH_DUEL'},{CardLanguage:'ja-JP',CardStyle:'OCG_TCG'},
    {CardLanguage:'',CardStyle:''},{CardLanguage:0,CardStyle:false},{CardLanguage:'invalid',CardStyle:'invalid'}]) {
    h.S.preferences.client_settings=values;
    const settings=nativeSettingsModule.rendererOptions(values||{}),expected=h.context.cardImageURL(89631139,
      {locale:settings.card_language,style:settings.card_style,width:352});
    assert.equal(h.context.cardGridImageURL(89631139),expected,JSON.stringify(values));
  }
  for(let i=0;i<120;i++)h.context.imageCard(10000+i);
  assert.equal(normalizations,0);
});

test('100 unchanged 120-card panel updates preserve DOM and bindings with one renderer call per panel',()=>{
  const h=humanUI({kind:15,min:1,max:1,actions:Array.from({length:120},(_,index)=>({
    id:String(index),label:'卡片 '+index,card:{...nativeCard(0,16,index),code:10000+index,name:'卡片 '+index},
  }))}),observed=observePanel(h),renderer=h.context.rendererOptions;
  let normalizations=0,layouts=0,hintWrites=0,hint='';
  h.override('rendererOptions',(...args)=>{normalizations++;return renderer(...args);});
  h.override('layoutCurrentDuelPopup',()=>layouts++);
  Object.defineProperty(h.node('#native-prompt-hint'),'textContent',{configurable:true,get:()=>hint,set(value){hint=value;hintWrites++;}});
  for(let i=0;i<100;i++)h.updateActionPanel();
  assert.equal(observed.writes,1);assert.equal(observed.bindings,1);
  assert.equal(normalizations,100);assert.equal(layouts,100);assert.equal(hintWrites,1);
  assert.match(observed.markup,/data-action-id="119"/);
});

for(const [name,change] of [
  ['prompt ID',h=>h.S.duel.prompt.id='next'],
  ['prompt object',h=>h.S.duel.prompt={...h.S.duel.prompt}],
  ['actions array',h=>h.S.duel.prompt.actions=[...h.S.duel.prompt.actions]],
  ['prompt kind',h=>h.S.duel.prompt.kind=16],
  ['prompt player',h=>h.S.duel.prompt.player='B'],
  ['prompt controller',h=>h.S.duel.prompt.controller='B'],
  ['account epoch',h=>h.S.accountEpoch++],
  ['account user',h=>h.S.user={id:'B',username:'B'}],
  ['duel epoch',h=>h.S.duelEpoch++],
  ['room',h=>h.S.duel.id='room-B'],
  ['viewer side',h=>h.S.duel.board={viewer_side:1}],
  ['spectator role',h=>h.S.duel.spectator=true],
  ['phase',h=>h.S.duel.phase='战斗阶段'],
  ['academy ID',h=>h.S.duel.academy_id='other-lesson'],
  ['guide definition',h=>h.S.academy=[{id:'lesson',name:'新版教程'}]],
])test(`same markup rebinds when ${name} changes`,()=>{
  const h=humanUI(),observed=observePanel(h);
  h.S.duel.academy_id='lesson';h.S.academy=[{id:'lesson',name:'教程'}];
  h.override('actionPanel',()=>'<button data-action-id="pick">选择</button>');
  h.updateActionPanel();h.updateActionPanel();assert.equal(observed.writes,1);
  change(h);h.updateActionPanel();h.updateActionPanel();
  assert.equal(observed.writes,2);assert.equal(observed.bindings,2);
});

for(const [name,change] of [
  ['card reference',h=>h.S.contextRef={...h.S.contextRef}],
  ['action group',h=>h.S.contextActions=[...h.S.contextActions]],
  ['card operation',h=>h.S.contextCardKind='activate'],
  ['chain effects',h=>h.S.chainEffectActions=['effect']],
])test(`idle context rebinds when its ${name} changes`,()=>{
  const h=humanUI({kind:11,actions:[{id:'pick',kind:'special',label:'选择',card:nativeCard()}]}),observed=observePanel(h);
  h.S.contextRef={player:0,location:2,sequence:0,zone:'hand'};
  h.S.contextActions=['pick'];h.S.contextCardKind='special';
  h.override('actionPanel',()=>'<button data-action-id="pick">选择</button>');
  h.updateActionPanel();change(h);h.updateActionPanel();h.updateActionPanel();
  assert.equal(observed.writes,2);assert.equal(observed.bindings,2);
});

test('selection, action ordering and resource settings rebuild changed markup',()=>{
  const h=humanUI({kind:15,min:1,max:2,actions:[0,1].map(sequence=>({id:String(sequence),label:'卡片 '+sequence,card:nativeCard(0,2,sequence)}))}),observed=observePanel(h);
  h.S.preferences.client_settings={};
  h.updateActionPanel();h.S.choices=['0'];h.updateActionPanel();
  assert.match(observed.markup,/data-action-id="0" class="selected"/);
  h.S.duel.prompt.actions.reverse();h.updateActionPanel();
  assert.ok(observed.markup.indexOf('data-action-id="1"')<observed.markup.indexOf('data-action-id="0"'));
  h.S.preferences.client_settings.CardLanguage='en-US';h.updateActionPanel();
  h.S.preferences.client_settings.CardStyle='RUSH_DUEL';h.updateActionPanel();
  assert.equal(observed.writes,5);assert.equal(observed.bindings,5);
});

test('a retained card button reads the current same-ID action payload',async()=>{
  const h=humanUI({kind:15,min:1,max:1,actions:[{id:'pick',label:'青眼白龙',card:nativeCard()},
    {id:'other',label:'其他卡片',card:nativeCard(0,2,1)}]}),observed=observePanel(h,{realBindings:true}),button=h.node('retained-card'),inspected=[];
  h.override('playDuelSound',()=>{});
  button.dataset.actionId='pick';h.queryLists.set('[data-action-id]',[button]);
  h.override('inspectSceneCard',async(code,_automatic,card)=>inspected.push({code,sequence:card.sequence}));
  h.updateActionPanel();const callback=button.onclick;
  h.S.duel.prompt.actions[0]={...h.S.duel.prompt.actions[0],card:{...nativeCard(),sequence:5}};
  h.updateActionPanel();assert.equal(observed.writes,1);assert.equal(button.onclick,callback);
  await button.click();await settleDuelUI();
  assert.deepEqual(inspected,[{code:89631139,sequence:5}]);assert.deepEqual(copy(h.S.choices),['pick']);
});

test('detached old prompt and idle-context callbacks cannot submit current operations',async()=>{
  for(const contextChange of [false,true]) {
    const h=humanUI({kind:contextChange?11:13,actions:[{id:'pick',kind:'yes',label:'确认'}]}),observed=observePanel(h,{realBindings:true}),button=h.node('old-button'),chosen=[];
    button.dataset.actionId='pick';h.queryLists.set('[data-action-id]',[button]);
    h.override('actionPanel',()=>'<button data-action-id="pick">确认</button>');
    h.override('chooseDuelAction',id=>chosen.push(id));
    if(contextChange){h.S.contextRef={player:0,zone:'hand'};h.S.contextActions=['pick'];}
    h.updateActionPanel();const old=button.onclick;
    if(contextChange)h.S.contextRef={player:0,zone:'grave'};else h.S.duel.prompt.id='new-prompt';
    h.updateActionPanel();await old({preventDefault(){}});assert.deepEqual(chosen,[]);
    await button.click();assert.deepEqual(chosen,['pick']);assert.equal(observed.bindings,2);
  }
});

test('current phase buttons created by layout are bound once and a phase change binds the new close control',async()=>{
  const h=humanUI({kind:11,actions:[{id:'end',kind:'end',label:'结束回合'}]}),observed=observePanel(h,{realBindings:true}),one=h.node('phase-main1'),two=h.node('phase-battle'),closed=[];
  h.S.actionOpen=true;
  h.override('actionPanel',()=>'<button data-action-id="end">结束回合</button>');
  h.override('closeDuelContext',()=>closed.push(h.S.duel.phase));
  h.override('layoutCurrentDuelPopup',()=>h.queryLists.set('[data-close-duel-phase]',[h.S.duel.phase==='战斗阶段'?two:one]));
  h.updateActionPanel();const first=one.onclick;h.updateActionPanel();assert.equal(one.onclick,first);
  await one.click();h.S.duel.phase='战斗阶段';h.updateActionPanel();await two.click();
  assert.deepEqual(closed,['主要阶段1','战斗阶段']);assert.equal(observed.bindings,2);
});

test('confirmation holds its Finish control across prompt advancement and rebuilds for owner or event changes',()=>{
  const h=humanUI(),observed=observePanel(h);
  h.S.duelConfirmEvent={id:1,type:'confirm',count:1,cards:[{card:nativeCard()}]};
  h.updateActionPanel();h.S.duel.prompt={...h.S.duel.prompt,id:'next',actions:[]};h.updateActionPanel();
  assert.equal(observed.writes,1);assert.match(observed.markup,/data-finish-confirmation/);
  h.S.duelConfirmEvent={...h.S.duelConfirmEvent};h.updateActionPanel();assert.equal(observed.writes,2);
  h.S.accountEpoch++;h.updateActionPanel();assert.equal(observed.writes,3);
  h.S.popupFieldHidden=true;h.updateActionPanel();assert.match(observed.markup,/data-return-selection/);
  assert.equal(observed.writes,4);assert.equal(observed.bindings,4);
});

test('autonomous AI keeps its duel-level controls across engine prompts but invalidates on account changes',()=>{
  const h=humanUI(),observed=observePanel(h);
  h.override('autonomousDuelAI',()=>true);h.override('duelOwnAI',()=>true);
  h.override('actionPanel',()=>'<button data-ai-pause>暂停 AI</button>');
  h.updateActionPanel();h.S.duel.prompt={...h.S.duel.prompt,id:'next',actions:[]};h.updateActionPanel();
  assert.equal(observed.writes,1);h.S.accountEpoch++;h.updateActionPanel();assert.equal(observed.writes,2);
});

test('retained DOM keeps scroll and focus without writing or refocusing existing elements',()=>{
  const h=humanUI(),observed=observePanel(h),button=h.node('focused-card'),list=h.node('.prompt-actions');
  let focusCalls=0,scrollWrites=0,left=100,top=18;
  button.dataset.actionId='pick';observed.panel.contains=target=>target===button;
  h.queryLists.set('#action-panel [data-action-id]',[button]);
  for(const name of ['scrollLeft','scrollTop'])Object.defineProperty(list,name,{configurable:true,
    get:()=>name==='scrollLeft'?left:top,set:value=>{scrollWrites++;if(name==='scrollLeft')left=value;else top=value;}});
  h.updateActionPanel();h.context.document.activeElement=button;button.focus=()=>focusCalls++;
  for(let i=0;i<10;i++)h.updateActionPanel();
  assert.equal(observed.writes,1);assert.equal(scrollWrites,0);assert.equal(focusCalls,0);
  assert.equal(left,100);assert.equal(top,18);assert.equal(h.context.document.activeElement,button);
});

for(const stage of ['layout','binding'])test(`failed ${stage} refresh retries decoration and binding`,()=>{
  const h=humanUI(),observed=observePanel(h);let attempts=0;
  h.override(stage==='layout'?'layoutCurrentDuelPopup':'bindDuelActions',()=>{if(++attempts===1)throw new Error('transient '+stage);});
  assert.throws(()=>h.updateActionPanel(),/transient/);h.updateActionPanel();h.updateActionPanel();
  assert.equal(attempts,stage==='layout'?3:2);assert.equal(observed.writes,2);
});

test('retained scene render initializes the guide and updates the existing scene without building discarded page HTML',()=>{
  const h=humanUI();let pages=0,updates=0,guides=0,bindings=0;
  h.setScene({update(){updates++;},setSelection(){}});
  h.S.duel.academy_id='lesson';h.S.academy=[{id:'lesson',name:'教程',steps:[]}];
  h.override('duelPage',()=>{pages++;throw new Error('discarded duel page');});
  const guide=h.context.currentDuelGuide;
  h.override('currentDuelGuide',(...args)=>{guides++;return guide(...args);});
  vm.runInContext('duelControls=__controls;',Object.assign(h.context,{__controls:{setGuide(options){bindings++;assert.equal(options.deck.id,'lesson');}}}));
  h.override('updateActionPanel',h.updateActionPanel);
  for(const name of ['updateDuelClock','updateDuelPlaybackControls','refreshDuelInspector','ensureDuelPresentationSync','updateDuelLog','updateFieldMusic','maybeAutoChain','updateDuelResult'])h.override(name,()=>{});
  h.override('applyClientResourceSettings',()=>{});
  h.render();h.render();
  assert.equal(pages,0);assert.equal(updates,2);assert.ok(guides>=2);assert.equal(bindings,1);
  assert.equal(h.S.duelGuideState.deckId,'lesson');
  assert.doesNotMatch(h.node('#native-duel-hud').innerHTML,/data-action-id|data-close-duel-phase|data-open-context-choice|data-close-duel-context/);
});

function observeDuelRefresh(h,{scene=true,cutins=true}={}) {
  const scenes=[],cutinStates=[];
  h.setScene(scene?{update(state){scenes.push(state);},setSelection(){}}:null);
  h.context.__cutins=cutins?{update(state,options){cutinStates.push({state,options});}}:null;
  vm.runInContext('duelCutins=__cutins;',h.context);
  for(const name of ['updateDuelClock','updateDuelConnectionStatus','refreshDuelInspector','ensureDuelPresentationSync',
    'updateDuelPlaybackControls','updateActionPanel','updateDuelLog','updateFieldMusic','maybeAutoChain','updateDuelResult'])h.override(name,()=>{});
  let normalizations=0;const renderer=h.context.rendererOptions;
  h.override('rendererOptions',(...args)=>{normalizations++;return renderer(...args);});
  return {scenes,cutinStates,get normalizations(){return normalizations;}};
}

test('each duel refresh shares one settings result between scene options and cutins, without caching across refreshes',()=>{
  const h=humanUI(),observed=observeDuelRefresh(h);
  h.S.preferences.client_settings={scene_3d:true,scene_id:'duel-city',FPS:60,DuelEffect:true,DuelSummon:false,DuelCutin:false};
  h.context.updateDuelDOM();
  assert.equal(observed.normalizations,1);
  assert.equal(observed.scenes[0].scene_enabled,true);assert.equal(observed.scenes[0].animations_enabled,true);
  assert.equal(observed.scenes[0].presentation,observed.cutinStates[0].options.presentation);
  h.S.preferences.client_settings.FPS=120;h.S.preferences.client_settings.DuelEffect=false;
  h.context.updateDuelDOM();
  assert.equal(observed.normalizations,2);assert.equal(observed.scenes[1].frame_limit,120);
  assert.equal(observed.scenes[1].animations_enabled,false);assert.equal(observed.cutinStates[1].state.animations_enabled,false);
  assert.notEqual(observed.scenes[0].presentation,observed.scenes[1].presentation);
});

test('a live settings draft retains its preview options while saved settings still own scene and cutin presentation',()=>{
  const h=humanUI(),observed=observeDuelRefresh(h);
  h.S.preferences.client_settings={scene_3d:true,scene_id:'duel-city',FPS:60,DuelEffect:true};
  h.S.nativeSettings={values:{scene_3d:false,scene_id:'ancient-egypt',FPS:120,DuelEffect:false,DuelSummon:false,DuelCutin:false}};
  h.context.updateDuelDOM();
  const scene=observed.scenes[0];
  assert.equal(observed.normalizations,2);assert.equal(scene.scene_enabled,false);assert.equal(scene.scene_3d,true);
  assert.equal(scene.scene_id,'ancient-egypt');assert.equal(scene.frame_limit,60);assert.equal(scene.animations_enabled,false);
  assert.equal(scene.presentation.effect,true);assert.equal(observed.cutinStates[0].options.presentation.effect,true);
  h.S.nativeSettings.values=h.S.preferences.client_settings;h.context.updateDuelDOM();
  assert.equal(observed.normalizations,3);
});

test('absent saved settings retain legacy option fallbacks and nullish renderer defaults',()=>{
  for(const preferences of [undefined,null]) {
    const h=humanUI(),observed=observeDuelRefresh(h);
    h.S.preferences.client_settings=preferences;
    h.S.options={scene_3d:false,scene_id:'ancient-egypt',animations:false,frame_limit:144};
    h.context.updateDuelDOM();const scene=observed.scenes[0],defaults=nativeSettingsModule.rendererOptions();
    assert.equal(observed.normalizations,1);assert.equal(scene.scene_enabled,false);assert.equal(scene.scene_id,'ancient-egypt');
    assert.equal(scene.animations_enabled,false);assert.equal(scene.frame_limit,defaults.frame_limit);
    assert.deepEqual(copy(scene.presentation),defaults.presentation);
  }
});

test('switching duel to spectator playback resolves Watch settings on the next refresh',()=>{
  const h=humanUI(),observed=observeDuelRefresh(h);
  h.S.preferences.client_settings={DuelEffect:true,DuelSummon:false,DuelCutin:false,WatchEffect:false,WatchSummon:false,WatchCutin:false};
  h.context.updateDuelDOM();assert.equal(observed.scenes[0].condition,'Duel');assert.equal(observed.scenes[0].animations_enabled,true);
  h.S.duel.spectator=true;h.context.updateDuelDOM();
  assert.equal(observed.normalizations,2);assert.equal(observed.scenes[1].condition,'Watch');
  assert.equal(observed.scenes[1].animations_enabled,false);assert.equal(observed.cutinStates[1].options.presentation.effect,false);
});

test('refreshing a duel without a mounted scene or cutins does not normalize unused renderer settings',()=>{
  const h=humanUI(),observed=observeDuelRefresh(h,{scene:false,cutins:false});
  h.S.preferences.client_settings={};h.context.updateDuelDOM();
  assert.equal(observed.normalizations,0);assert.equal(observed.scenes.length,0);assert.equal(observed.cutinStates.length,0);
});

test('unchanged HUD source preserves rewritten portrait URLs, translated text and LP animation styles',()=>{
  const h=humanUI();observeDuelRefresh(h);
  h.S.duel.players.forEach(player=>player.lp=8000);
  h.setScene({update(){},presentedLifePoints:[8000,8000]});
  const hud=h.node('#native-duel-hud');let html='',writes=0,portrait,lp;
  Object.defineProperty(hud,'innerHTML',{configurable:true,get:()=>html,set(value){
    html=value;writes++;portrait={src:'/portrait.png'};lp={text:'8000',style:{}};
  }});
  h.context.updateDuelDOM();const initialPortrait=portrait,initialLP=lp;
  portrait.src='blob:cached-portrait';lp.style={transform:'scale(1.3)',color:'rgb(226, 147, 135)'};
  html=html.replace('回合','Turn');
  for(let i=0;i<10;i++)h.context.updateDuelDOM();
  assert.equal(writes,1);assert.equal(portrait,initialPortrait);assert.equal(lp,initialLP);
  assert.equal(portrait.src,'blob:cached-portrait');assert.match(html,/Turn/);
  assert.equal(lp.style.transform,'scale(1.3)');assert.equal(lp.style.color,'rgb(226, 147, 135)');
});

test('HUD refresh invalidates on visible player, avatar, turn, phase and presented-LP changes, even at the same revision',()=>{
  const h=humanUI();observeDuelRefresh(h);
  const scene={update(){},presentedLifePoints:[8000,8000]};h.setScene(scene);
  const hud=h.node('#native-duel-hud');let html='',writes=0;
  Object.defineProperty(hud,'innerHTML',{configurable:true,get:()=>html,set:value=>{html=value;writes++;}});
  h.context.updateDuelDOM();
  for(const change of [
    ()=>h.S.duel.players[0].name='新玩家名',
    ()=>h.S.duel.players[0].appearance={face:{image:'/new-face.png'}},
    ()=>h.S.duel.turn++,
    ()=>h.S.duel.phase='战斗阶段',
    ()=>scene.presentedLifePoints[0]=7123,
  ]){change();h.context.updateDuelDOM();}
  assert.equal(writes,6);assert.match(html,/新玩家名/);assert.match(html,/new-face\.png/);
  assert.match(html,/战斗阶段/);assert.match(html,/>7123</);
});

test('replacement HUD nodes paint identical source and failed HUD writes can retry',()=>{
  const h=humanUI();observeDuelRefresh(h);
  h.context.updateDuelDOM();const replacement=h.node('replacement-hud'),query=h.context.document.querySelector;
  h.context.document.querySelector=selector=>selector==='#native-duel-hud'?replacement:query(selector);
  let writes=0,html='';
  Object.defineProperty(replacement,'innerHTML',{configurable:true,get:()=>html,set(value){
    if(++writes===1)throw new Error('transient HUD write');html=value;
  }});
  assert.throws(()=>h.context.updateDuelDOM(),/transient HUD write/);
  h.context.updateDuelDOM();h.context.updateDuelDOM();
  assert.equal(writes,2);assert.match(html,/data-hud-player=/);
});

test('a retained HUD still corrects operation status changed by a separate activity update',()=>{
  const h=humanUI();observeDuelRefresh(h);
  h.override('updateActionPanel',h.updateActionPanel);h.override('bindDuelActions',()=>{});
  const hud=h.node('#native-duel-hud'),operation=h.node('#native-duel-operation-status');let writes=0,html='';
  Object.defineProperty(hud,'innerHTML',{configurable:true,get:()=>html,set:value=>{html=value;writes++;}});
  h.context.updateDuelDOM();const activity=h.context.currentDuelActivity();
  operation.textContent='旧状态';operation.dataset.side='stale';operation.dataset.kind='stale';
  h.context.updateDuelDOM();
  assert.equal(writes,1);assert.equal(operation.textContent,activity.label);
  assert.equal(operation.dataset.side,activity.side);assert.equal(operation.dataset.kind,activity.kind);
});
