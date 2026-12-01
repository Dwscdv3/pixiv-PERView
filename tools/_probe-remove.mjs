import { readFile } from 'node:fs/promises';
import { PixivClient } from '../src/pixiv.mjs';
import { RateLimiter } from '../src/http.mjs';

const root = new URL('../', import.meta.url);
const cfg = JSON.parse(await readFile(new URL('config.json', root), 'utf8'));
const doc = JSON.parse(await readFile(new URL('.secrets/accounts.json', root), 'utf8'));
const current = doc.accounts.find((x) => x.uid === doc.current) ?? doc.accounts[0];
const client = new PixivClient({
  cookie: current.cookie,
  proxy: cfg.proxy,
  limiter: new RateLimiter(Number(cfg.intervalMs) || 2000, 250),
  userId: current.uid,
});

const pid = process.argv[2];
const page = await client.html(`/bookmark_add.php?type=illust&illust_id=${pid}`);
console.log('status', page.status, '长度', String(page.body ?? '').length);
const html = String(page.body ?? '');

const i = html.indexOf('remove-bookmark-form');
console.log('--- remove form 原文 ---');
console.log(html.slice(Math.max(0, i - 200), i + 900).replace(/\s+/g, ' '));
