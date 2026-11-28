/** Custom-room preparation and spectator permissions use the shipping client. */
import test from 'node:test';
import {assert,copy,deferred,harness,opening,flushMicrotasks} from './helpers/client-harness.mjs';
import {renderRoomDirectory,renderCustomRoom,renderRoomCreateForm,roomRulesText,readRoomInvitation,roomInvitationURL,normalizeRoomCode} from '../../../clients/web/room-lobby.js';

const deck=(id,name)=>({id,name,main:[89631139],extra:[],side:[]});
const room=(updates={})=>({id:'ABCDEFG234',code:'ABCDEFG234',name:'好友房间',host_id:'A',status:'waiting',visibility:'public',allow_spectators:true,
  settings:{lp:8000,master_rule:5,starting_hand:5,draw_count:1,no_shuffle:false,turn_order:'random'},version:1,
  players:[{id:'A',name:'房主',deck_name:'青眼',ready:false}],spectators:[],my_role:'player',my_deck_id:'blue',...updates});
function prepared(h,record=room()) {
  h.S.route='room';h.S.duel=null;h.S.room=record;h.S.roomCode=record.code;h.S.roomDeckId='blue';
  h.S.decks=[deck('blue','青眼'),deck('dark','黑魔术师')];
}

test('both home themes and the mode page expose custom rooms without changing computer or model modes',()=>{
  const h=harness();h.S.config.engine_available=true;h.S.academy=[deck('blue','青眼')];
  assert.match(h.context.modesPage(),/data-nav="rooms">自定义对战/);
  for(const theme of ['light','classic']){h.S.theme=theme;assert.match(h.context.homePage(),/data-nav="rooms"/);}
});

test('room invitation links retain the server origin, discard stale query keys, and encode explicit roles',()=>{
  const link=roomInvitationURL(room(),'spectator','https://fight.invalid:8443/path?private=discard#old');
  assert.equal(link,'https://fight.invalid:8443/?room=ABCDEFG234&role=spectator');
  assert.deepEqual(readRoomInvitation(link),{code:'ABCDEFG234',role:'spectator'});
  assert.deepEqual(readRoomInvitation('https://fight.invalid/?room=abcdefg234&role=admin'),{code:'ABCDEFG234',role:'player'});
  assert.equal(normalizeRoomCode('  abcdefg234 '),'ABCDEFG234');
  assert.equal(normalizeRoomCode(link),'ABCDEFG234');assert.equal(readRoomInvitation('broken'),null);
});

test('directory and waiting seats escape user names and never display submitted card lists',()=>{
  const record=room({name:'<script>bad</script>',players:[{id:'A',name:'<img onerror=bad>',ready:false,deck_name:'<b>secret</b>',deck:{main:[12345678]}}]});
  const html=renderRoomDirectory({items:[record]})+renderCustomRoom(record,{userId:'A',decks:[deck('blue','青眼')]});
  assert.match(html,/&lt;script&gt;/);assert.match(html,/&lt;img onerror=bad&gt;/);
  assert.doesNotMatch(html,/<script>|<img onerror=bad>|12345678/);
});

test('room setup exposes full rules and both players must be ready before the host may start',()=>{
  const first=renderCustomRoom(room(),{userId:'A',decks:[deck('blue','青眼')]});
  assert.match(first,/data-room-start disabled/);assert.match(first,/data-room-invite="player"/);assert.match(first,/data-room-invite="spectator"/);
  const ready=room({players:[{id:'A',name:'A',ready:true},{id:'B',name:'B',ready:true}]});
  assert.match(renderCustomRoom(ready,{userId:'A'}),/data-room-start >/);
  assert.doesNotMatch(renderCustomRoom({...ready,my_role:'player',host_id:'A'},{userId:'B'}),/data-room-start/);
  const form=renderRoomCreateForm({decks:[deck('blue','青眼')]});
  for(const field of ['name','deck','visibility','rule','turn-order','lp','hand','draw','watch','no-shuffle'])assert.match(form,new RegExp(`id="room-create-${field}"`));
});

test('custom rooms default to random and publish the configured first turn in directory and room rules',()=>{
  for(const [turnOrder,label] of [['random','随机先后手'],['host','房主先手'],['guest','客人先手']]) {
    const settings={turn_order:turnOrder},record=room({settings});
    assert.match(renderRoomCreateForm({decks:[deck('blue','青眼')],settings}),new RegExp(`<option value="${turnOrder}" selected>${label}</option>`));
    assert.match(roomRulesText(settings),new RegExp(label));
    assert.match(renderRoomDirectory({items:[record]}),new RegExp(label));
    assert.match(renderCustomRoom(record,{userId:'A'}),new RegExp(label));
  }
  assert.match(renderRoomCreateForm(),/<option value="random" selected>随机先后手<\/option>/);
  assert.match(roomRulesText(),/随机先后手/);
});

test('private spectator-only rooms show no player readiness or start controls and obey the spectator setting',()=>{
  const watch=room({visibility:'private',my_role:'spectator',players:[{id:'B',name:'B',ready:true}]});
  const html=renderCustomRoom(watch,{userId:'A'});
  assert.match(html,/私有房间/);assert.match(html,/退出观战席/);assert.doesNotMatch(html,/data-room-ready|data-room-start/);
  const blocked=renderCustomRoom({...watch,my_role:null,allow_spectators:false},{userId:'A'});
  assert.doesNotMatch(blocked,/data-room-join="spectator"|data-room-invite="spectator"/);
});

test('creation sends only custom room rules, deck and invitations, regardless of stored model settings',async()=>{
  const h=harness(),calls=[];prepared(h);h.context.loadBrowserModelConfig=()=>{throw new Error('room read model');};
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return room();});
  h.override('navigate',route=>{h.S.route=route;});
  h.context.openRoomCreate();
  for(const [field,value] of Object.entries({name:'自定义比赛',deck:'dark',visibility:'private',rule:'4','turn-order':'guest',lp:'12000',hand:'4',draw:'2'}))h.node(`#room-create-${field}`).value=value;
  h.node('#room-create-watch').checked=true;h.node('#room-create-no-shuffle').checked=true;
  await h.node('#room-create-form').dispatch('submit');
  assert.deepEqual(calls,[{path:'/api/rooms',method:'POST',body:{name:'自定义比赛',deck_id:'dark',visibility:'private',allow_spectators:true,presentation_sync:true,loading_resources:true,
    settings:{turn_order:'guest',master_rule:4,lp:12000,starting_hand:4,draw_count:2,no_shuffle:true}}}]);
  assert.equal(h.S.route,'room');assert.equal(h.S.room.code,'ABCDEFG234');assert.equal(h.S.activeRoomId,'ABCDEFG234');assert.equal(h.storage.has('ygo.A.custom-room'),false);
});

test('cancelled creation retains its new room for return without forcing navigation',async()=>{
  const h=harness(),pending=deferred();prepared(h);h.S.route='rooms';
  h.override('api',()=>pending.promise);h.override('navigate',()=>{throw new Error('cancelled create changed page');});
  h.context.openRoomCreate();
  const form=h.node('#room-create-form'),work=form.dispatch('submit');form.isConnected=false;
  pending.resolve(room());await work;
  assert.equal(h.S.route,'rooms');assert.equal(h.S.activeRoomId,'ABCDEFG234');
  assert.equal(h.storage.has('ygo.A.custom-room'),false);
});

test('guest invitation is preserved across authentication before entering the requested room',async()=>{
  const h=harness(),entered=[];h.S.user=null;h.S.route='login';h.S.duel=null;
  await h.context.openCustomRoom('abcdefg234',{invitedRole:'spectator'});
  assert.deepEqual(copy(h.S.pendingRoomInvite),{code:'ABCDEFG234',role:'spectator'});
  let callbacks;
  h.override('bindAuthForm',(_root,options)=>{callbacks=options;return ()=>{};});
  h.override('loadClientCatalogs',async()=>{});h.override('loadUserData',async()=>{});h.override('loadPreferences',async()=>{});
  h.override('openCustomRoom',async(...args)=>entered.push(copy(args)));
  h.bindAuth();await callbacks.onSuccess({user:{id:'A',username:'A'}});
  assert.deepEqual(entered,[['ABCDEFG234',{invitedRole:'spectator'}]]);assert.equal(h.S.pendingRoomInvite,null);
});

test('session bootstrap stores a guest invitation without fetching any gameplay data',async()=>{
  const h=harness(),calls=[];h.S.user=null;h.S.duel=null;h.context.location.href='http://game.invalid/?room=ABCDEFG234&role=spectator';
  h.override('api',async path=>{calls.push(path);return {user:null};});await h.init();
  assert.deepEqual(calls,['/api/session','/api/cache-manifest']);assert.deepEqual(copy(h.S.pendingRoomInvite),{code:'ABCDEFG234',role:'spectator'});assert.equal(h.S.route,'login');
});

test('logged-in invitation preview makes no join mutation until the user chooses a seat',async()=>{
  const h=harness(),calls=[];prepared(h);h.override('navigate',route=>{h.S.route=route;});
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return room({my_role:null,my_deck_id:null});});
  await h.context.openCustomRoom('abcdefg234',{invitedRole:'spectator'});
  assert.deepEqual(calls,[{path:'/api/rooms/ABCDEFG234',method:'GET'}]);assert.equal(h.S.roomInvitedRole,'spectator');
});

test('player joins send their selected deck while viewers never submit a deck or readiness',async()=>{
  for(const role of ['player','spectator']){
    const h=harness(),calls=[];prepared(h,room({my_role:null,my_deck_id:null}));h.node('#room-player-deck').value='dark';
    h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return room({my_role:role});});
    await h.context.joinCustomRoom(role);
    assert.deepEqual(calls,[{path:'/api/rooms/ABCDEFG234/join',method:'POST',body:{role,loading_resources:true,...(role==='player'?{deck_id:'dark'}:{})}}]);
  }
});

test('changing a joined player deck immediately clears readiness and the next ready call keeps that deck',async()=>{
  const h=harness(),calls=[];prepared(h);
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return room({my_deck_id:body.deck_id || 'dark',players:[{id:'A',name:'A',ready:body.ready}]});});
  h.context.bindCustomRooms();h.node('#room-player-deck').value='dark';await h.node('#room-player-deck').dispatch('change');await flushMicrotasks();
  assert.equal(h.S.room.my_deck_id,'dark');assert.equal(h.S.room.players[0].ready,false);
  await h.context.readyCustomRoom();
  assert.deepEqual(calls,[{path:'/api/rooms/ABCDEFG234/ready',method:'PUT',body:{ready:false,deck_id:'dark'}},{path:'/api/rooms/ABCDEFG234/ready',method:'PUT',body:{ready:true,loading_resources:true}}]);
});

test('an old room read cannot transplant its membership after account change',async()=>{
  const h=harness(),pending=deferred();prepared(h);h.override('api',()=>pending.promise);
  const work=h.context.refreshCustomRoom();h.clearAccountState();h.switchAccount('B');
  pending.resolve(room());await work;
  assert.equal(h.S.room,null);assert.equal(h.S.activeRoomId,null);assert.equal(h.storage.has('ygo.B.custom-room'),false);
});

test('an old room read cannot restore stale readiness after leaving and reopening its page',async()=>{
  const h=harness(),pending=deferred();prepared(h);h.override('api',()=>pending.promise);
  const work=h.context.refreshCustomRoom();
  h.context.stopRoomPoll();h.S.route='home';h.S.route='room';
  h.S.room=room({version:2,players:[{id:'A',name:'A',ready:true}]});
  pending.resolve(room({version:1}));await work;
  assert.equal(h.S.room.version,2);assert.equal(h.S.room.players[0].ready,true);
  assert.equal(h.context.applyCustomRoom(room({version:1})),false);assert.equal(h.S.room.version,2);
});

test('a start response preserves membership without opening a duel after navigation away',async()=>{
  const h=harness(),pending=deferred(),calls=[];prepared(h);
  h.override('api',async(path)=>{calls.push(path);return pending.promise;});
  h.override('openDuel',async()=>{throw new Error('late start opened duel');});
  const work=h.context.customRoomMutation('start');h.context.stopRoomPoll();h.S.route='home';
  pending.resolve(room({status:'playing',duel_id:'late-native',version:2}));await work;
  assert.deepEqual(calls,['/api/rooms/ABCDEFG234/start']);assert.equal(h.S.route,'home');
  assert.equal(h.S.activeRoomId,'ABCDEFG234');assert.equal(h.S.roomBusy,false);
});

test('a native duel fetch cannot reopen the room after the user navigates away',async()=>{
  const h=harness(),pending=deferred();prepared(h,room({status:'playing',duel_id:'late-native'}));
  h.override('api',()=>pending.promise);h.override('openDuel',async()=>{throw new Error('late native fetch opened duel');});
  const work=h.context.enterCustomRoomDuel();h.context.stopRoomPoll();h.S.route='home';
  pending.resolve({...opening('late-native'),mode:'custom'});await work;
  assert.equal(h.S.route,'home');assert.equal(h.timers.size,0);
});

test('transient native opening failures restart room polling so the next update can recover',async()=>{
  const h=harness();prepared(h,room({status:'playing',duel_id:'native-retry'}));
  h.override('api',async()=>{throw new Error('temporary connection failure');});
  await assert.rejects(h.context.enterCustomRoomDuel(),/temporary connection failure/);
  assert.equal(h.S.route,'room');assert.equal([...h.timers.values()].filter(timer=>timer.delay===2000).length,1);
});

test('room mutation failures retain the seats, show the reason and permit another attempt',async()=>{
  const h=harness();prepared(h);h.override('api',async()=>{throw new Error('对手尚未准备');});
  await assert.rejects(h.context.customRoomMutation('start'),/对手尚未准备/);
  assert.equal(h.S.room.status,'waiting');assert.equal(h.S.roomBusy,false);assert.equal(h.S.roomError,'对手尚未准备');
});

test('a started custom room opens the correct native duel and preserves its room reference',async()=>{
  const h=harness(),calls=[],opened=[];prepared(h);
  const active=room({status:'playing',duel_id:'native-custom'});
  h.override('api',async path=>{calls.push(path);return path.startsWith('/api/rooms/')?active:{...opening('native-custom'),mode:'custom',custom_room_id:active.code};});
  h.override('openDuel',async(id,state)=>opened.push({id,state:copy(state)}));
  await h.context.refreshCustomRoom();
  assert.deepEqual(calls,['/api/rooms/ABCDEFG234','/api/duels/native-custom']);assert.equal(opened[0].id,'native-custom');assert.equal(h.S.activeRoomId,active.code);
});

test('spectator state cannot trigger model, response, pause or presentation writes even if its prompt is malformed',async()=>{
  const h=harness(),calls=[];
  h.S.duel={...opening(),mode:'custom',spectator:true,custom_room_id:'ABCDEFG234',presentation_sync:true,ai_status:{autoplay:true},prompt:{...opening().prompt,kind:16,actions:[{id:'pass',kind:'pass'}]}};
  h.override('api',async(...args)=>{calls.push(args);throw new Error('spectator attempted write');});
  h.override('mountDuelPresentationSync',()=>{throw new Error('spectator mounted write lease');});
  await h.driveAI();await h.submitActions(['pass']);await h.setDuelAIPaused(false);h.maybeAutoChain();h.context.ensureDuelPresentationSync();
  h.S.choices=[];h.toggleActionChoice('pass');h.chooseDuelAction('pass');h.confirmDuelActions();
  assert.deepEqual(calls,[]);assert.equal(h.context.promptIsAI(),false);assert.equal(h.context.actionPanel(),'');
  assert.deepEqual(copy(h.S.choices),[]);
  assert.equal(h.context.duelPlaybackCondition(),'Watch');assert.equal(h.context.duelHasPlaybackControls(),true);
});

test('restored custom duel invitations obey the server spectator permission without a cached lobby',()=>{
  const h=harness();h.S.room=null;h.S.duel={...opening(),mode:'custom',custom_room_id:'ABCDEFG234',allow_spectators:false};
  h.context.showCustomRoomInvites();assert.match(h.node('#modal-root').innerHTML,/未开放观战/);
  assert.doesNotMatch(h.node('#modal-root').innerHTML,/data-room-invite="spectator"/);
  h.S.duel.allow_spectators=true;h.context.showCustomRoomInvites();assert.match(h.node('#modal-root').innerHTML,/data-room-invite="spectator"/);
});

test('spectator exit only leaves its room and never surrenders either native player',async()=>{
  const h=harness(),calls=[];h.S.duel={...opening(),spectator:true,mode:'custom',custom_room_id:'ABCDEFG234'};
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return room({my_role:null});});
  h.override('navigate',route=>{h.S.route=route;});await h.context.surrender();
  assert.deepEqual(calls,[{path:'/api/rooms/ABCDEFG234/leave',method:'POST',body:{}}]);assert.equal(h.S.duel,null);assert.equal(h.S.route,'rooms');
});

test('an old leave response cannot clear membership in a newly opened room',async()=>{
  const h=harness(),pending=deferred();prepared(h);h.override('api',()=>pending.promise);
  const work=h.context.leaveCustomRoom();
  h.context.applyCustomRoom(room({id:'BCDEFGH345',code:'BCDEFGH345'}));
  pending.resolve(room({my_role:null}));await work;
  assert.equal(h.S.roomCode,'BCDEFGH345');assert.equal(h.S.activeRoomId,'BCDEFGH345');
  assert.equal(h.storage.has('ygo.A.custom-room'),false);
});

test('copying a viewer invitation falls back to selectable text when clipboard access is unavailable',async()=>{
  const h=harness();prepared(h);await h.context.copyCustomRoomInvite('spectator');
  assert.match(h.node('#modal-root').innerHTML,/room=ABCDEFG234&amp;role=spectator/);
  assert.match(h.node('#modal-root').innerHTML,/id="room-invite-link"/);assert.equal(h.node('#room-invite-link').focused,true);
});
