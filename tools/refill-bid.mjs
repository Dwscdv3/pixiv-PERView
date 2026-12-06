/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * 一次性回填 bid —— 只补收藏记录 id，别的什么都不碰。
 *
 * 为什么单独写脚本、而不是「跑一次跳过标签的全量同步」：
 *   全量同步会重写每一行元数据，末尾还会逐标签反推收藏标签（几百个标签、几百次请求）。
 *   但这次要的只是 bid —— 元数据和标签库里都已经有了，再跑一遍纯属浪费，还多一份改错的机会。
 *   这个脚本只翻收藏列表、只读两样东西（作品号、bookmarkData.id），然后
 *   `UPDATE bookmarks SET bid = ?`，一列一改，别的一个字段都不动。
 *
 * 三条硬规矩：
 *   1. **只更新已存在的行**：列表里多出来的作品（还没入过库的新收藏）只统计、不插入 ——
 *      插入是同步的活，那样才能把元数据一起带进来。
 *   2. **不删任何行**：取消收藏的标记、removed 状态原样留着。
 *   3. **走同一套限速**：2 秒 + 抖动 + pacer 的长休息，全程串行，不并发。
 *
 * 用法（**先关掉程序**；脚本会自己抢单实例锁，抢不到就直接退出）：
 *
 *   node tools/refill-bid.mjs              回填所有账号
 *   node tools/refill-bid.mjs --dry-run    只统计要改多少行，不写库
 *   node tools/refill-bid.mjs --uid 12345   只处理一个账号
 *   node tools/refill-bid.mjs --max-pages 2 每条通道只翻前 2 页（先小范围试手感）
 *
 * 可重复执行：已经是真实 bid 的行会被跳过，只统计「未变」。
 */

import fs from 'node:fs';
import path from 'node:path';

import { readAccounts } from '../src/accounts.mjs';
import { dbPath, openDb, inTransaction } from '../src/db.mjs';
import { RateLimiter } from '../src/http.mjs';
import { RequestPacer, DEFAULT_PACER } from '../src/pacer.mjs';
import { PixivClient } from '../src/pixiv.mjs';
import { acquireInstanceLock, formatBusyMessage } from '../server/instance-lock.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * 统计「还没换成真实 bid」的行。
 *
 * 结构升到 v7 之后 `seq` 列已经删掉，没法再用「bid = seq」找迁移期抄进去的伪值，
 * 所以这里只看空值 —— 有没有漏填，靠下面「账本水位 vs 库内最大 bid」的对比来发现。
 *
 * 也**不能用数值阈值判**（比如「小于 1e9 算伪值」）：实测插画的收藏 id 在 2.5e9–4.0e10，
 * 小说的却是 6.8e8–3.7e9，两套空间量级不同还互相交叠，任何阈值都会把一侧判错。
 */
const COUNT_EMPTY = 'SELECT COUNT(*) AS c FROM bookmarks WHERE bid IS NULL';

/** 四条通道，和同步那边一一对应。 */
const CHANNELS = [
  { kind: 'illust', visibility: 'public', source: 'illustPublic', label: '插画 · 公开' },
  { kind: 'illust', visibility: 'private', source: 'illustPrivate', label: '插画 · 私密' },
  { kind: 'novel', visibility: 'public', source: 'novelPublic', label: '小说 · 公开' },
  { kind: 'novel', visibility: 'private', source: 'novelPrivate', label: '小说 · 私密' },
];

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const uidFilter = (() => {
  const at = argv.indexOf('--uid');
  return at >= 0 ? String(argv[at + 1] ?? '') : '';
})();
/** 每条通道最多翻几页；0 = 不限。只用于小范围试跑，正常回填不要带它。 */
const maxPages = (() => {
  const at = argv.indexOf('--max-pages');
  return at >= 0 ? Math.max(0, Number(argv[at + 1]) || 0) : 0;
})();

function loadConfig() {
  const file = path.join(ROOT, 'config.json');
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`config.json 读不出来：${err.message}`);
  }
}

const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

const config = loadConfig();
const pageSize = Number(config.pageSize?.illust ?? 100);

// 抢锁必须在开库之前：openDb 会顺带跑结构迁移，程序开着的时候动库等于两边互相踩。
// 顺序反了的话，一次「试跑」就能把正在运行的实例的库升到新版本。
const lock = await acquireInstanceLock({
  startedAt: new Date().toISOString(),
}).catch((err) => {
  console.log(`单实例锁拿不到（${err.message}），先确认程序是不是开着。`);
  return null;
});
if (!lock || !lock.ok) {
  if (lock && !lock.ok) console.log(formatBusyMessage(lock.info));
  process.exit(1);
}

const db = openDb(dbPath(ROOT));
const { accounts } = await readAccounts(ROOT);
const targets = uidFilter ? accounts.filter((a) => String(a.uid) === uidFilter) : accounts;

if (targets.length === 0) {
  console.log(uidFilter ? `没有找到账号 ${uidFilter}` : '账号库里没有可用账号，先登录一次再跑。');
  db.close();
  lock.close();
  process.exit(1);
}

const pacer = new RequestPacer({ ...DEFAULT_PACER, ...(config.pacer ?? {}) }, {
  log: (text) => console.log(`  [节奏] ${text}`),
});
const limiter = new RateLimiter(Number(config.intervalMs ?? 2000), 250, pacer);

const totalRows = db.prepare('SELECT COUNT(*) AS c FROM bookmarks').get().c;
const emptyBefore = db.prepare(COUNT_EMPTY).get().c;
console.log(`[库里] 收藏行 ${totalRows}，其中 bid 还是空的 ${emptyBefore} 条${DRY ? '（演练，不写库）' : ''}`);

const selectKnown = db.prepare('SELECT pid, bid FROM bookmarks WHERE account = ? AND source = ?');
const updateBid = db.prepare('UPDATE bookmarks SET bid = ? WHERE account = ? AND source = ? AND pid = ?');

let changedTotal = 0;
let unchangedTotal = 0;
let missingTotal = 0;
let noBidTotal = 0;
let failedChannels = 0;

for (const account of targets) {
  console.log(`\n=== 账号 ${account.name}（${account.uid}）===`);

  const client = new PixivClient({
    cookie: account.cookie,
    proxy: config.proxy,
    limiter,
    userId: account.uid,
  });

  for (const channel of CHANNELS) {
    const known = new Map(
      selectKnown.all(String(account.uid), channel.source).map((row) => [String(row.pid), row.bid]),
    );

    let offset = 0;
    let page = 0;
    let total = 0;
    let seen = 0;
    let changed = 0;
    let unchanged = 0;
    let missing = 0;
    let noBid = 0;
    const startedAt = Date.now();
    const pending = [];

    try {
      for (;;) {
        if (maxPages > 0 && page >= maxPages) break;

        const result = await client.fetchBookmarkPage(channel.kind, offset, {
          limit: pageSize,
          visibility: channel.visibility,
        });

        if (page === 0) total = result.total;
        page += 1;

        if (result.items.length === 0) break;

        for (const { item, bookmark } of result.items) {
          const pid = String(item?.id ?? '');
          const bid = Number(bookmark?.id);
          if (!pid) continue;
          seen += 1;

          if (!Number.isFinite(bid) || bid <= 0) {
            noBid += 1;
            continue;
          }
          if (!known.has(pid)) {
            // 列表里有、库里没有：新收藏，等下次同步连元数据一起入库，这里不插行
            missing += 1;
            continue;
          }
          if (Number(known.get(pid)) === bid) {
            unchanged += 1;
            continue;
          }
          changed += 1;
          pending.push({ pid, bid });
        }

        offset += result.items.length;
        process.stdout.write(
          `\r  ${channel.label}：第 ${page} 页，${seen}/${total} 条，待改 ${changed}` +
            `（${Math.round((Date.now() - startedAt) / 1000)}s）   `,
        );

        if (offset >= total) break;
      }
      process.stdout.write('\n');
    } catch (err) {
      process.stdout.write('\n');
      console.log(`  ${channel.label}：失败 —— ${err.message}`);
      failedChannels += 1;
      continue;
    }

    if (!DRY && pending.length > 0) {
      inTransaction(db, () => {
        for (const entry of pending) {
          updateBid.run(entry.bid, String(account.uid), channel.source, entry.pid);
        }
      });
    }

    changedTotal += changed;
    unchangedTotal += unchanged;
    missingTotal += missing;
    noBidTotal += noBid;

    const tail = [
      `改 ${changed}`,
      `未变 ${unchanged}`,
      missing ? `库里没有 ${missing}` : '',
      noBid ? `接口没给 id ${noBid}` : '',
    ].filter(Boolean);
    console.log(`  ${channel.label}：抓 ${seen} 条，${tail.join('，')}${DRY ? '（演练）' : ''}`);
  }
}

const totalAfter = db.prepare('SELECT COUNT(*) AS c FROM bookmarks').get().c;
const emptyAfter = db.prepare(COUNT_EMPTY).get().c;

console.log('\n[完成]');
console.log(`  更新 ${changedTotal} 行${DRY ? '（演练，没写库）' : ''}，未变 ${unchangedTotal} 行`);
if (missingTotal) console.log(`  库里没有的 ${missingTotal} 条：都是新收藏，等下次同步入库`);
if (noBidTotal) console.log(`  接口没给 bookmarkData.id 的 ${noBidTotal} 条：跳过，下次再试`);
console.log(`  bid 仍为空：${emptyAfter} / ${totalAfter} 条`);
// 剩下来的只会是「收藏列表里已经不存在」的行（失效作品 / 已取消但没标 removed）：
// 它们本来就拿不到真实 bid，脚本补不了，也不该算失败。
if (emptyAfter > 0) console.log('  这些行不在收藏列表里，拿不到真实 bid，留着不影响排序与判据');

// 账本水位 vs 库内实际最大 bid：两者一致，说明这条通道「列表里有的都已经填过了」
const water = db
  .prepare(
    `SELECT m.source, m.max_bid AS ledger, t.max_bid AS actual
       FROM source_meta m
       LEFT JOIN (SELECT source, MAX(bid) AS max_bid FROM bookmarks GROUP BY source) t
         ON t.source = m.source
      ORDER BY m.source`,
  )
  .all();
const drift = water.filter((row) => Number(row.ledger) !== Number(row.actual));
console.log(`  水位核对：${water.length - drift.length}/${water.length} 条通道与库内最大 bid 一致`);
for (const row of drift) {
  console.log(`    ${row.source}：水位 ${row.ledger ?? '空'}，库内 ${row.actual ?? '空'}`);
}
if (failedChannels) console.log(`  有 ${failedChannels} 条通道没跑完，重跑一次即可（幂等）`);

db.close();
lock.close();
process.exit(failedChannels === 0 ? 0 : 1);
