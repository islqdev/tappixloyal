import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function checkTelegram({ token, chatId, mode = '--check', fetcher = fetch }) {
  if (!['--check', '--discover-chat', '--send-test'].includes(mode)) throw new Error('Unknown mode. Use --check, --discover-chat or --send-test.');
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('Invalid operations bot token file.');
  if (mode !== '--discover-chat' && (!/^-?[1-9]\d*$/.test(chatId ?? '') || !Number.isSafeInteger(Number(chatId)))) {
    throw new Error('A numeric recipient chat ID is required.');
  }
  async function call(method, body = {}) {
    try {
      const response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error('HTTP error');
      const result = await response.json();
      if (!result.ok) throw new Error('Provider error');
      return result.result;
    } catch {
      // Fetch exceptions and Telegram descriptions can contain the credential URL.
      throw new Error(`Telegram ${method} failed. Check the operations bot, recipient and connectivity.`);
    }
  }
  await call('getMe');
  if (mode === '--discover-chat') {
    const webhook = await call('getWebhookInfo');
    if (webhook.url) throw new Error('This bot already has a webhook. Use a separate new operations bot.');
    const updates = await call('getUpdates', { timeout: 0, limit: 100 });
    const chatIds = [...new Set(updates.map(update => update.message?.chat?.id)
      .filter(id => Number.isSafeInteger(id)).map(String))];
    return { status: 'discovered', chatIds, sent: false };
  }
  await call('getChat', { chat_id: chatId });
  if (mode === '--send-test') {
    await call('sendMessage', { chat_id: chatId, allow_paid_broadcast: false,
      text: 'Tappix | TEST\nOperations notification delivery test. This is not a server incident.' });
  }
  return { status: mode === '--send-test' ? 'test-sent' : 'checked', sent: mode === '--send-test' };
}

function secret(path) {
  const info = statSync(path);
  if (!info.isFile() || info.size > 4096 || (info.mode & 0o007)) {
    throw new Error('Secret file must be small and not world-readable. Use mode 0600 locally or 0640 with the deployment group.');
  }
  return readFileSync(path, 'utf8').trim();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../secrets');
    const mode = process.argv[2] ?? '--check';
    const token = secret(resolve(root, 'alert_telegram_token'));
    const chatId = mode === '--discover-chat' ? undefined : secret(resolve(root, 'alert_telegram_chat_id'));
    console.log(JSON.stringify(await checkTelegram({ token, chatId, mode }), null, 2));
  } catch (error) {
    console.error(error.code ? 'Operations secret file is missing or unreadable; see docs/runbooks/tappix-alerts.md.' : error.message);
    process.exitCode = 1;
  }
}
