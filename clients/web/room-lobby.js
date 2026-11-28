/** Custom rooms expose seats and readiness; card contents stay in the duel. */
import {icon} from './ui-icons.js';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const statusName = status => ({waiting:'等待对手',playing:'对战中',finished:'已结束',closed:'已关闭'})[status] || '等待对手';

export function normalizeRoomCode(value, base='http://localhost/') {
  const source=String(value || '').trim();
  if(!source)return '';
  try { if(source.includes('://') || source.startsWith('/'))return new URL(source,base).searchParams.get('room')?.trim().toUpperCase() || ''; }
  catch { return ''; }
  return source.toUpperCase();
}
export function readRoomInvitation(url) {
  try {
    const parsed=new URL(url),code=normalizeRoomCode(parsed.searchParams.get('room'));
    return code ? {code,role:parsed.searchParams.get('role')==='spectator'?'spectator':'player'} : null;
  } catch { return null; }
}
export function roomInvitationURL(room,role='player',base='http://localhost/') {
  const url=new URL(base);
  url.pathname='/';url.search='';url.hash='';
  url.searchParams.set('room',room.code || room.id);
  url.searchParams.set('role',role==='spectator'?'spectator':'player');
  return url.href;
}
export function roomRulesText(settings={}) {
  const turnOrder={random:'随机先后手',host:'房主先手',guest:'客人先手'}[settings.turn_order] || '随机先后手';
  return `大师规则 ${settings.master_rule || 5} · LP ${settings.lp ?? 8000} · 起手 ${settings.starting_hand ?? 5} 张 · 每回合抽 ${settings.draw_count ?? 1} 张 · ${turnOrder}${settings.no_shuffle?' · 不洗牌':''}`;
}
function deckOptions(decks,current,esc) {
  if(!decks.length)return '<option value="" selected disabled>暂无卡组</option>';
  return decks.map(deck=>`<option value="${esc(deck.id)}" ${deck.id===current?'selected':''}>${esc(deck.name)}</option>`).join('');
}

export function renderBattleModeTabs(active='custom') {
  return `<div class="library-tabs battle-mode-tabs" role="group" aria-label="对战模式">${[['cpu','人机对战'],['player-ai','玩家 vs AI'],['ai-vs-ai','AI vs AI'],['match','匹配对战'],['custom','自定义对战']].map(([id,title])=>`<button type="button" data-battle-tab="${id}" class="${active===id?'active':''}" aria-pressed="${active===id}">${title}</button>`).join('')}</div>`;
}
export function renderRoomInvitationList(items=[],state={},helpers={}) {
  const esc=helpers.esc || escapeHTML,decks=state.decks || [],busy=!!state.busy;
  const cards=items.map(item=>{
    const player=item.role!=='spectator',inviter=item.inviter || {},
      name=inviter.name || inviter.username || '好友',
      current=[state.invitationDecks?.[item.id],state.deckId,decks[0]?.id].find(id=>decks.some(deck=>deck.id===id));
    return `<article class="room-inbox-card" data-room-invitation="${esc(item.id)}">
      <header class="room-inbox-card-heading"><span class="room-invitation-role">${player?'对战邀请':'观战邀请'}</span><span class="room-invitation-room">房间 ${esc(item.code || item.room_id)}</span></header>
      <div class="room-inbox-identity"><h3>${esc(item.room_name || '好友房间')}</h3><p class="room-invitation-sender"><strong>${esc(name)}</strong>${inviter.username && inviter.username!==name?`<span class="room-inviter-username">@${esc(inviter.username)}</span>`:''}<span>邀请你${player?'对战':'观战'}</span></p></div>
      ${player?`<label class="room-invitation-deck">使用卡组<select data-room-invitation-deck="${esc(item.id)}" ${busy || !decks.length?'disabled':''}>${deckOptions(decks,current,esc)}</select></label>${!decks.length?'<p class="room-invitation-hint" role="status">先创建一副卡组，即可接受对战邀请。</p><button type="button" class="text-action room-invitation-create-deck" data-room-invitation-create-deck '+(busy?'disabled':'')+'>创建卡组 →</button>':''}`:'<p class="room-invitation-hint">直接进入观战，无需选择卡组。</p>'}
      <div class="room-inbox-actions"><button type="button" data-room-invitation-decline="${esc(item.id)}" ${busy?'disabled':''}>拒绝</button><button type="button" class="primary" data-room-invitation-accept="${esc(item.id)}" ${busy || player && !decks.length?'disabled':''}>${player?'接受对战':'接受观战'}</button></div>
    </article>`;
  }).join('');
  return `<section class="room-inbox" aria-label="收到的邀请" aria-busy="${busy}">
    <header class="room-section-heading room-inbox-heading"><div class="room-inbox-title"><span class="room-inbox-symbol">${icon('user')}</span><h2>收到的邀请</h2></div><span class="room-inbox-count">${items.length} 条待处理</span></header>
    <p class="muted">好友发来的对战与观战邀请，五分钟内有效。</p>
    <div class="room-inbox-tools">${state.username?`<p class="room-inbox-account">用户名 <strong data-user-content>${esc(state.username)}</strong></p>`:''}<button type="button" class="text-action room-inbox-refresh" data-room-invitations-refresh aria-label="刷新收到的邀请" ${busy?'disabled':''}>刷新邀请</button></div>
    ${state.error?`<p class="form-error room-inbox-error" role="alert">${esc(state.error)}</p>`:''}
    ${busy?'<p class="room-inbox-status" role="status">正在处理邀请…</p>':''}
    ${items.length?`<div class="room-inbox-list">${cards}</div>`:`<div class="room-inbox-empty"><span class="room-inbox-empty-mark" aria-hidden="true">${icon('user')}</span><p>还没有收到邀请</p><small>好友可以通过用户名邀请你，收到后会显示在这里。</small></div>`}
  </section>`;
}
function usernameInvitationForm(room,state,esc) {
  if(room.host_id!==state.userId || ['closed','finished'].includes(room.status))return '';
  const player=room.status==='waiting' && (room.players?.length || 0)<2,
    spectator=room.allow_spectators===true;
  if(!player && !spectator)return '';
  return `<form id="room-username-invite-form" class="room-username-invite" aria-busy="${!!state.inviteBusy}">
    <label class="room-invite-field" for="room-invite-username">用户名<input id="room-invite-username" name="username" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="32" placeholder="输入对方用户名" value="${esc(state.inviteUsername || '')}" aria-describedby="room-invite-feedback${state.inviteError?' room-invite-error':''}" ${state.inviteError?'aria-invalid="true"':''} required ${state.inviteBusy?'disabled':''}></label>
    <label class="room-invite-field" for="room-invite-role">邀请方式<select id="room-invite-role" ${state.inviteBusy?'disabled':''}>${player?`<option value="player" ${state.inviteRole!=='spectator'?'selected':''}>邀请对战</option>`:''}${spectator?`<option value="spectator" ${state.inviteRole==='spectator' || !player?'selected':''}>邀请观战</option>`:''}</select></label>
    <button type="submit" class="primary" ${state.inviteBusy?'disabled':''}>${state.inviteBusy?'正在发送…':'发送邀请'}</button>
    <p id="room-invite-feedback" class="room-invite-feedback${state.inviteMessage?' room-invite-feedback--success':''}" role="status">${esc(state.inviteMessage || '对方可在自定义对战中接受邀请。')}</p>
    ${state.inviteError?`<p id="room-invite-error" class="form-error" role="alert">${esc(state.inviteError)}</p>`:''}
  </form>`;
}

export function renderRoomDirectory(state={},helpers={}) {
  const esc=helpers.esc || escapeHTML,rooms=state.items || [];
  return `<section class="custom-rooms custom-room-directory" aria-labelledby="rooms-title"><div class="room-mode-toolbar">${renderBattleModeTabs()}<button class="text-action room-mode-back" data-nav="modes">返回模式</button></div><div class="page-heading"><div><h1 id="rooms-title">自定义对战</h1><p>创建房间，与好友对战或一起观战。</p></div><div class="button-row"><button data-room-refresh ${state.loading?'disabled':''}>刷新列表</button><button class="primary" data-room-create>创建房间</button></div></div>
    <div class="room-directory-workspace"><div class="room-directory-main"><div class="room-section-heading"><h2>公开房间</h2><span>${rooms.length} 个房间</span></div><form class="panel room-join-form" id="room-join-form"><label class="room-code-field">房间号或邀请链接<input id="room-join-code" maxlength="2048" placeholder="输入房间号或粘贴邀请链接" value="${esc(state.joinCode || '')}" autocomplete="off" required></label><label>进入方式<select id="room-join-role"><option value="player" ${state.joinRole!=='spectator'?'selected':''}>加入对战</option><option value="spectator" ${state.joinRole==='spectator'?'selected':''}>加入观战</option></select></label><button class="primary" type="submit">进入房间</button></form>
    ${state.activeRoomId?`<div class="room-return panel"><span>你已加入一个房间。</span><button data-room-view="${esc(state.activeRoomId)}">返回我的房间 →</button></div>`:''}
    <div class="form-error" id="room-directory-error" role="alert">${esc(state.error || '')}</div>
    <div class="room-directory">${rooms.length?rooms.map(room=>`<article class="panel room-directory-card"><header><div><span class="room-code">${esc(room.code || room.id)}</span><h2>${esc(room.name)}</h2></div><span class="room-status">${statusName(room.status)}</span></header><p>${esc(roomRulesText(room.settings))}</p><div class="room-members">${esc((room.players || []).map(player=>player.name).join(' vs ') || '等待玩家')}<span>${room.players?.length || 0}/2 位玩家${room.allow_spectators?` · ${room.spectators?.length ?? room.spectator_count ?? 0} 位观众`:''}</span></div><footer><button data-room-view="${esc(room.code || room.id)}" data-room-role="player">查看房间</button>${room.allow_spectators && !['closed','finished'].includes(room.status)?`<button data-room-view="${esc(room.code || room.id)}" data-room-role="spectator">观战 →</button>`:''}</footer></article>`).join(''):state.loading?'<div class="loading">正在读取房间…</div>':'<div class="empty"><h2>暂无公开房间</h2><p>创建房间邀请好友，或使用房间号加入。</p></div>'}</div></div><aside class="panel room-directory-sidebar">${renderRoomInvitationList(state.invitations || [],{...state,error:state.invitationError},helpers)}</aside></div></section>`;
}

export function renderRoomCreateForm({decks=[],deckId,name='',settings={}}={},helpers={}) {
  const esc=helpers.esc || escapeHTML;
  return `<form id="room-create-form" class="room-create-form"><label>房间名称<input id="room-create-name" maxlength="60" value="${esc(name)}" placeholder="好友决斗" required></label><label>我的卡组<select id="room-create-deck" required>${deckOptions(decks,deckId,esc)}</select></label><div class="room-form-grid"><label>可见范围<select id="room-create-visibility"><option value="public">公开 · 显示在房间列表</option><option value="private">私有 · 通过邀请进入</option></select></label><label>大师规则<select id="room-create-rule">${[1,2,3,4,5].map(rule=>`<option value="${rule}" ${rule===(settings.master_rule || 5)?'selected':''}>大师规则 ${rule}${rule===5?'（2020）':''}</option>`).join('')}</select></label><label>先后手<select id="room-create-turn-order">${[['random','随机先后手'],['host','房主先手'],['guest','客人先手']].map(([value,label])=>`<option value="${value}" ${value===(['random','host','guest'].includes(settings.turn_order)?settings.turn_order:'random')?'selected':''}>${label}</option>`).join('')}</select></label><label>初始 LP<input id="room-create-lp" type="number" min="1" max="2147483647" value="${settings.lp ?? 8000}" required></label><label>起手张数<input id="room-create-hand" type="number" min="0" max="40" value="${settings.starting_hand ?? 5}" required></label><label>每回合抽卡<input id="room-create-draw" type="number" min="0" max="40" value="${settings.draw_count ?? 1}" required></label></div><div class="room-form-checks"><label><input id="room-create-watch" type="checkbox" checked> 允许观战</label><label><input id="room-create-no-shuffle" type="checkbox" ${settings.no_shuffle?'checked':''}> 不洗牌</label></div><p class="form-error" id="room-create-error" role="alert"></p><div class="modal-buttons"><button type="button" data-room-create-cancel>取消</button><button class="primary" type="submit" ${!decks.length?'disabled':''}>创建并进入</button></div></form>`;
}

export function renderCustomRoom(room,state={},helpers={}) {
  const esc=helpers.esc || escapeHTML;
  if(!room)return `<section class="custom-rooms"><div class="room-mode-toolbar">${renderBattleModeTabs()}<button class="text-action room-mode-back" data-nav="rooms">返回大厅</button></div><div class="page-heading"><h1>进入房间</h1><button data-nav="rooms">返回大厅</button></div><div class="form-error" role="alert">${esc(state.error || '')}</div>${state.loading?'<div class="loading">正在读取房间…</div>':'<button data-room-reload>重新连接</button>'}</section>`;
  const players=room.players || [],self=players.find(player=>player.id===state.userId),member=!!room.my_role,host=room.host_id===state.userId;
  const waiting=room.status==='waiting',playing=room.status==='playing',ended=['closed','finished'].includes(room.status),busy=!!state.busy;
  const ready=players.length===2 && players.every(player=>player.ready);
  const invitationForm=usernameInvitationForm(room,state,esc),
    playerLink=waiting && players.length<2,spectatorLink=room.allow_spectators && !ended;
  const links=playerLink || spectatorLink?`<section class="room-link-invites" aria-label="邀请链接"><p class="room-link-invites-label">邀请链接</p><p class="muted">${room.visibility==='private'?'私有房间通过邀请链接或房间号加入。':'也可以复制链接，邀请好友进入房间。'}</p><div class="room-link-invites-actions">${playerLink?'<button type="button" data-room-invite="player">复制对战链接</button>':''}${spectatorLink?'<button type="button" data-room-invite="spectator">复制观战链接</button>':''}</div></section>`:'';
  return `<section class="custom-rooms room-lobby" aria-labelledby="room-title"><div class="room-mode-toolbar">${renderBattleModeTabs()}<button class="text-action room-mode-back" data-nav="rooms">返回大厅</button></div><div class="page-heading"><div><div class="room-code">房间号 ${esc(room.code || room.id)}</div><h1 id="room-title">${esc(room.name)}</h1><p>${esc(roomRulesText(room.settings))}</p></div><div class="button-row"><span class="room-status">${statusName(room.status)}</span><button data-room-reload>刷新</button></div></div><div class="form-error" id="room-lobby-error" role="alert">${esc(state.error || '')}</div>
    <div class="room-lobby-layout"><div><div class="room-seats">${[0,1].map(index=>{const player=players[index];return `<article class="panel room-seat ${player?.ready?'ready':''}"><span class="room-seat-number">PLAYER ${index+1}</span><h2>${esc(player?.name || '等待对手加入')}</h2><p>${player?`${player.id===room.host_id?'房主 · ':''}${esc(player.deck_name || '已选择卡组')}`:'复制对战邀请，或让对手输入房间号。'}</p><span class="room-ready-label">${player?player.ready?'已准备':'尚未准备':'空位'}</span></article>`;}).join('')}</div>
    ${waiting && self?`<section class="panel room-readiness"><div class="room-readiness-heading"><h2>对战准备</h2><span>${ready?'可以开始':self.ready?'你已准备':'选择卡组后准备'}</span></div><label>我的卡组<select id="room-player-deck" ${busy || self.ready?'disabled':''}>${deckOptions(state.decks || [],room.my_deck_id || state.deckId,esc)}</select></label><div class="button-row"><button data-room-ready ${busy?'disabled':''}>${self.ready?'取消准备':'准备对战'}</button>${host?`<button class="primary" data-room-start ${busy || !ready?'disabled':''}>开始对战</button>`:''}</div><p class="muted">${ready?'双方已准备，由房主开始对战。':players.length<2?'准备好卡组后，邀请好友加入房间。':'双方准备完成后，由房主开始对战。'}</p></section>`:''}
    ${!member && !ended?`<section class="panel room-join-choice"><h2>${state.invitedRole==='spectator'?'好友邀请你观战':'加入这个房间'}</h2>${waiting && players.length<2?`<label>我的卡组<select id="room-player-deck">${deckOptions(state.decks || [],state.deckId,esc)}</select></label><button class="primary" data-room-join="player" ${busy || !state.decks?.length?'disabled':''}>加入对战</button>`:''}${room.allow_spectators?`<button data-room-join="spectator" ${busy?'disabled':''}>${playing?'加入并观战':'加入观战'}</button>`:'<p class="muted">本房间未开放观战。</p>'}${playing?'<p class="muted">对战已开始，玩家席位已锁定。</p>':''}</section>`:''}
    ${playing && member?`<section class="panel room-readiness"><h2>对战进行中</h2><button class="primary" data-room-enter-duel>${room.my_role==='spectator'?'进入观战':'返回对战'} →</button></section>`:''}
    ${ended?`<div class="panel room-readiness"><h2>${statusName(room.status)}</h2><p>返回大厅，开始新的对战。</p></div>`:''}</div>
    <aside class="panel room-invitations"><h2>${invitationForm?'邀请好友':'房间信息'}</h2>${invitationForm}${links}<div class="room-spectators"><div class="room-spectators-heading"><h3>观众</h3><span>${room.spectators?.length ?? room.spectator_count ?? 0} 人</span></div><p>${esc((room.spectators || []).map(viewer=>viewer.name).join('、') || '暂无观众')}</p></div><div class="room-exit-actions">${member?`<button data-room-leave ${busy?'disabled':''}>${room.my_role==='spectator'?'退出观战席':'离开房间'}</button>`:'<button data-nav="rooms">返回大厅</button>'}${host && !playing && room.status!=='closed'?`<button class="danger" data-room-close ${busy?'disabled':''}>关闭房间</button>`:''}</div></aside></div></section>`;
}
