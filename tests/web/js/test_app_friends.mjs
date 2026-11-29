/** Friend notifications and page requests belong to the active account. */
import test from 'node:test';
import {assert,copy,deferred,harness} from './helpers/client-harness.mjs';

const snapshot=(unread=2,incoming=1)=>({items:[{id:'B',username:'bob',display_name:'Bob',online:true,unread_count:unread,last_message:null}],requests:{incoming:Array.from({length:incoming},(_,index)=>({id:`request-${index}`,user:{id:'C',username:'charlie'},created_at:1})),outgoing:[]}});
const heartbeat=h=>[...h.timers.values()].find(timer=>timer.delay===30000).fn();

test('home friends show messages and requests while heartbeat preserves an active editor',async()=>{
  const h=harness();h.S.route='editor';h.S.editor={name:'正在编辑',dirty:true};
  const draft=h.node('#deck-name');h.context.document.activeElement=draft;
  h.override('render',()=>{throw new Error('heartbeat replaced an editor draft');});
  h.override('api',async()=>({friends:snapshot()}));
  h.context.startOnlinePresence();await heartbeat(h);
  assert.equal(h.S.friends.items[0].unread_count,2);
  const widget=h.context.homeFriendsHTML();
  assert.match(widget,/data-home-friend="B"/);
  assert.match(widget,/2条未读消息/);
  assert.match(widget,/好友申请，1条待处理/);
  assert.match(widget,/1 在线/);
  assert.doesNotMatch(h.context.shell(''),/data-friends-nav/);
  assert.equal(h.S.editor.name,'正在编辑');assert.equal(h.context.document.activeElement,draft);
  h.context.applyFriendsSnapshot(snapshot(0,0));
  assert.doesNotMatch(h.context.homeFriendsHTML(),/home-friend-unread|home-friends-request-count/);
  h.context.stopOnlinePresence();
});

test('home shortcuts preserve the requested conversation and focused tab across navigation',()=>{
  const h=harness(),routes=[];h.S.route='home';
  h.override('navigate',route=>{routes.push(route);h.S.route=route;});
  h.context.openFriends({friendId:'B'});
  assert.deepEqual(copy(h.S.friendsPageState),{selectedId:'B',tab:'friends'});
  assert.deepEqual(routes,['friends']);
  h.S.route='home';h.context.openFriends({tab:'requests'});
  assert.equal(h.S.friendsPageState.tab,'requests');
  h.S.route='home';h.context.openFriends({tab:'add'});
  assert.equal(h.S.friendsPageState.tab,'add');
});

test('home places the social chapter between the current deck and fixed practice',()=>{
  const h=harness();h.S.route='home';h.S.theme='light';h.S.friends=snapshot();
  const page=h.context.homePage();
  const deck=page.indexOf('class="light-home-current"'),friends=page.indexOf('data-home-friends'),practice=page.indexOf('class="light-home-lesson-action"');
  assert.ok(deck>=0 && deck<friends && friends<practice);
});

test('an older heartbeat cannot restore unread messages or a removed friend',async()=>{
  const h=harness(),pending=deferred();h.S.route='home';
  h.override('api',()=>pending.promise);h.context.startOnlinePresence();
  const old=heartbeat(h);
  const empty={items:[],requests:{incoming:[],outgoing:[]}};
  h.context.applyFriendsSnapshot(empty,{fromPanel:true});
  pending.resolve({friends:snapshot(5,2)});await old;
  assert.deepEqual(copy(h.S.friends),empty);
  h.context.stopOnlinePresence();
});

test('friend controllers retain drafts across page remount and abort before account cleanup',()=>{
  const h=harness(),mounts=[],destroyed=[];h.S.route='friends';h.S.duel=null;
  h.override('mountFriendsPanel',(host,options)=>{
    const state=options.state || {selectedId:'B',drafts:{B:'尚未发送'}};
    const controller={state,updateSnapshot:value=>{controller.last=value;},destroy:()=>destroyed.push(state)};
    mounts.push({options,controller});return controller;
  });
  h.context.mountFriendsPage();h.context.applyFriendsSnapshot(snapshot());
  assert.equal(mounts[0].controller.last,h.S.friends);
  h.context.stopFriendsPanel();h.context.mountFriendsPage();
  assert.equal(mounts[1].options.state.drafts.B,'尚未发送');
  assert.equal(destroyed.length,1);
  h.clearAccountState();
  assert.equal(destroyed.length,2);assert.equal(h.S.friends,null);assert.equal(h.S.friendsPageState,null);
  assert.equal(mounts[1].options.isCurrent(),false);
  mounts[1].options.onSnapshot(snapshot(9,9));assert.equal(h.S.friends,null);
});

test('page-scoped API replies and snapshot callbacks are ignored after navigation',async()=>{
  const h=harness(),pending=deferred();let options;h.S.route='friends';h.S.duel=null;
  h.override('mountFriendsPanel',(host,value)=>{options=value;return {state:{},updateSnapshot(){},destroy(){}};});
  h.override('api',()=>pending.promise);h.context.mountFriendsPage();
  const work=options.api('/api/friends/B/messages','POST',{text:'你好',client_id:'test'});
  h.S.route='home';pending.resolve({message:{id:1}});
  await assert.rejects(work,{name:'AbortError'});
  options.onSnapshot(snapshot());assert.equal(h.S.friends,null);
  h.context.stopFriendsPanel();
});

test('login expiration clears the friend archive and a delayed refresh cannot replace a new account',async()=>{
  const h=harness(),pending=deferred();h.S.route='home';h.S.friends=snapshot();
  h.override('api',()=>pending.promise);const work=h.context.refreshFriends();
  h.clearAccountState();h.switchAccount('C');h.S.friends=snapshot(0,0);
  const current=h.S.friends;pending.resolve(snapshot(8,8));await work;
  assert.equal(h.S.friends,current);
  h.override('api',h.api);h.context.fetch=async()=>({ok:false,status:401,json:async()=>({error:'请先登录'})});
  await assert.rejects(h.context.api('/api/friends'),error=>error.status===401);
  assert.equal(h.S.user,null);assert.equal(h.S.friends,null);assert.equal(h.S.route,'login');
});

test('a heartbeat opened during a friend write cannot publish its earlier snapshot after the write completes',async()=>{
  const h=harness(),write=deferred(),presence=deferred();let options;h.S.route='friends';h.S.duel=null;
  h.override('mountFriendsPanel',(host,value)=>{options=value;return {state:{},updateSnapshot(){},destroy(){}};});
  h.override('api',path=>path==='/api/presence'?presence.promise:write.promise);
  h.context.mountFriendsPage();h.context.applyFriendsSnapshot(snapshot(0,0));
  const sending=options.api('/api/friends/B/messages','POST',{text:'你好',client_id:'message'});
  h.context.startOnlinePresence();const old=heartbeat(h);
  write.resolve({message:{id:2}});await sending;
  presence.resolve({friends:snapshot(9,9)});await old;
  assert.equal(h.S.friends.items[0].unread_count,0);
  h.context.stopOnlinePresence();h.context.stopFriendsPanel();
});
