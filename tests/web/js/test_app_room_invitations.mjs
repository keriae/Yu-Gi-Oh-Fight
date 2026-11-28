/** Username invitations use real client actions and account-safe heartbeat updates. */
import test from 'node:test';
import {assert,copy,deferred,harness,opening} from './helpers/client-harness.mjs';
import {renderRoomDirectory,renderCustomRoom,renderRoomInvitationList} from '../../../clients/web/room-lobby.js';

const deck=(id,name)=>({id,name,main:[89631139],extra:[],side:[]});
const invite=(updates={})=>({id:'invite-A',room_id:'ABCDEFG234',code:'ABCDEFG234',room_name:'好友房间',role:'player',status:'pending',inviter:{id:'B',username:'unique_b',name:'昵称可重复'},recipient:{id:'A',username:'unique_a',name:'昵称可重复'},created_at:1,expires_at:301,...updates});
const room=(updates={})=>({id:'ABCDEFG234',code:'ABCDEFG234',name:'好友房间',host_id:'A',status:'waiting',visibility:'public',allow_spectators:true,settings:{lp:8000,master_rule:5},version:1,players:[{id:'A',name:'A',deck_name:'青眼',ready:false}],spectators:[],my_role:'player',my_deck_id:'blue',...updates});
function prepared(h) {
  h.S.route='room';h.S.duel=null;h.S.room=room();h.S.roomCode='ABCDEFG234';h.S.roomDeckId='blue';h.S.decks=[deck('blue','青眼'),deck('dark','黑魔术师')];h.S.selectedDeck='blue';
}

test('custom play occupies the fifth shared preparation tab and tab navigation never persists an invalid battle mode',async()=>{
  const h=harness();prepared(h);h.S.route='battle';h.S.battleMode='match';const calls=[];
  const html=h.context.battleSetupPage();
  assert.ok(html.indexOf('data-battle-tab="match"')<html.indexOf('data-battle-tab="custom"'));
  assert.equal((html.match(/data-battle-tab=/g)||[]).length,5);
  for(const page of [renderRoomDirectory(),renderCustomRoom(room(),{userId:'A'})])assert.match(page,/data-battle-tab="custom" class="active" aria-pressed="true"/);
  const button=h.node('[custom-tab]');button.dataset.battleTab='custom';h.queryLists.set('[data-battle-tab]',[button]);
  h.override('navigate',route=>{calls.push(route);h.S.route=route;});h.override('api',()=>{throw new Error('custom persisted as engine mode');});
  h.context.bindPage();button.onclick();assert.deepEqual(calls,['rooms']);assert.equal(h.S.battleMode,'match');
});

test('only the host can invite by username and cards escape all public names',()=>{
  const host=renderCustomRoom(room(),{userId:'A',inviteUsername:'<b>unique_b</b>'});
  assert.match(host,/id="room-invite-username"/);assert.match(host,/用户名/);assert.doesNotMatch(host,/注册用户名|唯一注册/);assert.match(host,/&lt;b&gt;unique_b&lt;\/b&gt;/);
  assert.doesNotMatch(renderCustomRoom(room(),{userId:'B'}),/id="room-invite-username"/);
  assert.doesNotMatch(renderCustomRoom(room({status:'playing',allow_spectators:false}),{userId:'A'}),/room-username-invite-form/);
  const html=renderRoomInvitationList([invite({room_name:'<img onerror=bad>',inviter:{username:'<script>bad</script>',name:'same'}})],{decks:[deck('blue','青眼')]});
  assert.match(html,/&lt;img onerror=bad&gt;/);assert.match(html,/&lt;script&gt;bad&lt;\/script&gt;/);assert.doesNotMatch(html,/<img onerror|<script>/);
});

test('username invites send a trimmed username and role once, preserving the draft after failure',async()=>{
  const h=harness(),pending=deferred(),calls=[];prepared(h);h.node('#room-invite-username').value='  Unique_B  ';h.node('#room-invite-role').value='spectator';
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return pending.promise;});
  const work=h.context.sendUsernameRoomInvitation();await h.context.sendUsernameRoomInvitation();
  assert.equal(calls.length,1);assert.deepEqual(calls[0],{path:'/api/rooms/ABCDEFG234/invite',method:'POST',body:{username:'Unique_B',role:'spectator'}});
  pending.reject(new Error('找不到此用户名'));await assert.rejects(work,/找不到此用户名/);
  assert.equal(h.S.roomInviteUsername,'Unique_B');assert.equal(h.S.roomInviteBusy,false);assert.equal(h.S.roomInviteError,'找不到此用户名');
  h.override('api',async()=>invite({role:'spectator',recipient:{username:'Unique_B'}}));await h.context.sendUsernameRoomInvitation();
  assert.equal(h.S.roomInviteUsername,'');assert.match(h.S.roomInviteMessage,/Unique_B.*观战邀请/);
});

test('late username invite responses cannot overwrite another account or room draft',async()=>{
  const h=harness(),pending=deferred();prepared(h);h.node('#room-invite-username').value='unique_b';h.node('#room-invite-role').value='player';h.override('api',()=>pending.promise);
  const work=h.context.sendUsernameRoomInvitation();h.clearAccountState();h.switchAccount('C');h.S.roomInviteUsername='new_account_draft';
  pending.resolve(invite());await work;assert.equal(h.S.roomInviteUsername,'new_account_draft');assert.equal(h.S.roomInviteMessage,'');
});

test('accepting player invitations sends the chosen personal deck; spectator acceptance never submits a deck',async()=>{
  for(const role of ['player','spectator']) {
    const h=harness(),calls=[];prepared(h);h.S.route='home';h.S.roomInvitations=[invite({role})];h.S.roomInvitationDecks={'invite-A':'dark'};
    h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return room({host_id:'B',my_role:role,my_deck_id:role==='player'?'dark':null});});
    h.override('navigate',route=>{h.S.route=route;});await h.context.respondRoomInvitation('invite-A',true);
    assert.deepEqual(calls,[{path:'/api/room-invitations/invite-A/accept',method:'POST',body:role==='player'?{deck_id:'dark',loading_resources:true}:{loading_resources:true}}]);
    assert.equal(h.S.route,'room');assert.equal(h.S.room.my_role,role);assert.equal(h.S.roomInvitations.length,0);assert.equal(h.S.roomInvitationBusy,false);
  }
});

test('declining an invitation preserves the current page and failed acceptance remains retryable',async()=>{
  const h=harness(),calls=[];prepared(h);h.S.route='editor';h.S.roomInvitations=[invite()];h.S.editor={dirty:true};
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));throw new Error('房间已满');});
  await assert.rejects(h.context.respondRoomInvitation('invite-A',true),/房间已满/);
  assert.equal(h.S.roomInvitations.length,1);assert.equal(h.S.roomInvitationBusy,false);assert.equal(h.S.editor.dirty,true);assert.equal(h.S.route,'editor');
  h.override('api',async()=>({declined:true}));await h.context.respondRoomInvitation('invite-A',false);
  assert.equal(h.S.roomInvitations.length,0);assert.equal(h.S.route,'editor');assert.equal(h.S.editor.dirty,true);
});

test('active games cannot accept another invitation and a late acceptance never forces another page open',async()=>{
  const h=harness(),pending=deferred();prepared(h);h.S.route='duel';h.S.duel=opening();h.S.roomInvitations=[invite()];let calls=0;
  h.override('api',()=>{calls++;return pending.promise;});
  await assert.rejects(h.context.respondRoomInvitation('invite-A',true),/完成当前对局/);assert.equal(calls,0);
  h.S.route='home';h.S.duel=null;const work=h.context.respondRoomInvitation('invite-A',true);h.S.route='editor';
  h.override('navigate',()=>{throw new Error('late acceptance forced navigation');});pending.resolve(room());await work;
  assert.equal(h.S.route,'editor');assert.equal(h.S.activeRoomId,'ABCDEFG234');
});

test('presence keeps invitations for custom play without a topbar entry or changing editor drafts or focus',async()=>{
  const h=harness();prepared(h);h.S.route='editor';h.S.editor={name:'unsaved',dirty:true};const field=h.node('#draft-name');h.context.document.activeElement=field;
  h.override('render',()=>{throw new Error('heartbeat rebuilt the editor');});h.override('api',async()=>({room_invitations:{items:[invite()]}}));
  h.context.startOnlinePresence();const tick=[...h.timers.values()].find(timer=>timer.delay===30000);await tick.fn();
  assert.equal(h.S.roomInvitations.length,1);assert.equal(h.S.editor.name,'unsaved');assert.equal(h.S.editor.dirty,true);assert.equal(h.context.document.activeElement,field);
  assert.doesNotMatch(h.context.shell(''),/data-room-inbox|room-notification-count|好友邀请/);h.context.stopOnlinePresence();
});

test('older heartbeats cannot restore an invitation declined while their request was in flight',async()=>{
  const h=harness(),pending=deferred();prepared(h);h.S.route='home';h.S.roomInvitations=[invite()];
  h.override('api',async path=>path==='/api/presence'?pending.promise:{declined:true});
  h.context.startOnlinePresence();const tick=[...h.timers.values()].find(timer=>timer.delay===30000);const old=tick.fn();
  await h.context.respondRoomInvitation('invite-A',false);pending.resolve({room_invitations:{items:[invite()]}});await old;
  assert.equal(h.S.roomInvitations.length,0);h.context.stopOnlinePresence();
});

test('account cleanup isolates late inbox reads and invitation actions from the replacement user',async()=>{
  for(const action of ['read','decline']) {
    const h=harness(),pending=deferred();prepared(h);h.S.route='home';h.S.roomInvitations=[invite()];h.override('api',()=>pending.promise);
    const work=action==='read'?h.context.refreshRoomInvitations():h.context.respondRoomInvitation('invite-A',false);
    h.clearAccountState();h.switchAccount('C');h.S.roomInvitations=[invite({id:'new-invite'})];pending.resolve(action==='read'?{items:[invite()]}:{declined:true});await work;
    assert.deepEqual(h.S.roomInvitations.map(item=>item.id),['new-invite']);assert.equal(h.S.roomInvitationBusy,false);
  }
});


test('room directory redraw retains the invitation deck shown and submitted after an unrelated room update',()=>{
  const h=harness();prepared(h);h.S.route='rooms';h.S.roomInvitations=[invite()];h.S.roomInvitationDecks={'invite-A':'dark'};h.S.roomInvitationError='邀请暂不可用';h.S.roomError='目录错误';
  h.render();const html=h.node('#app').innerHTML;
  assert.match(html,/data-room-invitation-deck="invite-A"[\s\S]*?<option value="dark" selected>/);
  assert.match(html,/邀请暂不可用/);assert.match(html,/目录错误/);
  assert.equal(h.S.roomInvitationDecks['invite-A'],'dark');
});

test('an invitation whose remembered deck was deleted shows and submits the same remaining selected deck',async()=>{
  const h=harness(),calls=[];prepared(h);h.S.route='rooms';h.S.selectedDeck='dark';h.S.roomInvitations=[invite()];h.S.roomInvitationDecks={'invite-A':'deleted'};
  h.render();assert.match(h.node('#app').innerHTML,/data-room-invitation-deck="invite-A"[\s\S]*?<option value="dark" selected>/);
  h.override('api',async(path,method,body)=>{calls.push(copy({path,method,body}));return room({host_id:'B',my_deck_id:'dark'});});
  h.override('navigate',()=>{});await h.context.respondRoomInvitation('invite-A',true);
  assert.equal(calls[0].body.deck_id,'dark');
});

test('inbox refresh is single-flight, keeps existing invitations on failure and binds retries locally',async()=>{
  const h=harness(),pending=deferred(),calls=[];prepared(h);h.S.route='rooms';h.S.roomInvitations=[invite()];
  const host=h.node('.room-directory-sidebar'),refresh=h.node('[inbox-refresh]'),create=h.node('[inbox-create-deck]');
  h.queryLists.set('.room-directory-sidebar [data-room-invitations-refresh]',[refresh]);
  h.queryLists.set('.room-directory-sidebar [data-room-invitation-create-deck]',[create]);
  h.override('api',async(path,method)=>{calls.push({path,method});return pending.promise;});
  const work=h.context.refreshRoomInvitations();await h.context.refreshRoomInvitations();
  assert.equal(calls.length,1);assert.equal(h.S.roomInvitationBusy,true);assert.equal(typeof refresh.onclick,'function');
  pending.reject(new Error('暂时无法读取邀请'));await assert.rejects(work,/暂时无法读取邀请/);
  assert.equal(h.S.roomInvitations.length,1);assert.equal(h.S.roomInvitationBusy,false);assert.match(host.innerHTML,/暂时无法读取邀请/);
  h.override('run',action=>action());h.override('api',async()=>({items:[]}));await refresh.onclick();
  assert.equal(h.S.roomInvitations.length,0);assert.equal(h.S.roomInvitationError,'');
  let route;h.override('navigate',value=>{route=value;});create.onclick();assert.equal(route,'decks');
});
