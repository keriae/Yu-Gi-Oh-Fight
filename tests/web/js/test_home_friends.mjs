/** The homepage chapter displays only server friends and delegates navigation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {renderHomeFriends} from '../../../clients/web/home-friends.js';

const friend = (id, extra = {}) => ({id, username:id, display_name:id, online:false, unread_count:0, ...extra});
const snapshot = (items = [], incoming = []) => ({items, requests:{incoming, outgoing:[]}});
const rows = html => [...html.matchAll(/data-home-friend="([^"]+)"/g)].map(match => match[1]);

test('the homepage chapter has meaningful loading and empty states without fabricated friends', () => {
  const loading = renderHomeFriends(null);
  assert.match(loading, /data-home-friends /);
  assert.match(loading, /正在读取好友/);
  assert.match(loading, /role="status"/);
  assert.deepEqual(rows(loading), []);
  const empty = renderHomeFriends(snapshot());
  assert.match(empty, /结识旅途中的伙伴/);
  assert.match(empty, /home-friends-emblem/);
  assert.match(empty, /0 在线/);
  assert.match(empty, /data-home-friends-tab="add"><span>添加好友/);
  assert.deepEqual(rows(empty), []);
});

test('online friends lead the chapter, with unread and latest-message priority within each state', () => {
  const html = renderHomeFriends(snapshot([
    friend('offline-unread', {unread_count:50}),
    friend('online-old', {online:true, last_message:{id:1,text:'旧的消息'}}),
    friend('online-unread', {online:true, unread_count:2}),
    friend('online-new', {online:true, last_message:{id:3,text:'新的消息'}}),
    friend('offline', {last_message:{id:10,text:'离线留言'}}),
  ]));
  assert.deepEqual(rows(html), ['online-unread','online-new','online-old','offline-unread','offline']);
  assert.match(html, /3 在线/);
  assert.match(html, /2条未读消息/);
  assert.match(html, /离线/);
  assert.match(html, /data-home-friends-tab="friends"><span>查看全部好友/);
  assert.match(html, /新的消息/);
});

test('public names, message text and row identity are escaped without using arbitrary avatar URLs', () => {
  const html = renderHomeFriends(snapshot([friend('B" onclick="evil()', {
    username:'<script>evil()</script>', display_name:'<img src=x onerror=evil()>',
    avatar:'https://untrusted.invalid/private-avatar.png', online:true, unread_count:100,
    last_message:{id:1,text:'<script>message()</script>\n"friend"'},
  })]));
  assert.doesNotMatch(html, /<script>|<img src=x|https:\/\/untrusted/);
  assert.doesNotMatch(html, /data-home-friend="B" onclick=/);
  assert.match(html, /&lt;img src=x onerror=evil\(\)&gt;/);
  assert.match(html, /&lt;script&gt;message\(\)&lt;\/script&gt;/);
  assert.match(html, /99\+/);
  assert.match(html, /aria-label="100条未读消息"/);
});

test('a portrait renderer receives only the real public friend and can supply trusted local asset markup', () => {
  const person = friend('B', {avatar:'face-001'}), seen = [];
  const html = renderHomeFriends(snapshot([person]), {renderAvatar: value => {
    seen.push(value);
    return '<img src="/assets/face-001.png" alt="">';
  }});
  assert.deepEqual(seen, [person]);
  assert.match(html, /home-friend-portrait[^>]*><img src="\/assets\/face-001.png"/);
  assert.doesNotMatch(html, /home-friend-monogram/);
});

test('an incoming request offers the next useful action while header actions remain independently accessible', () => {
  const html = renderHomeFriends(snapshot([], [{id:'request-1',user:friend('new-friend')}]));
  assert.match(html, /有新的好友在等你/);
  assert.match(html, /收到 1 条好友申请/);
  assert.match(html, /data-home-friends-tab="requests" aria-label="好友申请，1条待处理"/);
  assert.match(html, /data-home-friends-tab="requests"><span>查看好友申请/);
  assert.match(html, /data-home-friends-tab="add" aria-label="添加好友"/);
  assert.deepEqual(rows(html), []);
});
