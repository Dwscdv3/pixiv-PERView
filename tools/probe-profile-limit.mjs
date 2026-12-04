/**
 * 临时探针：测 /ajax/user/{uid}/profile/{illusts|novels} 的 ids[] 一次最多认多少个。
 *
 * 用法：node tools/probe-profile-limit.mjs [artistId] [--kind=illust|novel] [--sizes=48,49,50]
 *
 * 只读、不写库。pacer 关掉（免得随机休息半小时），限速仍按 config.intervalMs 走。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withDefaults } from '../src/config.mjs';
import { RateLimiter } from '../src/http.mjs';
import { PixivClient } from '../src/pixiv.mjs';
import { normalizeCookieText } from '../src/accounts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const config = withDefaults(raw);

let cookie = config.cookie;
if (!cookie && config.cookieFile) {
  try {
    cookie = normalizeCookieText(fs.readFileSync(path.join(root, config.cookieFile), 'utf8'));
  } catch {
    /* 下面统一报错 */
  }
}
if (!cookie) {
  console.error('没有可用 cookie');
  process.exit(1);
}

const argv = process.argv.slice(2);
const artist = argv.find((a) => !a.startsWith('--')) || '20037523';
const kindArg = argv.find((a) => a.startsWith('--kind='))?.split('=')[1] || 'illust';
const sizesArg = argv.find((a) => a.startsWith('--sizes='))?.split('=')[1];
const sizes = sizesArg
  ? sizesArg.split(',').map((n) => Number(n.trim())).filter((n) => n > 0)
  : [48, 49, 50, 56, 64, 72, 80, 96, 100, 120];

// pacer 传 null：这一轮只是几个探测请求，不需要长休息；限速仍是 intervalMs
const limiter = new RateLimiter(config.intervalMs ?? 2000, 250, null, 0);
const client = new PixivClient({
  cookie,
  proxy: config.proxy,
  limiter,
  userId: config.userId,
  verbose: true,
});

const all = await client.fetchUserWorkIds(artist);
console.log(`${artist} 名下：illust ${all.illust.length} / manga ${all.manga.length} / novel ${all.novel.length}`);
console.log(`限速 ${config.intervalMs}ms，pacer 关闭；本轮 ${sizes.length} 个请求\n`);

const pool = kindArg === 'novel' ? all.novel : kindArg === 'manga' ? all.manga : all.illust;
const max = Math.max(...sizes, 48);
if (pool.length < max) {
  console.log(`（该类型只有 ${pool.length} 个作品，实际按 ${pool.length} 个测）`);
}

console.log('请求数 → 返回数  状态');
for (const n of sizes) {
  const slice = pool.slice(0, Math.min(n, pool.length));
  const t0 = Date.now();
  let count = null;
  let note = '';
  try {
    const details = await client.fetchUserWorkDetails(artist, kindArg === 'novel' ? 'novel' : 'illust', slice);
    count = details.length;
    if (count < slice.length) note = `少 ${slice.length - count} 条`;
  } catch (err) {
    note = `ERR ${err.status ?? ''} ${err.message}`;
  }
  console.log(`${String(slice.length).padStart(4)} → ${String(count ?? '-').padStart(4)}    ${note}  (${Date.now() - t0}ms)`);
}
