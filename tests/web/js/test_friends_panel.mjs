import test from 'node:test';
import assert from 'node:assert/strict';
import {mountFriendsPanel,renderFriendsPanel} from '../../../clients/web/friends-panel.js';

const pending=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const flush=async()=>{for(let index=0;index<35;index++)await Promise.resolve();};
const person=(id,extra={})=>({id,username:id,display_name:id,online:false,unread_count:0,...extra});
const snapshot=(items=[person('B'),person('C')],requests={incoming:[],outgoing:[]})=>({items,requests});
const message=(id,text='你好',sender_id='B')=>({id,text,sender_id,created_at:1700000000,client_id:'message-'+id});
function dom() {
  const nodes=new Map(),events=new Map(),timers=new Map();let timer=0;
  const document={hidden:false,listeners:new Map(),addEventListener(type,fn){this.listeners.set(type,fn);},removeEventListener(type){this.listeners.delete(type);}};
  const window={listeners:new Map(),addEventListener(type,fn){this.listeners.set(type,fn);},removeEventListener(type){this.listeners.delete(type);}};
  const node=selector=>{
    if(!nodes.has(selector))nodes.set(selector,{innerHTML:'',textContent:'',value:'',disabled:false,hidden:false,scrollTop:200,scrollHeight:400,clientHeight:200,
      focus(){this.focused=true;},dataset:{},isConnected:true,id:selector.startsWith('#')?selector.slice(1):'',closest(){return this;},matches(value){return value===selector;}});
    return nodes.get(selector);
  };
  const host={innerHTML:'',isConnected:true,ownerDocument:document,querySelector:node,contains(){return true;},addEventListener(type,fn){events.set(type,fn);},removeEventListener(type){events.delete(type);}};
  const click=async dataset=>{await events.get('click')?.({target:{dataset,disabled:false,closest(){return this;}}});await flush();};
  const submit=async selector=>{events.get('submit')?.({target:node(selector),preventDefault(){}});await flush();};
  const input=(selector,value)=>{node(selector).value=value;events.get('input')?.({target:node(selector)});};
  const options={document,window,setTimeout(fn){timers.set(++timer,fn);return timer;},clearTimeout(id){timers.delete(id);}};
  return {host,node,nodes,document,window,timers,click,submit,input,events,options};
}

test('friends render online, requests and unread labels with escaped content',()=>{
  const data=snapshot([person('B',{display_name:'<script>alert(1)</script>',online:true,unread_count:4,last_message:message(1,'<img src=x onerror=evil()>')})],{incoming:[{id:'incoming',user:person('I'),created_at:1}],outgoing:[{id:'outgoing',user:person('O'),created_at:1}]});
  const html=renderFriendsPanel(data,{id:'A',username:'my_user'},{selectedId:'B',messages:{B:[message(1,'hello\n<script>evil()</script>')]}});
  assert.match(html,/4 条未读消息/);assert.match(html,/is-online/);assert.match(html,/data-friend-accept="incoming"/);assert.match(html,/data-friend-cancel="outgoing"/);
  assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.doesNotMatch(html,/<img src=x/);assert.match(html,/maxlength="2000"/);assert.match(html,/my_user/);
});

test('switching conversations rejects late results and keeps independent drafts through snapshots',async()=>{
  const ui=dom(),late=pending(),calls=[],current=snapshot();
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:current,api:async(path,method,body)=>{
    calls.push({path,method,body});
    if(path==='/api/friends' || path.endsWith('/read'))return current;
    if(path.includes('/B/messages'))return late.promise;
    return {items:[message(9,'C 的消息','C')],has_more:false};
  }});
  await flush();await ui.click({friendSelect:'B'});ui.input('#friend-message-input','给 B 的草稿');await ui.click({friendSelect:'C'});ui.input('#friend-message-input','给 C 的草稿');
  late.resolve({items:[message(1,'迟到的 B')],has_more:false});await flush();
  assert.equal(controller.state.selectedId,'C');assert.doesNotMatch(ui.node('.friends-messages').innerHTML,/迟到的 B/);
  controller.updateSnapshot(snapshot([person('B',{online:true}),person('C',{online:true})]));
  assert.equal(ui.node('#friend-message-input').value,'给 C 的草稿');assert.equal(controller.state.drafts.B,'给 B 的草稿');assert.equal(controller.state.drafts.C,'给 C 的草稿');
  assert.equal(calls.some(call=>call.path.includes('/B/read')),false);
  controller.destroy();assert.equal(ui.timers.size,0);assert.equal(ui.events.size,0);
});

test('hidden or scrolled conversations remain unread until visible at the bottom',async()=>{
  const ui=dom(),reads=[],current=snapshot([person('B',{unread_count:3})]),controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:current,state:{selectedId:'B'},api:async(path,method,body)=>{
    if(path.endsWith('/read')){reads.push(body.through_id);return snapshot([person('B')]);}
    if(path.includes('/messages'))return {items:[message(2)],has_more:false};
    return current;
  }});
  await flush();assert.deepEqual(reads,[2]);
  ui.document.hidden=true;
  const tick=[...ui.timers.values()][0];tick();await flush();assert.deepEqual(reads,[2]);
  controller.updateSnapshot(current);ui.node('.friends-messages').scrollTop=0;controller.state.messages.B.push(message(3));controller.state.tailCursor.B=3;
  ui.document.hidden=false;await ui.events.get('scroll')({target:ui.node('.friends-messages')});await flush();assert.deepEqual(reads,[2]);
  ui.node('.friends-messages').scrollTop=200;await ui.events.get('scroll')({target:ui.node('.friends-messages')});await flush();assert.deepEqual(reads,[2,3]);controller.destroy();
});

test('a failed send retains text and retries with the same idempotency key',async()=>{
  const ui=dom(),sent=[],current=snapshot([person('B')]);let attempt=0;
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:current,state:{selectedId:'B'},api:async(path,method,body)=>{
    if(path.includes('/messages') && method==='POST'){sent.push({...body});if(++attempt===1)throw new Error('网络中断');return {message:message(10,body.text,'A')};}
    if(path.includes('/messages'))return {items:attempt>1?[message(10,'草稿消息','A')]:[],has_more:false};
    return current;
  }});
  await flush();ui.input('#friend-message-input','草稿消息');await ui.submit('[data-friend-compose]');
  assert.equal(ui.node('#friend-message-input').value,'草稿消息');assert.match(ui.node('[data-friend-send-error]').textContent,/网络中断/);
  await ui.submit('[data-friend-compose]');assert.equal(sent.length,2);assert.equal(sent[0].client_id,sent[1].client_id);assert.equal(ui.node('#friend-message-input').value,'');assert.equal(controller.state.messages.B.length,1);
  controller.destroy();
});

test('search and request failure does not show a success message; deletion requires concrete confirmation',async()=>{
  const ui=dom(),current=snapshot([person('B')]);let confirmation,removed=false;
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:current,confirm(...args){confirmation=args;},api:async(path,method)=>{
    if(path.includes('/search?'))return {user:person('Z',{relationship:'none'})};
    if(path==='/api/friends/requests')throw new Error('申请发送失败');
    if(method==='DELETE'){removed=true;return snapshot([]);}
    return current;
  }});
  await flush();ui.input('#friend-search-input','Z');await ui.submit('[data-friend-search-form]');assert.match(ui.node('[data-friend-search-result]').innerHTML,/data-friend-add="Z"/);
  await ui.click({friendAdd:'Z'});assert.match(ui.node('[data-friends-error]').textContent,/申请发送失败/);assert.doesNotMatch(ui.node('[data-friend-search-result]').innerHTML,/好友申请已发送/);
  await ui.click({friendRemove:'B'});assert.equal(removed,false);assert.match(confirmation[1],/双方将解除好友关系/);await confirmation[2]();assert.equal(removed,true);controller.destroy();
});

test('destroyed or changed account cannot commit pending responses and remount keeps scoped drafts',async()=>{
  const ui=dom(),late=pending(),commits=[],shared={selectedId:'B',drafts:{B:'继续编辑'}};let current=true;
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:snapshot(),state:shared,isCurrent:()=>current,onSnapshot:value=>commits.push(value),api:()=>late.promise});
  current=false;late.resolve(snapshot([person('private-other-account')]));await flush();assert.equal(commits.length,0);assert.equal(shared.drafts.B,'继续编辑');controller.destroy();
  const next=dom(),remount=mountFriendsPanel(next.host,{...next.options,user:{id:'A'},initialSnapshot:snapshot(),state:shared,api:async path=>path.includes('/messages')?{items:[],has_more:false}:snapshot()});
  assert.match(next.host.innerHTML,/继续编辑/);remount.destroy();
});

test('late read and list snapshots cannot restore removed friends or old unread counts',async()=>{
  const ui=dom(),read=pending(),list=pending(),commits=[],old=snapshot([person('B',{unread_count:1})]);let lists=0;
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:old,state:{selectedId:'B'},onSnapshot:value=>commits.push(value),confirm(_title,_text,action){action();},api:async(path,method)=>{
    if(path==='/api/friends'){if(++lists===1)return list.promise;return snapshot([]);}
    if(path.endsWith('/read'))return read.promise;
    if(path.includes('/messages'))return {items:[message(1)],has_more:false};
    if(method==='DELETE')return snapshot([]);
    return old;
  }});
  await flush();await ui.click({friendRemove:'B'});assert.equal(controller.state.selectedId,null);
  read.resolve(snapshot([person('B')]));list.resolve(old);await flush();
  assert.equal(controller.state.selectedId,null);assert.ok(commits.every(value=>value.items.length===0));assert.match(ui.node('[data-friends-list]').innerHTML,/还没有好友/);controller.destroy();

  const other=dom(),stale=pending(),seen=[],data=snapshot([person('B',{unread_count:1})]),second=mountFriendsPanel(other.host,{...other.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B'},onSnapshot:value=>seen.push(value),api:async path=>{
    if(path==='/api/friends')return stale.promise;
    if(path.endsWith('/read'))return snapshot([person('B')]);
    return {items:[message(1)],has_more:false};
  }});
  await flush();stale.resolve(data);await flush();assert.equal(seen.at(-1).items[0].unread_count,0);assert.doesNotMatch(other.node('[data-friends-list]').innerHTML,/1 条未读/);second.destroy();
});

test('returning to an in-flight conversation keeps a single send and preserves a newer draft',async()=>{
  const ui=dom(),late=pending(),sent=[],data=snapshot(),controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B'},api:async(path,method,body)=>{
    if(path.includes('/messages') && method==='POST'){sent.push(body);return late.promise;}
    if(path.includes('/messages'))return {items:[],has_more:false};
    return data;
  }});
  await flush();ui.input('#friend-message-input','第一条');await ui.submit('[data-friend-compose]');
  const oldInput=ui.node('#friend-message-input');
  await ui.click({friendSelect:'C'});await ui.click({friendSelect:'B'});ui.nodes.delete('#friend-message-input');ui.input('#friend-message-input','稍后再发送的第二条');await ui.submit('[data-friend-compose]');
  assert.equal(sent.length,1);assert.equal(ui.node('[data-friend-send]').disabled,true);
  late.resolve({message:message(1,'第一条','A')});await flush();assert.equal(oldInput.value,'第一条');assert.equal(controller.state.drafts.B,'稍后再发送的第二条');assert.equal(ui.node('#friend-message-input').value,'稍后再发送的第二条');assert.equal(ui.node('[data-friend-send]').disabled,false);controller.destroy();
});

test('remounting a sleeping tab fills every message after its saved cursor',async()=>{
  const data=snapshot([person('B')]),next=dom(),calls=[],resumed=mountFriendsPanel(next.host,{...next.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B',messages:{B:[message(1)]},hasMore:{B:true}},api:async path=>{
    if(path.includes('/messages')){calls.push(path);if(path.includes('after=51'))return {items:Array.from({length:49},(_,i)=>message(i+52)),has_more:false};return {items:Array.from({length:50},(_,i)=>message(i+2)),has_more:true};}
    return data;
  }});
  await flush();assert.equal(resumed.state.messages.B.length,100);assert.equal(resumed.state.tailCursor.B,100);assert.equal(resumed.state.hasMore.B,true);assert.ok(calls[0].includes('after=1'));assert.ok(calls.some(path=>path.includes('after=51')));resumed.destroy();
});

test('own sends do not advance the history cursor past incoming messages still loading',async()=>{
  const ui=dom(),first=pending(),second=pending(),data=snapshot([person('B')]),reads=[],calls=[],controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B',messages:{B:[message(1)]}},api:async(path,method,body)=>{
    if(path.includes('/messages') && method==='POST')return {message:message(100,body.text,'A')};
    if(path.includes('/messages')){calls.push(path);return path.includes('after=51')?second.promise:first.promise;}
    if(path.endsWith('/read'))reads.push(body.through_id);
    return data;
  }});
  await flush();ui.input('#friend-message-input','我刚发的一条');await ui.submit('[data-friend-compose]');assert.equal(controller.state.tailCursor.B,1);
  first.resolve({items:Array.from({length:50},(_,i)=>message(i+2)),has_more:true});await flush();assert.deepEqual(reads,[]);assert.equal(controller.state.tailCursor.B,1);
  second.resolve({items:Array.from({length:49},(_,i)=>message(i+52)),has_more:false});await flush();assert.equal(controller.state.messages.B.length,100);assert.equal(controller.state.tailCursor.B,100);assert.deepEqual(reads,[100]);assert.ok(calls[0].includes('after=1'));controller.destroy();
});

test('a chat below the page viewport becomes read only after scrolling it into view',async()=>{
  const ui=dom(),reads=[],data=snapshot([person('B',{unread_count:1})]);let lastBottom=900;
  ui.window.innerHeight=600;ui.host.closest=()=>({getBoundingClientRect:()=>({top:100,bottom:550})});ui.node('.friends-messages').lastElementChild={getBoundingClientRect:()=>({top:lastBottom-70,bottom:lastBottom})};
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B'},api:async(path,_method,body)=>{
    if(path.includes('/messages'))return {items:[message(1)],has_more:false};
    if(path.endsWith('/read'))reads.push(body.through_id);
    return data;
  }});
  await flush();assert.deepEqual(reads,[]);lastBottom=500;await ui.document.listeners.get('scroll')();await flush();assert.deepEqual(reads,[1]);controller.destroy();
});

test('a list request started during a send cannot commit its pre-send snapshot afterward',async()=>{
  const ui=dom(),send=pending(),stale=pending(),commits=[],data=snapshot([person('B')]);let lists=0;
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B'},onSnapshot:value=>commits.push(value),api:async(path,method)=>{
    if(path==='/api/friends')return ++lists===1?data:stale.promise;
    if(path.includes('/messages') && method==='POST')return send.promise;
    if(path.includes('/messages'))return {items:[],has_more:false};
    return data;
  }});
  await flush();const before=commits.length;ui.input('#friend-message-input','已发送');await ui.submit('[data-friend-compose]');const refresh=controller.refresh();await flush();
  send.resolve({message:message(2,'已发送','A')});await flush();stale.resolve(snapshot([person('B',{unread_count:9})]));await refresh;await flush();
  assert.equal(commits.length,before);assert.equal(controller.state.messages.B.at(-1).text,'已发送');assert.doesNotMatch(ui.node('[data-friends-list]').innerHTML,/9 条未读/);controller.destroy();
});

test('social tabs preserve drafts and stop hidden conversations from becoming read',async()=>{
  const ui=dom(),calls=[],current=snapshot([person('B',{online:true,unread_count:3})]);
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:current,state:{selectedId:'B',tab:'add',drafts:{B:'未发送的聊天草稿'}},api:async(path,_method,body)=>{
    calls.push({path,body});
    return path.includes('/messages')?{items:[message(1)],has_more:false}:current;
  }});
  await flush();assert.equal(controller.state.tab,'add');assert.equal(calls.some(call=>call.path.includes('/messages')),false);
  ui.input('#friend-search-input','好友用户名');
  await ui.click({friendsTab:'requests'});assert.equal(controller.state.tab,'requests');assert.equal(ui.node('[data-friends-view="add"]').hidden,true);
  await ui.click({friendsTab:'friends'});assert.equal(controller.state.tab,'friends');assert.equal(ui.node('[data-friends-view="friends"]').hidden,false);
  assert.equal(controller.state.drafts.B,'未发送的聊天草稿');assert.equal(ui.node('#friend-search-input').value,'好友用户名');
  assert.equal(calls.some(call=>call.path.includes('/B/messages')),true);
  controller.openTab('add');controller.state.tailCursor.B=2;await ui.events.get('scroll')({target:ui.node('.friends-messages')});await flush();
  assert.equal(calls.some(call=>call.path.endsWith('/read') && call.body.through_id===2),false);
  controller.destroy();
});

test('local friend filtering preserves composer text and uses the public portrait renderer',async()=>{
  const ui=dom(),data=snapshot([person('B',{display_name:'青眼旅人'}),person('C',{display_name:'黑魔术师'})]);
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B'},renderAvatar:person=>`<img src="/assets/face-${person.id}.png" alt="">`,api:async path=>path.includes('/messages')?{items:[],has_more:false}:data});
  await flush();assert.match(ui.host.innerHTML,/src="\/assets\/face-B.png"/);
  ui.input('#friend-message-input','保留这份草稿');ui.input('#friend-list-filter','黑魔术');
  assert.match(ui.node('[data-friends-list]').innerHTML,/data-friend-select="C"/);assert.doesNotMatch(ui.node('[data-friends-list]').innerHTML,/data-friend-select="B"/);
  assert.equal(ui.node('#friend-message-input').value,'保留这份草稿');assert.equal(controller.state.drafts.B,'保留这份草稿');
  controller.updateSnapshot(snapshot([person('B',{online:true,display_name:'青眼旅人'}),person('C',{display_name:'黑魔术师'})]));
  assert.equal(controller.state.filter,'黑魔术');assert.doesNotMatch(ui.node('[data-friends-list]').innerHTML,/data-friend-select="B"/);
  controller.destroy();
});

test('accepting an invitation opens that friend conversation and back uses host navigation',async()=>{
  const ui=dom(),incoming={id:'request-C',user:person('C'),created_at:1},before=snapshot([person('B')],{incoming:[incoming],outgoing:[]}),after=snapshot([person('B'),person('C')]);let back=0,connected=false;
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:before,state:{tab:'requests'},onBack:()=>back++,api:async path=>{
    if(path.endsWith('/accept')){connected=true;return after;}
    if(path.includes('/messages'))return {items:[message(2,'很高兴认识你','C')],has_more:false};
    return connected?after:before;
  }});
  await flush();await ui.click({friendAccept:'request-C'});
  assert.equal(controller.state.tab,'friends');assert.equal(controller.state.selectedId,'C');assert.match(ui.node('.friends-messages').innerHTML,/很高兴认识你/);
  await ui.click({friendsBack:''});assert.equal(back,1);controller.destroy();
});

test('search results let an existing friend open chat and pending invitations open the review tab',async()=>{
  const ui=dom(),data=snapshot([person('B')]);let relation='friend';
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{tab:'add'},api:async path=>path.includes('/search?')?{user:person('B',{relationship:relation})}:path.includes('/messages')?{items:[],has_more:false}:data});
  await flush();ui.input('#friend-search-input','B');await ui.submit('[data-friend-search-form]');
  assert.match(ui.node('[data-friend-search-result]').innerHTML,/data-friend-select="B"/);await ui.click({friendSelect:'B'});assert.equal(controller.state.selectedId,'B');assert.equal(controller.state.tab,'friends');
  relation='incoming';controller.openTab('add');await ui.submit('[data-friend-search-form]');assert.match(ui.node('[data-friend-search-result]').innerHTML,/data-friends-open-tab="requests"/);
  controller.destroy();
});

test('tab keyboard navigation and Escape keep focus on the active game control',async()=>{
  const ui=dom(),controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:snapshot(),api:async()=>snapshot()});await flush();
  let prevented=0;
  ui.events.get('keydown')({target:{dataset:{friendsTab:'friends'}},key:'End',preventDefault(){prevented++;}});
  assert.equal(controller.state.tab,'add');assert.equal(ui.node('[data-friends-tab="add"]').focused,true);
  ui.node('.friends-more').open=true;
  ui.events.get('keydown')({target:{dataset:{}},key:'Escape',preventDefault(){prevented++;}});
  assert.equal(ui.node('.friends-more').open,false);assert.equal(ui.node('.friends-more > summary').focused,true);assert.equal(prevented,2);
  controller.destroy();
});

test('search failure replaces its spinner with a local retry without clearing the username',async()=>{
  const ui=dom(),data=snapshot();let tries=0;
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{tab:'add'},api:async path=>{
    if(path.includes('/search?')){if(++tries===1)throw new Error('暂时无法连接');return {user:person('B',{relationship:'friend'})};}
    return data;
  }});
  await flush();ui.input('#friend-search-input','B');await ui.submit('[data-friend-search-form]');
  assert.equal(ui.node('#friend-search-input').value,'B');assert.equal(ui.node('[data-friend-search]').disabled,false);
  assert.match(ui.node('[data-friend-search-result]').innerHTML,/暂时无法连接/);assert.match(ui.node('[data-friend-search-result]').innerHTML,/data-friends-search-retry/);assert.doesNotMatch(ui.node('[data-friend-search-result]').innerHTML,/friends-search-loading/);
  await ui.click({friendsSearchRetry:''});assert.equal(tries,2);assert.match(ui.node('[data-friend-search-result]').innerHTML,/data-friend-select="B"/);
  controller.destroy();
});

test('send button keeps its glyph during pending work and after message completion',async()=>{
  const ui=dom(),late=pending(),data=snapshot([person('B')]);
  const controller=mountFriendsPanel(ui.host,{...ui.options,user:{id:'A'},initialSnapshot:data,state:{selectedId:'B'},api:async(path,method)=>{
    if(path.includes('/messages') && method==='POST')return late.promise;
    if(path.includes('/messages'))return {items:[],has_more:false};
    return data;
  }});
  await flush();ui.input('#friend-message-input','你好');await ui.submit('[data-friend-compose]');
  assert.match(ui.node('[data-friend-send]').innerHTML,/<svg/);assert.match(ui.node('[data-friend-send]').innerHTML,/发送中/);
  late.resolve({message:message(1,'你好','A')});await flush();
  assert.match(ui.node('[data-friend-send]').innerHTML,/<svg/);assert.match(ui.node('[data-friend-send]').innerHTML,/<span>发送<\/span>/);assert.equal(ui.node('[data-friend-send]').disabled,false);
  controller.destroy();
});
