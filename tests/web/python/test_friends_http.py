"""Friend requests, private messaging and presence through isolated real HTTP."""
import hashlib
import json
import unittest
from urllib.parse import urlencode

from services.game.application import Application
from .helpers import Client, FakeCatalog, FakeEngine
from . import test_server as servers


class FriendsHttpTests(unittest.TestCase):
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register

    def setUp(self):
        servers.ServerTests.setUp(self)
        # Social features are available even when no native duel core is loaded.
        self.app.engine = None
        self.c = Client(self.base)
        self.user_c = self.register(self.c, 'charlie')

    def snapshot(self, client):
        status, data, _ = client.request('/api/friends')
        self.assertEqual(status, 200, data)
        return data

    def request_friend(self, client=None, username='bob'):
        status, data, _ = (client or self.a).request('/api/friends/requests', 'POST', {'username': username})
        self.assertEqual(status, 200, data)
        return data['requests']['outgoing'][0]

    def respond(self, client, request_id, action='accept'):
        return client.request('/api/friends/requests/' + request_id + '/' + action, 'POST', {})

    def become_friends(self):
        invitation = self.request_friend()
        status, data, _ = self.respond(self.b, invitation['id'])
        self.assertEqual(status, 200, data)
        self.assertEqual(data['items'][0]['id'], self.user_a['id'])
        return invitation

    def conversation(self, peer=None):
        return '/api/friends/' + (peer or self.user_b['id'])

    def send(self, text='你好', client_id='message-1', client=None, peer=None):
        status, data, _ = (client or self.a).request(self.conversation(peer) + '/messages', 'POST',
                                                   {'text': text, 'client_id': client_id})
        self.assertEqual(status, 200, data)
        return data['message']

    def test_anonymous_and_other_accounts_cannot_access_friend_data(self):
        anonymous = Client(self.base)
        self.assertEqual(anonymous.request('/api/friends')[0], 401)
        self.assertEqual(anonymous.request('/api/friends/search?username=alice')[0], 401)
        self.assertEqual(anonymous.request('/api/friends/requests', 'POST', {'username': 'alice'})[0], 401)
        anonymous_session = anonymous.request('/api/session')[1]
        self.assertEqual(anonymous_session['friends'], {'items': [], 'requests': {'incoming': [], 'outgoing': []}})
        invitation = self.request_friend()
        for client in (self.a, self.c):
            self.assertEqual(self.respond(client, invitation['id'])[0], 404)
            self.assertEqual(self.respond(client, invitation['id'], 'reject')[0], 404)
        self.assertEqual(self.c.request('/api/friends/requests/' + invitation['id'], 'DELETE', {})[0], 404)
        self.assertEqual(self.snapshot(self.c)['requests'], {'incoming': [], 'outgoing': []})
        self.assertEqual(len(self.snapshot(self.b)['requests']['incoming']), 1)
        self.assertEqual(self.a.request(self.conversation() + '/messages')[0], 404)
        self.assertEqual(self.a.request(self.conversation() + '/messages', 'POST',
                         {'text': '尚未接受', 'client_id': 'pending'})[0], 404)

    def test_exact_username_search_uses_unique_identity_and_exposes_only_public_fields(self):
        for client in (self.a, self.b):
            self.assertEqual(client.request('/api/preferences', 'PUT', {'display_name': '同名决斗者'})[0], 200)
        status, result, _ = self.a.request('/api/friends/search?username=BoB')
        self.assertEqual(status, 200, result)
        self.assertEqual(result['user']['id'], self.user_b['id'])
        self.assertEqual(result['user']['username'], 'bob')
        self.assertEqual(result['user']['display_name'], '同名决斗者')
        self.assertEqual(result['user']['relationship'], 'none')
        self.assertTrue(result['user']['online'])
        for key in ('password_hash', 'salt', 'token_hash', 'stats', 'bio'):
            self.assertNotIn(key, result['user'])
        query = urlencode({'username': '同名决斗者'})
        self.assertIsNone(self.a.request('/api/friends/search?' + query)[1]['user'])
        self.assertEqual(self.a.request('/api/friends/search?username=alice')[1]['user']['relationship'], 'self')
        invitation = self.request_friend(username='BoB')
        search_a = self.a.request('/api/friends/search?username=bob')[1]['user']
        search_b = self.b.request('/api/friends/search?username=alice')[1]['user']
        self.assertEqual((search_a['relationship'], search_b['relationship']), ('outgoing', 'incoming'))
        self.assertEqual(search_a['request_id'], invitation['id'])

    def test_request_accept_reject_cancel_and_bilateral_remove(self):
        self.assertEqual(self.a.request('/api/friends/requests', 'POST', {'username': 'alice'})[0], 409)
        self.assertEqual(self.a.request('/api/friends/requests', 'POST', {'username': 'unknown'})[0], 404)
        invitation = self.request_friend()
        repeated = self.request_friend()
        self.assertEqual(repeated['id'], invitation['id'])
        self.assertEqual(len(self.snapshot(self.a)['requests']['outgoing']), 1)
        self.assertEqual(self.b.request('/api/friends/requests', 'POST', {'username': 'alice'})[0], 409)
        self.assertEqual(self.respond(self.b, invitation['id'], 'reject')[0], 200)
        self.assertEqual(self.snapshot(self.a)['requests']['outgoing'], [])
        invitation = self.request_friend()
        self.assertEqual(self.b.request('/api/friends/requests/' + invitation['id'], 'DELETE', {})[0], 404)
        self.assertEqual(self.a.request('/api/friends/requests/' + invitation['id'], 'DELETE', {})[0], 200)
        self.assertEqual(self.snapshot(self.b)['requests']['incoming'], [])
        self.become_friends()
        self.assertEqual(self.snapshot(self.a)['items'][0]['id'], self.user_b['id'])
        self.assertEqual(self.snapshot(self.a)['requests'], {'incoming': [], 'outgoing': []})
        self.assertEqual(self.a.request('/api/friends/requests', 'POST', {'username': 'bob'})[0], 409)
        self.assertEqual(self.a.request('/api/friends/search?username=bob')[1]['user']['relationship'], 'friend')
        self.assertEqual(self.c.request(self.conversation(), 'DELETE', {})[0], 404)
        self.assertEqual(self.a.request(self.conversation(), 'DELETE', {})[0], 200)
        self.assertEqual(self.snapshot(self.a)['items'], [])
        self.assertEqual(self.snapshot(self.b)['items'], [])

    def test_messages_are_private_idempotent_paginated_and_read_explicitly(self):
        self.become_friends()
        messages = [self.send(f'第 {index} 条 <script>消息</script>', f'message-{index}') for index in range(5)]
        self.assertEqual(self.send(messages[0]['text'], 'message-0'), messages[0])
        self.assertEqual(self.a.request(self.conversation() + '/messages', 'POST',
                         {'text': '不同内容', 'client_id': 'message-0'})[0], 409)
        path = self.conversation(self.user_a['id']) + '/messages'
        status, page, _ = self.b.request(path + '?limit=2')
        self.assertEqual(status, 200, page)
        self.assertEqual([m['id'] for m in page['items']], [m['id'] for m in messages[-2:]])
        self.assertTrue(page['has_more'])
        previous = self.b.request(path + '?limit=2&before=' + str(page['items'][0]['id']))[1]
        self.assertEqual([m['id'] for m in previous['items']], [m['id'] for m in messages[1:3]])
        oldest = self.b.request(path + '?limit=2&before=' + str(previous['items'][0]['id']))[1]
        self.assertEqual(oldest['items'], [messages[0]])
        self.assertFalse(oldest['has_more'])
        self.assertEqual(self.snapshot(self.b)['items'][0]['unread_count'], 5, 'GET history is not a read receipt')
        self.assertEqual(self.snapshot(self.a)['items'][0]['unread_count'], 0)
        status, read, _ = self.b.request(self.conversation(self.user_a['id']) + '/read', 'POST',
                                       {'through_id': messages[2]['id']})
        self.assertEqual(status, 200, read)
        self.assertEqual(read['items'][0]['unread_count'], 2)
        self.b.request(self.conversation(self.user_a['id']) + '/read', 'POST', {'through_id': messages[0]['id']})
        self.assertEqual(self.snapshot(self.b)['items'][0]['unread_count'], 2)
        self.assertEqual(self.c.request(path)[0], 404)
        self.assertEqual(self.c.request(path, 'POST', {'text': '窃听', 'client_id': 'spy'})[0], 404)
        self.assertNotIn(messages[0]['text'], json.dumps(self.snapshot(self.c)))
        self.assertEqual(self.b.request(self.conversation(self.user_a['id']) + '/read', 'POST',
                         {'through_id': (1 << 63) - 1})[0], 404)

    def test_offline_delivery_presence_multidevice_and_restart(self):
        self.become_friends()
        device = Client(self.base)
        self.assertEqual(device.request('/api/auth/login', 'POST', {'username': 'bob', 'password': 'password123'})[0], 200)
        self.b.request('/api/auth/logout', 'POST', {})
        self.assertTrue(self.snapshot(self.a)['items'][0]['online'])

        device.request('/api/auth/logout', 'POST', {})
        self.assertFalse(self.snapshot(self.a)['items'][0]['online'])
        message = self.send('离线留言', 'offline-1')
        self.assertEqual(self.a.request('/api/session')[1]['friends']['items'][0]['last_message']['id'], message['id'])
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=FakeEngine())
        self.app.engine = None
        self.assertEqual(self.b.request('/api/auth/login', 'POST', {'username': 'bob', 'password': 'password123'})[0], 200)
        summary = self.b.request('/api/presence', 'POST', {})[1]['friends']['items'][0]
        self.assertEqual(summary['unread_count'], 1)
        self.assertEqual(summary['last_message']['text'], '离线留言')
        token = next(cookie.value for cookie in self.b.cookies if cookie.name == 'ygo_session')
        with self.app.storage.connection() as db:
            db.execute('UPDATE online_sessions SET expires_at=0 WHERE token_hash=?',
                       (hashlib.sha256(token.encode()).hexdigest(),))
        self.assertFalse(self.snapshot(self.a)['items'][0]['online'])
        self.assertEqual(self.b.request(self.conversation(self.user_a['id']) + '/messages')[1]['items'], [message])
        self.assertTrue(self.snapshot(self.a)['items'][0]['online'])

    def test_incremental_messages_preserve_every_message_across_more_than_one_page(self):
        self.become_friends()
        original = self.send('已看到的消息', 'initial')
        sent = [self.send(f'新消息 {index}', f'incremental-{index}') for index in range(113)]
        path = self.conversation(self.user_a['id']) + '/messages'
        cursor = original['id']
        received = []
        page_sizes = []
        while True:
            status, page, _ = self.b.request(path + '?after=' + str(cursor) + '&limit=50')
            self.assertEqual(status, 200, page)
            received.extend(page['items'])
            page_sizes.append(len(page['items']))
            self.assertTrue(all(item['id'] > cursor for item in page['items']))
            if not page['has_more']:
                break
            cursor = page['items'][-1]['id']
        self.assertEqual(page_sizes, [50, 50, 13])
        self.assertEqual(received, sent)
        self.assertEqual(self.b.request(path + '?after=0&limit=1')[1], {'items': [original], 'has_more': True})
        self.assertEqual(self.b.request(path + '?after=' + str(sent[-1]['id']))[1], {'items': [], 'has_more': False})
        self.assertEqual(self.b.request(path + '?limit=50')[1]['items'], sent[-50:])
        self.assertEqual(self.snapshot(self.b)['items'][0]['unread_count'], 114)

    def test_removed_friend_cannot_message_and_history_recovers_after_readding(self):
        self.become_friends()
        message = self.send('保存的聊天', 'history-1')
        self.a.request(self.conversation(), 'DELETE', {})
        for suffix, method, body in (('/messages', 'GET', None),
                                     ('/messages', 'POST', {'text': '已删除', 'client_id': 'deleted'}),
                                     ('/read', 'POST', {'through_id': message['id']})):
            self.assertEqual(self.b.request(self.conversation(self.user_a['id']) + suffix, method, body)[0], 404)
        self.become_friends()
        self.assertEqual(self.b.request(self.conversation(self.user_a['id']) + '/messages')[1]['items'], [message])

    def test_validation_and_cross_site_mutations_leave_no_partial_changes(self):
        for query in ('', '?username=a', '?username=bob&username=alice', '?username=bob&unexpected=1'):
            self.assertEqual(self.a.request('/api/friends/search' + query)[0], 400)
        self.assertEqual(self.a.request('/api/friends/requests', 'POST', {'username': 'bob', 'user_id': self.user_c['id']})[0], 400)
        status, _, _ = self.a.request('/api/friends/requests', 'POST', {'username': 'bob'}, {'Origin': 'https://outside.invalid'})
        self.assertEqual(status, 403)
        self.assertEqual(self.snapshot(self.b)['requests']['incoming'], [])
        self.become_friends()
        path = self.conversation() + '/messages'
        for body in ({'text': '', 'client_id': 'empty'}, {'text': ' ' * 4, 'client_id': 'space'},
                     {'text': 'x' * 2001, 'client_id': 'long'}, {'text': '\x00', 'client_id': 'nul'},
                     {'text': 'missing id'}, {'text': 'hello', 'client_id': 'bad/id'},
                     {'text': 'hello', 'client_id': 'valid', 'sender_id': self.user_c['id']}):
            self.assertEqual(self.a.request(path, 'POST', body)[0], 400, body)
        for query in ('?limit=0', '?limit=101', '?limit=1.5', '?before=-1', '?before=0',
                      '?before=9223372036854775808', '?limit=2&limit=3', '?unknown=1',
                      '?before=1&after=0', '?after=-1', '?after=1.5', '?after=hello',
                      '?after=9223372036854775808', '?after=1&after=2'):
            self.assertEqual(self.a.request(path + query)[0], 400, query)
        for through_id in (-1, True, '1', 1.5, 1 << 63):
            self.assertEqual(self.a.request(self.conversation() + '/read', 'POST', {'through_id': through_id})[0], 400)
        self.assertEqual(self.a.request(path)[1]['items'], [])


if __name__ == '__main__':
    unittest.main()
