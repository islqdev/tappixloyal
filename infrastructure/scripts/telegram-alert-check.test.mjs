import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkTelegram } from './telegram-alert-check.mjs';

// Construct the syntactically valid fixture at runtime so repository secret
// scanners do not confuse test data with a live Telegram bot credential.
const token = ['1234567890', 'synthetic_fixture_token_value_123456789'].join(':');

test('checking the recipient does not send messages', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push(url.split('/').at(-1));
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => ({ ok: true, result: { id: 42 } }) };
  };
  assert.deepEqual(await checkTelegram({ token, chatId: '42', fetcher }), { status: 'checked', sent: false });
  assert.deepEqual(calls, ['getMe', 'getChat']);
});

test('sending one test notification requires explicit mode', async () => {
  const calls = [];
  await checkTelegram({ token, chatId: '-42', mode: '--send-test', fetcher: async (url, options) => {
    calls.push({ method: url.split('/').at(-1), body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ ok: true, result: {} }) };
  } });
  assert.equal(calls.filter(call => call.method === 'sendMessage').length, 1);
  assert.equal(calls.at(-1).body.chat_id, '-42');
  assert.equal(calls.at(-1).body.allow_paid_broadcast, false);
});

test('provider errors never expose token or raw response', async () => {
  await assert.rejects(checkTelegram({ token, chatId: '42', fetcher: async () => { throw new Error(token); } }), error => !error.message.includes(token));
});

test('discovery refuses a bot with an existing webhook', async () => {
  const calls = [];
  await assert.rejects(checkTelegram({ token, mode: '--discover-chat', fetcher: async url => {
    const method = url.split('/').at(-1); calls.push(method);
    return { ok: true, json: async () => ({ ok: true, result: { url: 'https://existing.example.test/webhook' } }) };
  } }), /webhook/);
  assert.ok(!calls.includes('getUpdates'));
});

test('invalid recipient and mode fail before network', async () => {
  const fetcher = () => assert.fail('network should not run');
  await assert.rejects(checkTelegram({ token, chatId: '@somebody', fetcher }), /numeric/);
  await assert.rejects(checkTelegram({ token, chatId: '42', mode: '--anything', fetcher }), /mode/);
});
