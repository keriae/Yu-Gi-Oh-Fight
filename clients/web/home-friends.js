/** A compact social chapter in the homepage handbook; the app owns all actions. */
import {icon as sharedIcon} from './ui-icons.js';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const count = value => Math.max(0, Math.floor(Number(value) || 0));
const friendName = person => person.display_name || person.username || '决斗者';
const glyph = (content, className = '') => `<svg class="home-friends-glyph ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${content}</svg>`;
const plus = () => glyph('<path d="M12 5v14M5 12h14"/>');
const envelope = () => glyph('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>');
const medal = icon => `<span class="home-friends-emblem" aria-hidden="true"><span class="home-friends-emblem-orbit"></span>${icon('friends')}<i></i></span>`;

/** Public names and previews are escaped; only a host-supplied portrait renderer
 * may insert trusted asset markup. The snapshot never supplies an image URL. */
export function renderHomeFriends(snapshot, {esc = escapeHTML, icon = sharedIcon, renderAvatar} = {}) {
  const ready = !!snapshot && Array.isArray(snapshot.items);
  const items = ready ? snapshot.items.filter(person => person?.id).slice() : [];
  items.sort((a, b) => Number(!!b.online) - Number(!!a.online) ||
    count(b.unread_count) - count(a.unread_count) ||
    count(b.last_message?.id) - count(a.last_message?.id) ||
    friendName(a).localeCompare(friendName(b), 'zh-CN'));
  const online = items.filter(person => person.online).length;
  const incoming = ready && Array.isArray(snapshot.requests?.incoming) ? snapshot.requests.incoming.length : 0;
  const portrait = person => {
    const supplied = renderAvatar?.(person);
    return supplied || `<span class="home-friend-monogram">${esc(Array.from(friendName(person))[0] || '?')}</span>`;
  };
  const row = person => {
    const unread = count(person.unread_count), displayName = friendName(person);
    const preview = person.last_message?.text || (person.online ? '在线，随时聊聊卡组' : '离线时也可以留言');
    return `<li><button type="button" class="home-friend-row ${person.online ? 'is-online' : 'is-offline'}" data-home-friend="${esc(person.id)}" aria-label="与${esc(displayName)}聊天，${person.online ? '在线' : '离线'}${unread ? `，${unread}条未读消息` : ''}"><span class="home-friend-portrait" aria-hidden="true">${portrait(person)}<i class="home-friend-online-dot"></i></span><span class="home-friend-copy"><span class="home-friend-name-line"><strong>${esc(displayName)}</strong><small>${person.online ? '在线' : '离线'}</small></span><span class="home-friend-preview">${esc(preview)}</span></span>${unread ? `<span class="home-friend-unread" aria-label="${unread}条未读消息">${unread > 99 ? '99+' : unread}</span>` : `<span class="home-friend-open" aria-hidden="true">${icon('arrow')}</span>`}</button></li>`;
  };
  const content = !ready
    ? '<div class="home-friends-loading" role="status"><span class="home-friends-loading-mark" aria-hidden="true">◇</span><span>正在读取好友…</span></div>'
    : items.length
      ? `<ul class="home-friends-list" aria-label="好友列表">${items.map(row).join('')}</ul>`
      : `<div class="home-friends-empty">${medal(icon)}<div><p>${incoming ? '有新的好友在等你' : '结识旅途中的伙伴'}</p><span>${incoming ? `收到 ${incoming} 条好友申请，开启新的对话。` : '添加一位决斗者，聊聊卡组与下一场决斗。'}</span></div></div>`;
  const footerTab = ready && !items.length ? (incoming ? 'requests' : 'add') : 'friends';
  const footerLabel = ready && !items.length ? (incoming ? '查看好友申请' : '添加好友') : '查看全部好友';
  return `<section class="home-friends ${!ready ? 'is-loading' : !items.length ? 'is-empty' : ''}" data-home-friends aria-labelledby="home-friends-title"><header class="home-friends-heading"><h2 id="home-friends-title"><span class="home-friends-title-mark" aria-hidden="true">◇</span>好友</h2><span class="home-friends-online-count">${ready ? `<i aria-hidden="true"></i>${online} 在线` : '同步中'}</span><div class="home-friends-tools"><button type="button" class="home-friends-tool" data-home-friends-tab="requests" aria-label="好友申请${incoming ? `，${incoming}条待处理` : ''}" title="好友申请">${envelope()}${incoming ? `<span class="home-friends-request-count">${incoming > 9 ? '9+' : incoming}</span>` : ''}</button><button type="button" class="home-friends-tool home-friends-add" data-home-friends-tab="add" aria-label="添加好友" title="添加好友">${plus()}</button></div></header><div class="home-friends-reader">${content}</div><button type="button" class="home-friends-all ${footerTab === 'add' ? 'is-inviting' : ''}" data-home-friends-tab="${footerTab}"><span>${footerLabel}</span>${icon('arrow')}</button></section>`;
}
