/** Account-scoped social screen with stable conversation and search drafts. */
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const emptySnapshot = () => ({items:[],requests:{incoming:[],outgoing:[]}});
const name = person => person?.display_name || person?.username || '决斗者';
const tabs = ['friends','requests','add'];
const glyph = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${({friends:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v2"/>',add:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2m4-12v8m-4-4h8"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',refresh:'<path d="M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 11.7-3L20 8M4 16l2.8 3A7 7 0 0 0 18.5 16"/>',arrow:'<path d="M19 12H5m5-5-5 5 5 5"/>',mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 6 9 7 9-7"/>',send:'<path d="m3 4 18 8-18 8 4-8Zm4 8h14"/>',check:'<path d="m5 12 4 4L19 6"/>'})[key] || ''}</svg>`;
const avatar = (person,renderAvatar) => `<span class="friend-avatar" aria-hidden="true">${renderAvatar?.(person) || `<span class="friend-avatar-initial">${esc(Array.from(name(person))[0] || '?')}</span>`}<span class="friend-avatar-ornament">◇</span></span>`;
const status = person => `<span class="friend-presence ${person?.online?'is-online':''}"><i aria-hidden="true"></i>${person?.online?'在线':'离线'}</span>`;
const stamp = value => {
  const date = new Date(Number(value) * 1000);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit',hour12:false}) : '';
};
const dateLabel = value => {
  const date = new Date(Number(value) * 1000);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('zh-CN', {month:'long',day:'numeric'}) : '';
};
function tabHTML(snapshot,tab) {
  const pending=snapshot.requests?.incoming?.length || 0;
  return [['friends','好友列表','friends'],['requests','好友申请','mail'],['add','添加好友','add']].map(([id,label,icon])=>`<button type="button" class="friends-tab ${id===tab?'is-active':''}" data-friends-tab="${id}" role="tab" aria-selected="${id===tab}" aria-controls="friends-view-${id}" tabindex="${id===tab?0:-1}">${glyph(icon)}<span>${label}</span>${id==='requests' && pending?`<span class="friends-tab-count" aria-label="${pending} 条待处理申请">${pending>99?'99+':pending}</span>`:''}</button>`).join('');
}
function listHTML(snapshot, selectedId,filter='',renderAvatar) {
  const term=filter.trim().toLocaleLowerCase(),items = [...(snapshot.items || [])].filter(person=>!term || `${name(person)} ${person.username}`.toLocaleLowerCase().includes(term)).sort((a,b) => Number(b.online)-Number(a.online) || Number(b.last_message?.id || 0)-Number(a.last_message?.id || 0) || name(a).localeCompare(name(b),'zh-CN'));
  if(!items.length)return snapshot.items?.length?'<div class="friends-empty friends-filter-empty"><span class="friends-empty-mark" aria-hidden="true">◇</span><p>没有匹配的好友</p><small>试试名字或用户名。</small></div>':'<div class="friends-empty"><span class="friends-empty-mark" aria-hidden="true">◇</span><p>还没有好友</p><small>添加好友后，在线状态与消息会显示在这里。</small><button type="button" class="friends-empty-action" data-friends-open-tab="add">添加好友 <span aria-hidden="true">＋</span></button></div>';
  let group=null;
  return items.map(person=>{const online=!!person.online,heading=group!==online?`<div class="friends-list-group-label"><span>${online?'在线好友':'离线好友'}</span><small>${items.filter(item=>!!item.online===online).length}</small></div>`:'';group=online;return `${heading}<button type="button" class="friend-list-item ${person.id===selectedId?'is-selected':''}" data-friend-select="${esc(person.id)}" aria-pressed="${person.id===selectedId}">${avatar(person,renderAvatar)}<span class="friend-list-copy"><span class="friend-list-name"><strong>${esc(name(person))}</strong>${status(person)}</span><span class="friend-preview">${esc(person.last_message?.text || '点击开始聊天')}</span></span>${person.unread_count?`<span class="friend-unread" aria-label="${esc(person.unread_count)} 条未读消息">${person.unread_count>99?'99+':esc(person.unread_count)}</span>`:'<span class="friend-list-chevron" aria-hidden="true">›</span>'}</button>`;}).join('');
}
function requestsHTML(snapshot,busy=false,renderAvatar) {
  const incoming=snapshot.requests?.incoming || [],outgoing=snapshot.requests?.outgoing || [];
  const row=(request,kind)=>`<article class="friend-request">${avatar(request.user,renderAvatar)}<div class="friend-request-copy"><strong>${esc(name(request.user))}</strong><span>@${esc(request.user?.username)}</span><small>${kind==='incoming'?'想与你成为好友':'申请已送达，等待对方接受'}</small></div><div class="friend-request-actions">${kind==='incoming'?`<button type="button" data-friend-reject="${esc(request.id)}" ${busy?'disabled':''}>拒绝</button><button type="button" class="primary" data-friend-accept="${esc(request.id)}" ${busy?'disabled':''}>接受</button>`:`<span class="friend-request-pending">等待通过</span><button type="button" data-friend-cancel="${esc(request.id)}" ${busy?'disabled':''}>撤回</button>`}</div></article>`;
  return `<div class="friends-section-heading"><h3>收到的申请</h3><span>${incoming.length} 条待处理</span></div>${incoming.length?incoming.map(request=>row(request,'incoming')).join(''):'<div class="friends-request-empty"><span aria-hidden="true">◇</span><p>暂无新的好友申请</p><small>有新的邀请时，会在这里通知你。</small></div>'}${outgoing.length?`<div class="friends-section-heading friends-outgoing-title"><h3>已发送</h3><span>${outgoing.length} 条</span></div>${outgoing.map(request=>row(request,'outgoing')).join('')}`:''}`;
}
function messagesHTML(messages,userId,peerName='对方') {
  if(!messages.length)return '<div class="friends-chat-empty"><span aria-hidden="true">✦</span><p>从一句你好开始</p><small>分享最近的卡组，或约一场决斗。</small></div>';
  let day=null;
  return messages.map(message=>{const date=new Date(Number(message.created_at)*1000),nextDay=Number.isFinite(date.getTime())?date.toDateString():'',separator=nextDay!==day?`<div class="friends-message-date"><span>${esc(dateLabel(message.created_at))}</span></div>`:'';day=nextDay;return `${separator}<article class="friend-message ${message.sender_id===userId?'is-mine':''}" data-friend-message="${esc(message.id)}"><span class="friend-message-author">${esc(message.sender_id===userId?'我':peerName)} <time datetime="${esc(Number.isFinite(date.getTime())?date.toISOString():'')}">${esc(stamp(message.created_at))}</time></span><p>${esc(message.text)}</p></article>`;}).join('');
}
function chatHTML(person,userId,state={},renderAvatar) {
  if(!person)return `<div class="friends-chat-welcome"><div class="friends-welcome-constellation" aria-hidden="true"><span class="friends-welcome-mark">${glyph('friends')}</span><i>✦</i><i>◇</i><i>✧</i></div><span class="friends-welcome-eyebrow">旅途中的同行者</span><h2>和好友开启下一场决斗</h2><p>分享卡组、互通消息，记下属于你们的对局。</p><div class="friends-welcome-actions"><button type="button" class="primary" data-friends-open-tab="add">${glyph('add')}添加好友</button><button type="button" data-friends-open-tab="requests">查看申请</button></div></div>`;
  return `<header class="friends-chat-heading"><div class="friends-chat-person">${avatar(person,renderAvatar)}<div><h2>${esc(name(person))}</h2><div class="friend-list-meta">${status(person)}<span>@${esc(person.username)}</span></div></div></div><details class="friends-more"><summary aria-label="好友操作" title="好友操作">···</summary><div class="friends-more-menu"><button type="button" class="friend-remove" data-friend-remove="${esc(person.id)}">删除好友</button></div></details></header><div class="friends-history-tools"><button type="button" class="text-action" data-friend-older ${state.hasMore?.[person.id]?'':'hidden'}>查看更早的消息</button><span data-friend-chat-status role="status"></span></div><div class="friends-messages" role="log" aria-label="与 ${esc(name(person))} 的聊天记录" aria-live="polite" aria-relevant="additions text" tabindex="0">${messagesHTML(state.messages?.[person.id] || [],userId,name(person))}</div><form class="friends-composer" data-friend-compose><label class="friends-composer-label" for="friend-message-input">发送消息</label><textarea id="friend-message-input" name="text" rows="2" maxlength="2000" placeholder="写下想说的话…" required>${esc(state.drafts?.[person.id] || '')}</textarea><div class="friends-composer-footer"><span class="friends-hint">${person.online?'Enter 发送 · Shift + Enter 换行':'对方离线，消息将在上线后送达'}</span><button type="submit" class="primary" data-friend-send>${glyph('send')}<span>发送</span></button></div><p class="form-error" data-friend-send-error role="alert"></p></form>`;
}
export function renderFriendsPanel(snapshot=emptySnapshot(),user={},state={},helpers={}) {
  snapshot ||= emptySnapshot();
  const person=snapshot.items?.find(item=>item.id===state.selectedId),tab=tabs.includes(state.tab)?state.tab:'friends',renderAvatar=helpers.renderAvatar;
  return `<section class="friends-page" data-friends-tab="${tab}" aria-labelledby="friends-title"><header class="friends-heading"><div class="friends-title-group"><span class="friends-title-emblem" aria-hidden="true">${glyph('friends')}</span><div><span class="friends-title-kicker">决斗者手札</span><h1 id="friends-title">好友</h1><p>相遇于决斗，同行于旅途。</p></div></div><div class="friends-toolbar"><button type="button" class="friends-refresh-button" data-friends-refresh aria-label="刷新好友" title="刷新好友">${glyph('refresh')}<span>刷新</span></button><button type="button" class="friends-back-button" data-friends-back aria-label="返回首页">${glyph('arrow')}<span>返回首页</span></button></div></header><nav class="friends-tabs" data-friends-tabs role="tablist" aria-label="好友功能">${tabHTML(snapshot,tab)}</nav><p class="form-error friends-global-error" data-friends-error role="alert"></p><div class="friends-workspace"><aside class="friends-sidebar panel" aria-label="好友列表"><header class="friends-sidebar-heading"><div><span class="friends-sidebar-kicker">同行好友</span><h2>我的好友</h2></div><span class="friends-online-count" data-friends-count>${snapshot.items?.filter(item=>item.online).length || 0} / ${snapshot.items?.length || 0} 在线</span></header><label class="friends-list-filter" for="friend-list-filter">${glyph('search')}<input id="friend-list-filter" type="search" value="${esc(state.filter || '')}" autocomplete="off" placeholder="搜索好友" aria-label="搜索我的好友"></label><div class="friends-list" data-friends-list>${listHTML(snapshot,state.selectedId,state.filter || '',renderAvatar)}</div><footer class="friends-sidebar-footer"><button type="button" data-friends-open-tab="add">${glyph('add')}<span>添加好友</span></button><span data-friends-total>${snapshot.items?.length || 0} 位同行者</span></footer></aside><div class="friends-content"><section class="friends-chat panel" data-friends-chat data-friends-view="friends" id="friends-view-friends" role="tabpanel" aria-label="好友聊天" ${tab==='friends'?'':'hidden'}>${chatHTML(person,user.id,state,renderAvatar)}</section><section class="friends-requests-panel panel" data-friends-view="requests" id="friends-view-requests" role="tabpanel" aria-label="好友申请" ${tab==='requests'?'':'hidden'}><header class="friends-panel-heading"><span class="friends-panel-emblem" aria-hidden="true">${glyph('mail')}</span><div><h2 class="friends-panel-title">好友申请</h2><p class="friends-panel-intro">接受邀请，让下一场决斗多一位同行者。</p></div></header><div class="friends-requests" data-friends-requests>${requestsHTML(snapshot,false,renderAvatar)}</div></section><section class="friends-add-panel panel" data-friends-view="add" id="friends-view-add" role="tabpanel" aria-label="添加好友" ${tab==='add'?'':'hidden'}><header class="friends-panel-heading"><span class="friends-panel-emblem" aria-hidden="true">${glyph('add')}</span><div><h2 class="friends-panel-title">寻找同行者</h2><p class="friends-panel-intro">输入对方的完整用户名，发送一份好友申请。</p></div></header><div class="friends-add"><div class="friends-identity-card"><span class="friends-identity-emblem" aria-hidden="true">◇</span><div><small>我的用户名</small><strong>${esc(user.username)}</strong></div><span class="friends-identity-hint">告诉好友这个名字</span></div><form data-friend-search-form><label for="friend-search-input">对方用户名</label><div class="friends-search-row">${glyph('search')}<input id="friend-search-input" name="username" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="输入完整用户名" value="${esc(state.searchUsername || '')}" required><button type="submit" class="primary" data-friend-search>查找</button></div><p class="friends-hint friends-search-hint">显示名称可能重复，请使用账号的用户名。</p></form><div class="friends-search-results" data-friend-search-result aria-live="polite"><div class="friends-search-empty"><span aria-hidden="true">✧</span><p>好友的下一条消息，从这里开始。</p></div></div></div></section></div></div></section>`;
}

export function mountFriendsPanel(host,options={}) {
  const {api,user={},onSnapshot=()=>{},confirm,isCurrent=()=>true}=options;
  if(typeof api!=='function')throw new TypeError('Friends panel requires an API client');
  const doc=options.document || host.ownerDocument || globalThis.document,
    win=options.window || doc?.defaultView || globalThis,
    later=options.setTimeout || globalThis.setTimeout,
    cancel=options.clearTimeout || globalThis.clearTimeout;
  const state=options.state || {};
  state.drafts ||= {};state.messages ||= {};state.hasMore ||= {};state.retry ||= {};state.tailCursor ||= {};
  state.tab=tabs.includes(state.tab)?state.tab:'friends';state.filter ||= '';
  const renderAvatar=options.renderAvatar;
  for(const [id,messages] of Object.entries(state.messages))if(!Object.prototype.hasOwnProperty.call(state.tailCursor,id))state.tailCursor[id]=Number(messages.at(-1)?.id || 0);
  let snapshot=options.initialSnapshot || emptySnapshot(),alive=true,timer=null,
    listVersion=0,chatVersion=0,searchVersion=0,writeVersion=0,mutationBusy=false,
    chatBusy=false,refreshing=false,readBusy=false,pollBusy=false;
  const controllers=new Set(),readThrough=new Map(),sends=new Map();
  const valid=()=>alive && host.isConnected!==false && isCurrent();
  const visible=()=>doc?.hidden!==true;
  const query=selector=>host.querySelector(selector);
  const selected=()=>snapshot.items?.find(item=>item.id===state.selectedId);
  const request=async(path,method='GET',body)=>{
    const controller=new AbortController();controllers.add(controller);
    try {
      const result=await api(path,method,body,{signal:controller.signal,timeoutMs:10000});
      if(!valid()){const error=new Error('好友页面已关闭');error.name='AbortError';throw error;}
      return result;
    } finally {controllers.delete(controller);}
  };
  const feedback=(selector,text)=>{if(valid() && query(selector))query(selector).textContent=text || '';};
  const failure=(error,selector='[data-friends-error]')=>{
    if(!valid() || error.name==='AbortError')return;
    feedback(selector,error.message || '暂时无法同步，请重试。');
  };
  function paintViews() {
    const page=query('.friends-page');if(page?.dataset)page.dataset.friendsTab=state.tab;
    for(const tab of tabs){const panel=query(`[data-friends-view="${tab}"]`);if(panel)panel.hidden=state.tab!==tab;}
    const tabBar=query('[data-friends-tabs]'),html=tabHTML(snapshot,state.tab);
    if(tabBar && tabBar.innerHTML!==html)tabBar.innerHTML=html;
  }
  function openTab(tab,{load=true,focus=false}={}) {
    if(!valid() || !tabs.includes(tab))return;
    state.tab=tab;paintViews();
    if(tab==='friends' && load && selected())loadMessages();
    if(focus)query(tab==='add'?'#friend-search-input':tab==='friends'?'#friend-list-filter':`[data-friends-tab="${tab}"]`)?.focus({preventScroll:true});
  }
  function paintList() {
    if(!valid())return;
    const list=query('[data-friends-list]'),html=listHTML(snapshot,state.selectedId,state.filter,renderAvatar),scrollTop=list?.scrollTop;
    const focusedId=doc?.activeElement?.dataset?.friendSelect;
    if(list && list.innerHTML!==html){list.innerHTML=html;list.scrollTop=scrollTop || 0;if(focusedId)query(`[data-friend-select="${focusedId}"]`)?.focus({preventScroll:true});}
    query('[data-friends-count]').textContent=`${snapshot.items?.filter(item=>item.online).length || 0} / ${snapshot.items?.length || 0} 在线`;
    if(query('[data-friends-total]'))query('[data-friends-total]').textContent=`${snapshot.items?.length || 0} 位同行者`;
    const requests=query('[data-friends-requests]'),requestHTML=requestsHTML(snapshot,mutationBusy,renderAvatar);
    if(requests && requests.innerHTML!==requestHTML)requests.innerHTML=requestHTML;
    if(selected()) {
      const person=query('.friends-chat-person'),html=`${avatar(selected(),renderAvatar)}<div><h2>${esc(name(selected()))}</h2><div class="friend-list-meta">${status(selected())}<span>@${esc(selected().username)}</span></div></div>`;
      if(person && person.innerHTML!==html)person.innerHTML=html;
      const hint=query('.friends-composer-footer .friends-hint');if(hint)hint.textContent=selected().online?'Enter 发送 · Shift + Enter 换行':'对方离线，消息将在上线后送达';
    }
    paintViews();
  }
  function updateSnapshot(value,{local=false}={}) {
    if(!valid() || !value || !Array.isArray(value.items) || mutationBusy && !local)return;
    snapshot=value;
    if(state.selectedId && !selected()) {
      state.selectedId=null;chatVersion++;
      query('[data-friends-chat]').innerHTML=chatHTML(null,user.id,state,renderAvatar);
    }
    paintList();
  }
  const commit=value=>{if(valid()){updateSnapshot(value,{local:true});onSnapshot(value);}};
  function paintMessages({bottom=false,older=false}={}) {
    const node=query('.friends-messages');if(!node || !selected())return;
    const oldTop=node.scrollTop,oldHeight=node.scrollHeight,
      stick=bottom || node.scrollHeight-node.scrollTop-node.clientHeight<48;
    const content=messagesHTML(state.messages[state.selectedId] || [],user.id,name(selected()));
    if(node.innerHTML!==content)node.innerHTML=content;
    if(older)node.scrollTop=oldTop+node.scrollHeight-oldHeight;
    else if(stick)node.scrollTop=node.scrollHeight;
    const button=query('[data-friend-older]');if(button){button.hidden=!state.hasMore[state.selectedId];button.disabled=chatBusy;}
  }
  function mergeMessages(id,items) {
    const merged=new Map((state.messages[id] || []).map(message=>[String(message.id),message]));
    for(const message of items || [])merged.set(String(message.id),message);
    state.messages[id]=[...merged.values()].sort((a,b)=>Number(a.id)-Number(b.id));
  }
  function historyEndVisible(node) {
    const last=node.lastElementChild;
    if(!last?.getBoundingClientRect)return true;
    const bounds=last.getBoundingClientRect(),page=host.closest?.('#page'),clip=page?.getBoundingClientRect?.();
    const top=Math.max(0,clip?.top || 0),bottom=Math.min(win?.innerHeight || Infinity,clip?.bottom || Infinity);
    return bounds.bottom>top && bounds.bottom<=bottom+2;
  }
  async function markRead() {
    const id=state.selectedId,node=query('.friends-messages'),through=Number(state.tailCursor[id] || 0);
    if(!valid() || !visible() || state.tab!=='friends' || !selected() || !node || node.scrollHeight-node.scrollTop-node.clientHeight>=48 || !historyEndVisible(node) || !through || through<=(readThrough.get(id)||0) || readBusy || mutationBusy)return;
    readBusy=true;listVersion++;const version=++writeVersion;
    try {const result=await request(`/api/friends/${encodeURIComponent(id)}/read`,'POST',{through_id:through});readThrough.set(id,through);if(version===writeVersion && !mutationBusy){listVersion++;commit(result);}}
    catch(error){failure(error,'[data-friend-chat-status]');}
    finally {readBusy=false;listVersion++;writeVersion++;}
  }
  async function loadMessages({older=false,first=false}={}) {
    const id=state.selectedId,version=chatVersion;
    if(!valid() || !visible() || state.tab!=='friends' || !selected() || chatBusy)return;
    chatBusy=true;
    feedback('[data-friend-chat-status]',older?'正在读取更早的消息…':first?'正在读取聊天记录…':'');
    if(query('[data-friend-older]'))query('[data-friend-older]').disabled=true;
    try {
      const before=older?state.messages[id]?.[0]?.id:null,after=!older?Number(state.tailCursor[id] || 0):0,
        result=await request(`/api/friends/${encodeURIComponent(id)}/messages?limit=50${before?`&before=${encodeURIComponent(before)}`:after?`&after=${encodeURIComponent(after)}`:''}`);
      if(id!==state.selectedId || version!==chatVersion)return;
      const incoming=[...(result.items || [])];
      let page=result;
      // The cursor advances only from server history, never from an optimistic
      // or POST-confirmed own message that might follow unseen incoming text.
      while(!older && after && page.has_more && page.items?.length) {
        const cursor=page.items.at(-1).id;
        page=await request(`/api/friends/${encodeURIComponent(id)}/messages?limit=50&after=${encodeURIComponent(cursor)}`);
        if(id!==state.selectedId || version!==chatVersion || !visible())return;
        incoming.push(...(page.items || []));
        if(!page.items?.length || Number(page.items.at(-1).id)<=Number(cursor))break;
      }
      mergeMessages(id,incoming);
      if(!older && incoming.length)state.tailCursor[id]=incoming.reduce((cursor,item)=>Math.max(cursor,Number(item.id)),after);
      if(older || !after)state.hasMore[id]=!!result.has_more;
      feedback('[data-friend-chat-status]','');
      paintMessages({bottom:first,older});
      await markRead();
    } catch(error){if(id===state.selectedId && version===chatVersion)failure(error,'[data-friend-chat-status]');}
    finally {if(id===state.selectedId && version===chatVersion){chatBusy=false;if(query('[data-friend-older]'))query('[data-friend-older]').disabled=false;}}
  }
  function select(id) {
    if(!valid() || !snapshot.items?.some(item=>item.id===id))return;
    openTab('friends',{load:false});
    if(state.selectedId===id){loadMessages();query('#friend-message-input')?.focus({preventScroll:true});return;}
    state.selectedId=id;chatVersion++;chatBusy=false;
    query('[data-friends-chat]').innerHTML=chatHTML(selected(),user.id,state,renderAvatar);
    paintList();paintMessages({bottom:true});loadMessages({first:true});
    if(sends.has(id)){query('[data-friend-send]').disabled=true;query('[data-friend-send]').innerHTML=`${glyph('send')}<span>发送中…</span>`;}
    query('#friend-message-input')?.focus({preventScroll:true});
  }
  async function refresh() {
    if(!valid() || refreshing || mutationBusy || readBusy)return;
    refreshing=true;const version=++listVersion,writing=writeVersion;
    if(query('[data-friends-refresh]'))query('[data-friends-refresh]').disabled=true;
    try {
      const result=await request('/api/friends');
      if(version===listVersion && writing===writeVersion && !mutationBusy && !readBusy){commit(result);feedback('[data-friends-error]','');}
    } catch(error){if(version===listVersion)failure(error);}
    finally {refreshing=false;if(valid() && query('[data-friends-refresh]'))query('[data-friends-refresh]').disabled=false;}
  }
  async function mutate(path,method='POST',body={}) {
    if(mutationBusy || !valid())return;
    mutationBusy=true;listVersion++;writeVersion++;paintList();
    try {const result=await request(path,method,body);commit(result);feedback('[data-friends-error]','');return true;}
    catch(error){failure(error);return false;}
    finally {mutationBusy=false;listVersion++;writeVersion++;paintList();}
  }
  async function search() {
    const input=query('#friend-search-input'),username=input.value.trim(),version=++searchVersion;
    if(!username)return;
    query('[data-friend-search]').disabled=true;
    query('[data-friend-search-result]').innerHTML='<div class="friends-search-loading" role="status"><span class="friends-loading-star" aria-hidden="true">✦</span><p>正在寻找同行者…</p></div>';
    try {
      const result=await request(`/api/friends/search?username=${encodeURIComponent(username)}`);
      if(version!==searchVersion || input.value.trim()!==username)return;
      const person=result.user;
      query('[data-friend-search-result]').innerHTML=!person?'<p class="friends-hint">没有找到这个用户名，请确认输入是否正确。</p>':`<article class="friend-search-result">${avatar(person,renderAvatar)}<div class="friend-request-copy"><strong>${esc(name(person))}</strong><span>@${esc(person.username)}</span>${status(person)}</div>${person.relationship==='none'?`<button type="button" class="primary" data-friend-add="${esc(person.username)}">加好友</button>`:person.relationship==='friend'?`<button type="button" class="primary" data-friend-select="${esc(person.id)}">开始聊天</button>`:person.relationship==='incoming' || person.relationship==='outgoing'?`<span class="friends-hint">${person.relationship==='incoming'?'对方已发来申请':'已发送申请'}</span><button type="button" data-friends-open-tab="requests">查看申请</button>`:'<span class="friends-hint">这是你自己</span>'}</article>`;
    } catch(error){
      if(valid() && version===searchVersion && input.value.trim()===username && error.name!=='AbortError') {
        query('[data-friend-search-result]').innerHTML=`<div class="friends-search-empty friends-search-error" role="alert"><span aria-hidden="true">◇</span><h3>查找未完成</h3><p>${esc(error.message || '连接暂时中断，请重新查找。')}</p><button type="button" data-friends-search-retry>重新查找</button></div>`;
      }
    }
    finally {if(valid() && version===searchVersion)query('[data-friend-search]').disabled=false;}
  }
  async function send() {
    const id=state.selectedId,input=query('#friend-message-input'),text=input?.value.trim(),version=chatVersion;
    if(!valid() || !selected() || sends.has(id) || !text)return;
    if(Array.from(text).length>2000){feedback('[data-friend-send-error]','消息最多 2000 个字符。');return;}
    const retry=state.retry[id]?.text===text?state.retry[id]:{text,client_id:globalThis.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(36).slice(2)}`};
    state.retry[id]=retry;state.drafts[id]=input.value;sends.set(id,true);listVersion++;writeVersion++;
    query('[data-friend-send]').disabled=true;query('[data-friend-send]').innerHTML=`${glyph('send')}<span>发送中…</span>`;
    feedback('[data-friend-send-error]','');
    try {
      const result=await request(`/api/friends/${encodeURIComponent(id)}/messages`,'POST',retry);
      listVersion++;writeVersion++;
      mergeMessages(id,[result.message]);delete state.retry[id];
      if((state.drafts[id] || '').trim()===text) {
        state.drafts[id]='';
        const currentInput=state.selectedId===id?query('#friend-message-input'):null;
        if(currentInput?.value.trim()===text)currentInput.value='';
      }
      if(state.selectedId===id){paintMessages({bottom:version===chatVersion});await loadMessages();}
      await refresh();
    } catch(error){if(state.selectedId===id && version===chatVersion)failure(error,'[data-friend-send-error]');}
    finally {
      sends.delete(id);
      if(valid() && state.selectedId===id){query('[data-friend-send]').disabled=false;query('[data-friend-send]').innerHTML=`${glyph('send')}<span>发送</span>`;if(version===chatVersion)input.focus({preventScroll:true});}
    }
  }
  const schedule=()=>{if(alive){cancel(timer);timer=later(tick,4000);}};
  async function tick() {
    if(!valid()){destroy();return;}
    if(visible() && !pollBusy){pollBusy=true;try{await Promise.allSettled([refresh(),loadMessages()]);}finally{pollBusy=false;}}
    schedule();
  }
  const resume=()=>{if(valid() && visible()){cancel(timer);tick();}};
  async function click(event) {
    const target=event.target?.closest?.('button');if(!target || target.disabled || !host.contains(target))return;
    const data=target.dataset;
    if(data.friendsTab)openTab(data.friendsTab);
    else if(data.friendsOpenTab)openTab(data.friendsOpenTab,{focus:true});
    else if('friendsBack' in data)options.onBack?.();
    else if('friendsSearchRetry' in data)await search();
    else if(data.friendSelect)select(data.friendSelect);
    else if('friendsRefresh' in data){await refresh();await loadMessages();}
    else if('friendOlder' in data)await loadMessages({older:true});
    else if(data.friendAccept) {
      const invitation=snapshot.requests?.incoming?.find(item=>item.id===data.friendAccept);
      if(await mutate(`/api/friends/requests/${encodeURIComponent(data.friendAccept)}/accept`)) {openTab('friends',{load:false});if(invitation?.user?.id)select(invitation.user.id);}
    }
    else if(data.friendReject)await mutate(`/api/friends/requests/${encodeURIComponent(data.friendReject)}/reject`);
    else if(data.friendCancel)await mutate(`/api/friends/requests/${encodeURIComponent(data.friendCancel)}`,'DELETE',undefined);
    else if(data.friendAdd){const done=await mutate('/api/friends/requests','POST',{username:data.friendAdd});if(valid() && done)query('[data-friend-search-result]').innerHTML=`<div class="friends-search-success" role="status"><span aria-hidden="true">${glyph('check')}</span><h3>好友申请已发送</h3><p>等待 ${esc(data.friendAdd)} 接受后，就能开始聊天。</p><button type="button" data-friends-open-tab="requests">查看已发送的申请</button></div>`;}
    else if(data.friendRemove) {
      const id=data.friendRemove,person=snapshot.items.find(item=>item.id===id),action=()=>valid()?mutate(`/api/friends/${encodeURIComponent(id)}`,'DELETE',undefined):undefined;
      const menu=query('.friends-more');if(menu)menu.open=false;
      if(confirm)confirm('删除好友',`删除 ${name(person)} 后，双方将解除好友关系，无法继续发送消息。` ,action,'删除好友');
      else if(win.confirm?.(`删除 ${name(person)}？双方将解除好友关系。`))await action();
    }
  }
  const submit=event=>{
    if(event.target.matches?.('[data-friend-search-form]')){event.preventDefault();search();}
    else if(event.target.matches?.('[data-friend-compose]')){event.preventDefault();send();}
  };
  const input=event=>{
    if(event.target.id==='friend-message-input' && state.selectedId)state.drafts[state.selectedId]=event.target.value;
    else if(event.target.id==='friend-list-filter'){state.filter=event.target.value;paintList();}
    else if(event.target.id==='friend-search-input'){
      state.searchUsername=event.target.value;searchVersion++;
      if(query('[data-friend-search]'))query('[data-friend-search]').disabled=false;
      const result=query('[data-friend-search-result]');
      if(result)result.innerHTML='<div class="friends-search-empty"><span aria-hidden="true">✧</span><p>填写用户名后，点击查找。</p></div>';
    }
  };
  const keydown=event=>{
    if(event.target.id==='friend-message-input' && event.key==='Enter' && !event.shiftKey && !event.isComposing){event.preventDefault();send();}
    if(event.key==='Escape'){const menu=query('.friends-more');if(menu?.open){event.preventDefault();menu.open=false;query('.friends-more > summary')?.focus({preventScroll:true});}}
    const current=event.target.dataset?.friendsTab;
    if(current && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
      event.preventDefault();const index=tabs.indexOf(current),next=event.key==='Home'?tabs[0]:event.key==='End'?tabs.at(-1):tabs[(index+(event.key==='ArrowRight'?1:tabs.length-1))%tabs.length];
      openTab(next);query(`[data-friends-tab="${next}"]`)?.focus({preventScroll:true});
    }
  };
  const scroll=event=>{if(event.target===query('.friends-messages'))markRead();};
  const outsideClick=event=>{
    if(!valid())return;const details=query('.friends-more');
    if(details?.open && !details.contains?.(event.target))details.open=false;
  };
  function destroy() {
    if(!alive)return;alive=false;cancel(timer);listVersion++;chatVersion++;searchVersion++;
    for(const controller of controllers)controller.abort();controllers.clear();
    host.removeEventListener('click',click);host.removeEventListener('submit',submit);host.removeEventListener('input',input);host.removeEventListener('keydown',keydown);host.removeEventListener('scroll',scroll,true);
    doc?.removeEventListener?.('visibilitychange',resume);win?.removeEventListener?.('online',resume);
    doc?.removeEventListener?.('click',outsideClick);
    doc?.removeEventListener?.('scroll',markRead,true);win?.removeEventListener?.('resize',markRead);
  }
  host.innerHTML=renderFriendsPanel(snapshot,user,state,{renderAvatar});
  host.addEventListener('click',click);host.addEventListener('submit',submit);host.addEventListener('input',input);host.addEventListener('keydown',keydown);host.addEventListener('scroll',scroll,true);
  doc?.addEventListener?.('visibilitychange',resume);win?.addEventListener?.('online',resume);
  doc?.addEventListener?.('click',outsideClick);
  doc?.addEventListener?.('scroll',markRead,true);win?.addEventListener?.('resize',markRead);
  paintMessages({bottom:true});refresh();if(selected())loadMessages({first:true});schedule();
  return {state,updateSnapshot,refresh,select,openTab,destroy};
}
