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
 * 本地数据的 SQLite 存储层（`data/PERView.db`）。
 *
 * 为什么从「一堆 JSON」换成数据库（2026-12-01 决定）：
 *   · 作者索引按人一份文件是 2726 个文件，启动要开 2726 次；
 *   · 每次落盘都要把整份文件重新序列化（作品库单文件 11.6MB），改一行写一份；
 *   · 事务保证「要么全写进去、要么一条都不写」，12-01 那次文件尾巴多出一截
 *     这类事故从结构上就不成立了。
 *
 * 为什么仍然把记录整批读进内存：过滤、筛选、排序全在内存里做，15k 条的量级
 * 下比每次查询都过一遍 SQL 快得多，业务代码（同步 / 标签 / 下载）也不必改成
 * 异步查询。数据库在这里的角色是「可靠的落盘」，不是「查询引擎」。
 *
 * 三层数据的分界（PLAN 第 21 条）：
 *   artworks        作品固有字段 + 译文，跨账号共用。status（是否失效）也在这层，
 *                   因为「这件作品在 pixiv 上还在不在」跟哪个账号看到它无关。
 *   bookmarks       用户自己的东西：收藏序号、私有标签、可见性、首次看到时间。
 *                   按账号 + pid 唯一，一件作品在一个账号里只占一行。
 *   artists         作者索引：名字、抓取游标、下次检查时间；简介与联系方式（full=1 才有）。跨账号共用。
 *   artist_ratings  作者评分。**用户数据**，按账号分开存，绝不能进 artists。
 *
 * 库是 node:sqlite（Node 22+ 自带，不引入依赖）。它在 22.x 还带
 * ExperimentalWarning，升级 Node 大版本时要复核一次 API。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * node:sqlite 是 Node 自带的内置模块，不引入依赖。它 22.5 进来、22.13 才不用加
 * --experimental-sqlite，所以这里的下限是 22.13（engines 里写的是同一个数）。
 *
 * 用 getBuiltinModule 而不是 `import ... from 'node:sqlite'`：静态 import 在
 * 版本不够时只会甩一句 "Cannot find module 'node:sqlite'"，看不出该升到哪一版。
 */
const sqlite = process.getBuiltinModule?.('node:sqlite');
if (!sqlite?.DatabaseSync) {
  throw new Error(
    `当前 Node ${process.versions.node} 没有 node:sqlite，需要 Node 22.13 以上（建议 24 / 26）。`,
  );
}
const { DatabaseSync } = sqlite;

export const DB_FORMAT = 'PERView/db/1';

/**
 * 旧名留下的库签名。读的时候新旧都认，写的时候只写新值 ——
 * 这样 2026-12-02 之前建的库（`dollery/db/1`、`perview/db/1`）不用迁移就能直接开。
 */
const LEGACY_DB_FORMATS = new Set(['dollery/db/1', 'perview/db/1']);

/**
 * 表结构版本。改结构时 +1，升级步骤写进 MIGRATIONS。
 *
 * 版本比代码新（用户装回了旧版）时直接报错，而不是让 `CREATE TABLE IF NOT EXISTS`
 * 悄悄跳过、然后读到一堆缺列的行。
 */
const SCHEMA_VERSION = 12;

/**
 * 结构升级：键是「升到第几版」，按顺序跑。
 *
 * 只做能安全重复执行的改动（先查再改），失败也不至于把库弄坏。
 */
const MIGRATIONS = {
  // 12：新表 share_log（账号 × 作品 → 每次分享的留痕）。表由 SCHEMA 的
  // CREATE TABLE IF NOT EXISTS 建好，老库没有旧数据要搬，空壳占位。
  12() {},
  // 11：小说封面地址。列表接口里小说的 `url` 就是封面图（novel-cover-master），
  // 以前归一化时被覆盖成作品页地址、白白丢掉。存量由「媒体维护 → 补齐封面」现填。
  11(db) {
    const columns = db.prepare('PRAGMA table_info(artworks)').all().map((row) => row.name);
    if (!columns.includes('cover_url')) db.exec('ALTER TABLE artworks ADD COLUMN cover_url TEXT');
  },
  // 10：新表 artwork_views（账号 × 作品 → 最后查看时间）。表由 SCHEMA 的
  // CREATE TABLE IF NOT EXISTS 建好，老库升级时没有要搬的旧数据，空壳占位。
  // 为什么单独一张表、不放进 bookmarks：看过的作品可以从来没收藏过（作者页里
  // 那些未收藏的作品也能点开），写进 bookmarks 等于凭空收藏。
  10() {},
  // 9：作者资料。简介（comment）从关注列表的 userComment 也能补一部分，
  // 网页 / Twitter / Instagram / Pawoo 只在 /ajax/user/{uid}?full=1 里，
  // 所以按作者逐个抓。profile_at 记「整份资料抓过没有」，批量补的时候据此跳过。
  9(db) {
    const columns = db.prepare('PRAGMA table_info(artists)').all().map((row) => row.name);
    for (const name of ['bio', 'webpage', 'twitter', 'instagram', 'pawoo', 'profile_at']) {
      if (!columns.includes(name)) db.exec(`ALTER TABLE artists ADD COLUMN ${name} TEXT`);
    }
  },
  // 8：新表 page_sizes（每页原图的字节数）。表本身由 SCHEMA 的 CREATE TABLE IF NOT EXISTS
  // 建好，这里没有要改的旧数据 —— 存量原图的尺寸由启动时的回填补进去（见 server 的
  // backfillPageOrigSizes）。留这个空壳是为了让版本号一路升上去，别的版本也要有个位置。
  8() {},
  // 7：删掉 bookmarks.seq —— 它是「同步层自己编的收藏顺序号」，bid 接手之后它就成了
  // 一段没人读也没人写的死数据（最后一次整份重写之后全是 NULL）。
  //
  // 必须先删索引 bookmarks_order：SQLite 不允许删掉被索引引用的列。
  // 删列不可逆，所以这一步放在 bid 全量回填、水位也建立起来之后再做。
  7(db) {
    const columns = db.prepare('PRAGMA table_info(bookmarks)').all().map((row) => row.name);
    if (!columns.includes('seq')) return;
    db.exec('DROP INDEX IF EXISTS bookmarks_order');
    try {
      db.exec('ALTER TABLE bookmarks DROP COLUMN seq');
    } catch (err) {
      // SQLite < 3.35 不支持 DROP COLUMN。留着这一列没有害处 —— 代码早就不读写它，
      // 只是表上多一个全 NULL 的字段，排序和判据都不受影响。
      console.warn(`[数据库] 删不掉 bookmarks.seq（${err.message}），留着不影响使用`);
      db.exec('CREATE INDEX IF NOT EXISTS bookmarks_order ON bookmarks(account, source, seq)');
    }
  },
  // 6：来源账本记住 max_bid —— 「本地已经确认覆盖到哪一条」。
  //
  // 只在本次同步真的追平（翻到末尾 / bid 回落 / 连续两页已知）时才更新它。
  // 被 --max-pages 截断、中途停止、出错退出都不更新，于是下一轮仍从旧的位置继续往深翻，
  // 不会因为「本地最大 bid 被自己抬高」而提前判追平（那会让落后的一大截永远补不上）。
  6(db) {
    const columns = db.prepare('PRAGMA table_info(source_meta)').all().map((row) => row.name);
    if (columns.includes('max_bid')) return;
    try {
      db.exec('ALTER TABLE source_meta ADD COLUMN max_bid INTEGER');
    } catch {
      // 加不上就当没有这一列：读取时一律当 0 处理，退回「连续两页全已知」的旧判据
    }
  },
  // 5：收藏层加 bid —— pixiv 的收藏记录 id。它随收藏时间严格单调，而且改可见性
  // （公开↔私密）也不会变，所以既是稳定的排序键，也是「这条记录是不是新建的」判据。
  //
  // 老数据没有真实值，先用 seq 顶上：两者都是「越大越新」的单调序，迁移后排序结果与
  // 迁移前完全一致；下一次全量同步会用真实 bid 覆盖。**过渡期的 bid 是伪值**，
  // 增量判据里那条「本页最小 bid ≤ 本地最大 bid」会一直不成立，所以迁移后要跑一次全量。
  5(db) {
    const columns = db.prepare('PRAGMA table_info(bookmarks)').all().map((row) => row.name);
    if (!columns.includes('bid')) {
      db.exec('ALTER TABLE bookmarks ADD COLUMN bid INTEGER');
      db.exec('UPDATE bookmarks SET bid = seq');
    }
  },
  // 3：关注分公开/私密两个列表，要记住哪一条是私密的（只有抓的时候知道）。
  3(db) {
    const columns = db.prepare('PRAGMA table_info(follows)').all().map((row) => row.name);
    if (columns.includes('restricted')) return;
    try {
      db.exec('ALTER TABLE follows ADD COLUMN restricted INTEGER');
    } catch {
      /* 老 SQLite 不支持，列缺失时按「全是公开关注」处理，不影响主流程 */
    }
  },
  // 2：artists.complete 合并进 last_sync。last_sync 为空 = 从未完整抓过。
  2(db) {
    const columns = db.prepare('PRAGMA table_info(artists)').all().map((row) => row.name);
    if (!columns.includes('complete')) return;
    try {
      db.exec('ALTER TABLE artists DROP COLUMN complete');
    } catch {
      // SQLite < 3.35 不支持 DROP COLUMN。留着这一列没有害处 —— 代码已经不再读写它，
      // 只是表上多一个全 NULL 的字段。
    }
  },
};

/**
 * 作品层字段。顺序只影响这里的可读性，不影响数据库（列序在建表时就定了）。
 *
 * 与 src/store.mjs 的 FIELD_ORDER 对照：那边是「一条收藏记录」的完整形状，
 * 这边被拆成作品层 + 用户层两张表，拆分的边界见文件头。
 */
export const ARTWORK_FIELDS = [
  'pid',
  'type',
  'title',
  'description',
  // 译文跟着作品走。trans_hash 是翻译时原文的指纹，原文改过就能靠它提示「译文可能过期」。
  'title_trans',
  'desc_trans',
  'trans_hash',
  'trans_at',
  'trans_model',
  'author',
  'author_id',
  'published',
  'pages',
  'width',
  'height',
  'text_length',
  'language',
  'tags',
  'x_restrict',
  'ai_type',
  'status',
  'url',
  // 小说的封面图（master 档）。插画 / 漫画 / 动图为空；只在下载和补封面时用。
  'cover_url',
];

/**
 * 用户层字段。
 *
 * `bid` 是 pixiv 的收藏记录 id：随收藏时间单调递增、改可见性不变，所以它同时充当
 * 「收藏顺序键」和「这条记录是不是新建的」判据。同步层自己编号的 `seq` 已经退休
 * （7 号迁移删掉了那一列）。
 */
export const BOOKMARK_FIELDS = ['bid', 'bookmark_tags', 'private_bookmark', 'first_seen', 'removed'];

/** 数组字段：进库时序列化成 JSON 文本，出库时解析回来。 */
const ARRAY_FIELDS = new Set(['tags', 'bookmark_tags']);

/**
 * pixiv 在作品失效后会把作者 id 抹成 `'0'`、作者名抹成 `'-----'`。
 * 这不是「有个作者叫 0」，是「不知道是谁」—— 建作者索引时必须跳过，
 * 否则会出现一个挂着几百件失效作品的假作者。
 */
export const UNKNOWN_AUTHOR_ID = '0';
export const PLACEHOLDER_TEXT = '-----';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS artworks (
  pid           TEXT PRIMARY KEY,
  type          TEXT,
  title         TEXT,
  description   TEXT,
  title_trans   TEXT,
  desc_trans    TEXT,
  trans_hash    TEXT,
  -- 毫秒时间戳。必须是 INTEGER：声明成 TEXT 的话，TEXT 亲和性会把数字转成
  -- "1795925919398.0" 这种带小数的文本，读回来就和原 JSON 对不上了。
  trans_at      INTEGER,
  trans_model   TEXT,
  author        TEXT,
  author_id     TEXT,
  published     TEXT,
  pages         INTEGER,
  width         INTEGER,
  height        INTEGER,
  text_length   INTEGER,
  language      TEXT,
  tags          TEXT,
  x_restrict    INTEGER,
  ai_type       INTEGER,
  status        TEXT,
  url           TEXT,
  cover_url     TEXT
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS artworks_author ON artworks(author_id);
CREATE INDEX IF NOT EXISTS artworks_type ON artworks(type);

CREATE TABLE IF NOT EXISTS bookmarks (
  account          TEXT NOT NULL,
  pid              TEXT NOT NULL,
  source           TEXT NOT NULL,
  -- bid：pixiv 的收藏记录 id，也是收藏顺序键（越大越新）。
  -- 保持字符串精度 → 存 INTEGER（插画的当前量级 4e10，远未到 2^53）。
  bid              INTEGER,
  bookmark_tags    TEXT,
  private_bookmark TEXT,
  first_seen       TEXT,
  removed          TEXT,
  PRIMARY KEY (account, pid)
) WITHOUT ROWID;

-- 收藏顺序按 bid 排（越大越新）。这个索引不能写在 SCHEMA 里：老库先跑 SCHEMA 再跑迁移，
-- 那时 bid 列还不存在，建索引会直接报 "no such column"。它在迁移之后单独建（见 openDb）。

-- last_sync 兼作「首次全量抓取已完成」的标记：为空 = 从来没完整抓过。
-- 不另设 complete 列 —— 两个字段表达同一件事时，总有一个会先过期。
CREATE TABLE IF NOT EXISTS artists (
  artist_id     TEXT PRIMARY KEY,
  name          TEXT,
  avatar        TEXT,
  cursor        TEXT,
  last_sync     TEXT,
  next_check_at TEXT,
  -- 资料：简介与联系方式只在 /ajax/user/{uid}?full=1 里；关注列表的 userComment 只能补简介。
  -- profile_at 为空 = 还没整份抓过（批量补作者信息据此跳过已抓的）。
  bio           TEXT,
  webpage       TEXT,
  twitter       TEXT,
  instagram     TEXT,
  pawoo         TEXT,
  profile_at    TEXT
) WITHOUT ROWID;

-- 当前账号关注了谁。和收藏一样是「账号 × 作者」的关系，但只关心有没有，
-- 不记关注时间（pixiv 的 following 接口不给）。seq 保留列表原始顺序，将来要做
-- 「按关注时间排」时不用再抓一遍。
CREATE TABLE IF NOT EXISTS follows (
  account    TEXT NOT NULL,
  artist_id  TEXT NOT NULL,
  seq        INTEGER,
  restricted INTEGER,
  PRIMARY KEY (account, artist_id)
) WITHOUT ROWID;

-- 标签组：把一个账号的同义标签并成一组，搜索时展开成 (a OR b OR c)。
-- 组没有名字，id 只用于定位；一个标签只属于一个组（由 normalizeGroups 保证）。
-- seq / tag_seq 记住组与成员的顺序：界面上组的先后、组内成员的先后都靠它们。
CREATE TABLE IF NOT EXISTS tag_groups (
  account  TEXT NOT NULL,
  group_id TEXT NOT NULL,
  tag      TEXT NOT NULL,
  seq      INTEGER NOT NULL,
  tag_seq  INTEGER NOT NULL,
  PRIMARY KEY (account, group_id, tag)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS artist_ratings (
  account   TEXT NOT NULL,
  artist_id TEXT NOT NULL,
  score     INTEGER,
  at        TEXT,
  PRIMARY KEY (account, artist_id)
) WITHOUT ROWID;

-- 最后查看时间：账号 × 作品，毫秒时间戳。
-- 单独一张表而不是 bookmarks 的一列：看过的作品可以从来没收藏过（作者页里
-- 未收藏的那些也能点开），写进 bookmarks 等于凭空收藏。
CREATE TABLE IF NOT EXISTS artwork_views (
  account   TEXT NOT NULL,
  pid       TEXT NOT NULL,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (account, pid)
) WITHOUT ROWID;

-- 分享记录：每次分享到 Telegram 追加一行，不覆盖。
--
-- 为什么不放进 bookmarks 加一列：
--   · 作者页里没收藏的作品也能分享，而它们没有 bookmarks 行（凭空收藏不合适）；
--   · 用户要的是「每次」，包括分享目标 —— 一列只能留最后一次，且放不下目标和页数。
-- 没有主键：同一条作品可以有很多行，靠 (account, pid, at) 取最近一次。
CREATE TABLE IF NOT EXISTS share_log (
  account TEXT NOT NULL,
  pid     TEXT NOT NULL,
  at      INTEGER NOT NULL,
  -- 分享目标（@频道 或 -100…），记的是当时生效的那一个
  target  TEXT,
  -- 1 基页码的 JSON 数组；NULL = 当时按默认「前 10 页」发的
  pages   TEXT,
  sent    INTEGER,
  omitted INTEGER
);
CREATE INDEX IF NOT EXISTS share_log_recent ON share_log(account, pid, at);

-- 每页原图的字节数。下载原图时记一次，之后即使把原图删了也留着。
--
-- 为什么要单独记：压缩率 = 压缩后 ÷ 原图，分母只能来自原图。以前靠「磁盘上还剩几张原图」
-- 现场算，于是「清理原图」会把样本一起清掉，越想算准越得留着占地方的大文件。
-- 记下来之后，原图可以随时删，比例照样有据可依。
CREATE TABLE IF NOT EXISTS page_sizes (
  pid        TEXT NOT NULL,
  page       INTEGER NOT NULL,
  orig_bytes INTEGER NOT NULL,
  at         INTEGER,
  PRIMARY KEY (pid, page)
) WITHOUT ROWID;

-- 每个来源的同步账本（老 JSON 的 _meta：最后同步时间、服务端总数）。
-- 以前写在文件头里，现在没文件头了，改成一张表。
CREATE TABLE IF NOT EXISTS source_meta (
  account      TEXT NOT NULL,
  source       TEXT NOT NULL,
  kind         TEXT,
  last_sync    TEXT,
  source_total INTEGER,
  -- 本地已经确认覆盖到的最新收藏 id。只在真的追平时前进；截断/中断的同步不动它，
  -- 否则「本地最大 bid」会被自己抬高，下一轮提前判追平，落后的一大截永远补不上。
  max_bid      INTEGER,
  PRIMARY KEY (account, source)
) WITHOUT ROWID;
`;

/** 数据库文件位置。跨账号共用，所以不在 data/<uid>/ 下面。 */
export function dbPath(root) {
  return path.join(root, 'data', 'PERView.db');
}

/**
 * 打开数据库。
 *
 * `create: false` 时文件不存在会直接报错 —— 迁移脚本用这种方式避免「路径写错了
 * 却悄悄建出一个空库」。查看器启动时传 true。
 */
export function openDb(filePath, { create = false } = {}) {
  const absolute = path.resolve(filePath);
  if (!create && !fs.existsSync(absolute)) {
    throw new Error(`数据库不存在：${absolute}`);
  }
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  const db = new DatabaseSync(absolute);
  // WAL：读写不互相堵，崩溃后恢复也只需重放日志。synchronous=NORMAL 是 WAL 下的
  // 常用档位，断电最多丢最后几个事务，够用且明显快于 FULL。
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');

  // 空库（user_version = 0）算新建，直接升到当前版本；比代码新的库拒绝打开；
  // 比代码旧的库逐版升级 —— 结构小改动不值得让人删库重建。
  let version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > SCHEMA_VERSION) {
    db.close();
    throw new Error(
      `数据库结构版本是 ${version}，当前代码只认识到 ${SCHEMA_VERSION}。` +
        '这个库是新版程序写的，用新版打开，或者删掉 data/PERView.db 重跑 tools/migrate-sqlite.mjs。',
    );
  }

  db.exec(SCHEMA);
  if (version === 0) {
    version = SCHEMA_VERSION;
  } else if (version < SCHEMA_VERSION) {
    inTransaction(db, () => {
      for (let next = version + 1; next <= SCHEMA_VERSION; next += 1) {
        MIGRATIONS[next]?.(db);
      }
    });
    version = SCHEMA_VERSION;
  }
  db.exec(`PRAGMA user_version = ${version}`);
  // bid 的索引放在迁移之后建：老库在跑迁移前根本没有这一列，SCHEMA 里的 CREATE INDEX
  // 会在建表语句里连带执行，直接报 "no such column: bid"。
  db.exec('CREATE INDEX IF NOT EXISTS bookmarks_bid ON bookmarks(account, bid)');
  // 元信息里的 format 只是个标记，不过顺手把旧名换成新名：新库直接写新值，
  // 旧库（dollery/db/1、perview/db/1）原地升级，不留旧字符串。
  const formatRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('format');
  if (!formatRow) {
    db.prepare('INSERT INTO meta(key, value) VALUES(?, ?)').run('format', DB_FORMAT);
  } else if (LEGACY_DB_FORMATS.has(String(formatRow.value))) {
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(DB_FORMAT, 'format');
  }
  return db;
}

/**
 * 只读打开（迁移校验、导出工具用）。不给 create，也不改库。
 */
export function openReadOnly(filePath) {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) throw new Error(`数据库不存在：${absolute}`);
  const db = new DatabaseSync(absolute, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

/**
 * 值归一化：`undefined` / `null` / `''` / `[]` 一律存成 NULL。
 *
 * 跟 src/store.mjs 的 hasValue 一个口径 —— 老 JSON 里这些值根本不会出现，
 * 进库也不该出现，否则「有没有这个字段」会从两种状态变成五种。
 * 数字 0 是有效值（x_restrict: 0），必须留住。
 */
function toCell(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return JSON.stringify(value);
  }
  if (ARRAY_FIELDS.has(field) && typeof value === 'string') {
    // 已经是 JSON 文本（从库里读出来又写回去时会出现），原样存
    return value;
  }
  return value;
}

function fromCell(value, field) {
  if (value === null || value === undefined) return undefined;
  if (ARRAY_FIELDS.has(field)) {
    if (typeof value !== 'string') return value;
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return value;
}

/** 一条收藏记录 → 作品层行。 */
export function toArtworkRow(record) {
  const row = {};
  for (const field of ARTWORK_FIELDS) row[field] = toCell(record[field], field);
  if (row.pid === null) row.pid = String(record.pid ?? '');
  return row;
}

/** 一条收藏记录 → 用户层行。bid 就是收藏顺序键（老 JSON 的 id 兜底顶上）。 */
export function toBookmarkRow(record, { account, source }) {
  return {
    account: String(account),
    source: String(source),
    pid: String(record.pid),
    bid: toCell(record.bid ?? record.id, 'bid'),
    bookmark_tags: toCell(record.bookmark_tags, 'bookmark_tags'),
    private_bookmark: toCell(record.private_bookmark, 'private_bookmark'),
    first_seen: toCell(record.first_seen, 'first_seen'),
    removed: toCell(record.removed, 'removed'),
  };
}

/**
 * 两层行 → 一条内存记录（运行时用）。
 *
 * `source` 是内存专用字段，不落库 —— 它已经作为 bookmarks.source 存着了。
 */
export function toRecord(artworkRow, bookmarkRow) {
  const record = {};
  for (const field of ARTWORK_FIELDS) {
    const value = fromCell(artworkRow?.[field], field);
    if (value !== undefined) record[field] = value;
  }
  // 最后查看时间来自 artwork_views（按账号），不是作品层字段 —— 查询里用
  // `v.viewed_at AS last_viewed` 带出来，没看过就是 undefined。
  const viewedAt = artworkRow?.last_viewed;
  if (viewedAt !== undefined && viewedAt !== null) record.last_viewed = Number(viewedAt);
  for (const field of BOOKMARK_FIELDS) {
    const value = fromCell(bookmarkRow?.[field], field);
    if (value === undefined) continue;
    record[field] = value;
  }
  // 内存层仍然用 `id` 指代「收藏顺序键」（编辑接口会把它原样回传），语义就是 bid。
  if (record.bid !== undefined) record.id = record.bid;
  if (bookmarkRow?.source) record.source = bookmarkRow.source;
  return record;
}

/**
 * INSERT ... ON CONFLICT DO UPDATE。
 *
 * `keepExisting` 为真时，新值缺字段就保留旧值（`COALESCE(excluded.x, x)`）。
 * 这是作品层的正确语义：同一件作品可能被 A 账号抓到了简介、被 B 账号只抓到标题，
 * 后写的那条不该把前一条的简介抹成空。用户层不用这套 —— 一个账号的一份记录
 * 就是完整的一份，缺了就是真的缺了。
 *
 * `overwrite` 里的列例外：哪怕新值是空也要盖掉。目前只有 status ——
 * 「失效」是可能被撤销的（作者恢复作品），留着旧的 'unavailable' 会一直挡住下载。
 */
function upsertSql(table, columns, conflict, { keepExisting = false, overwrite = [] } = {}) {
  const placeholders = columns.map(() => '?').join(', ');
  const updates = columns
    .filter((column) => !conflict.includes(column))
    .map((column) => {
      if (!keepExisting || overwrite.includes(column)) return `${column} = excluded.${column}`;
      return `${column} = COALESCE(excluded.${column}, ${table}.${column})`;
    })
    .join(', ');
  return `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})
          ON CONFLICT(${conflict.join(', ')}) DO UPDATE SET ${updates}`;
}

const ARTWORK_COLUMNS = ARTWORK_FIELDS;
const BOOKMARK_COLUMNS = ['account', 'source', 'pid', ...BOOKMARK_FIELDS];
const ARTIST_COLUMNS = [
  'artist_id', 'name', 'avatar', 'cursor', 'last_sync', 'next_check_at',
  'bio', 'webpage', 'twitter', 'instagram', 'pawoo', 'profile_at',
];
const RATING_COLUMNS = ['account', 'artist_id', 'score', 'at'];

/**
 * 批量写事务。
 *
 * node:sqlite 是同步 API，所以「事务」就是 begin → 若干次 run → commit，
 * 中间不会有别的代码插进来。返回事务里写进去的行数。
 */
export function inTransaction(db, task) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = task();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 回滚失败就让它抛原始错误 */
    }
    throw err;
  }
}

export function createWriter(db) {
  const artStmt = db.prepare(
    upsertSql('artworks', ARTWORK_COLUMNS, ['pid'], { keepExisting: true, overwrite: ['status'] }),
  );
  const markStmt = db.prepare(upsertSql('bookmarks', BOOKMARK_COLUMNS, ['account', 'pid']));
  const artistStmt = db.prepare(upsertSql('artists', ARTIST_COLUMNS, ['artist_id']));
  const ratingStmt = db.prepare(upsertSql('artist_ratings', RATING_COLUMNS, ['account', 'artist_id']));
  // 删除必须带上来源：公开↔私密搬移时，「目标写入」和「原来源删除」两条语句
  // 都会落到同一个 (账号, pid) 上，不带来源的话后执行的删除会把刚写进去的行抹掉。
  const dropMarkStmt = db.prepare('DELETE FROM bookmarks WHERE account = ? AND pid = ? AND source = ?');
  const dropSourceStmt = db.prepare('DELETE FROM bookmarks WHERE account = ? AND source = ?');
  const metaStmt = db.prepare(upsertSql('source_meta', ['account', 'source', 'kind', 'last_sync', 'source_total', 'max_bid'], ['account', 'source']));
  const dropRatingStmt = db.prepare('DELETE FROM artist_ratings WHERE account = ? AND artist_id = ?');

  const pick = (row, columns) => {
    const values = columns.map((column) => (row[column] === undefined ? null : row[column]));
    return values;
  };

  return {
    artwork(record) {
      artStmt.run(...pick(toArtworkRow(record), ARTWORK_COLUMNS));
    },
    bookmark(record, { account, source }) {
      markStmt.run(...pick(toBookmarkRow(record, { account, source }), BOOKMARK_COLUMNS));
    },
    /** 作品 + 收藏一起写，同步/编辑走这个，保证两层不会写出半条记录。 */
    record(record, { account, source }) {
      artStmt.run(...pick(toArtworkRow(record), ARTWORK_COLUMNS));
      markStmt.run(...pick(toBookmarkRow(record, { account, source }), BOOKMARK_COLUMNS));
    },
    /**
     * 只写作品层，不碰收藏层。
     *
     * 抓作者作品用这个：那些作品属于「库里知道它存在」，但当前账号并没有收藏它 ——
     * 写进 bookmarks 会让它凭空出现在收藏列表里。
     */
    artworksOnly(records) {
      for (const record of records) artStmt.run(...pick(toArtworkRow(record), ARTWORK_COLUMNS));
    },
    /** 取消收藏 / 搬到别的来源：只摘用户层那一行，作品层的元数据留着。 */
    deleteBookmark(account, pid, source) {
      dropMarkStmt.run(String(account), String(pid), String(source));
    },
    /**
     * 整份重写一个来源（同步合并出新数组时走这里）。
     *
     * 先按 (账号, 来源) 删干净再写回去：这样数组里消失的记录自然跟着消失，
     * 不用再算差集。作品层不动 —— 它是共用的，删收藏不该把作品信息一起带走。
     */
    rewriteSource(account, source, records) {
      dropSourceStmt.run(String(account), String(source));
      for (const record of records) {
        artStmt.run(...pick(toArtworkRow(record), ARTWORK_COLUMNS));
        markStmt.run(...pick(toBookmarkRow(record, { account, source }), BOOKMARK_COLUMNS));
      }
    },
    sourceMeta(account, source, meta = {}) {
      // max_bid 只在同步追平时前进。调用方没给（undefined）就写 NULL —— 那代表
      // 「这条来源还没有可信的位置」，比留着旧值更诚实：旧值会让下一轮提前判追平。
      metaStmt.run(String(account), String(source), meta.kindLabel ?? meta.kind ?? null,
        meta.lastSync ?? null, meta.sourceTotal ?? null, meta.maxBid ?? null);
    },
    artist(artist) {
      const row = {
        artist_id: String(artist.artist_id ?? artist.artistId ?? ''),
        name: artist.name ?? null,
        avatar: artist.avatar ?? null,
        cursor: artist.cursor ?? null,
        last_sync: artist.last_sync ?? artist.lastSync ?? null,
        next_check_at: artist.next_check_at ?? artist.nextCheckAt ?? null,
        bio: artist.bio ?? null,
        webpage: artist.webpage ?? null,
        twitter: artist.twitter ?? null,
        instagram: artist.instagram ?? null,
        pawoo: artist.pawoo ?? null,
        profile_at: artist.profile_at ?? artist.profileAt ?? null,
      };
      artistStmt.run(...pick(row, ARTIST_COLUMNS));
    },
    rating(account, artistId, score, at) {
      ratingStmt.run(String(account), String(artistId), score ?? null, at ?? null);
    },
    /** 0 分 = 清除，不是「打 0 分」。 */
    deleteRating(account, artistId) {
      dropRatingStmt.run(String(account), String(artistId));
    },
  };
}

/* ── 增量落盘 ─────────────────────────────────────────────────
 * 内存层标脏之后调这里。两种口径：
 *   · `pids` 为 null —— 整份重写这个来源（同步合并、标签同步这种说不清改了哪几条的场合）；
 *   · `pids` 是集合 —— 只写这几条，点一次评分就是一条 UPDATE。
 * 两种都在一个事务里：写一半崩掉不会留下「收藏改了、作品没改」的半条记录。
 */
export function applyDelta(db, { account, source, records, pids, deleted, meta = null, writer = null }) {
  const w = writer ?? createWriter(db);
  const owner = String(account);

  return inTransaction(db, () => {
    if (pids === null) {
      w.rewriteSource(owner, source, records);
    } else {
      for (const pid of pids) {
        // 从这份数组里找，不用外部索引 —— 刚搬过来的记录索引可能还没重建
        const record = records.find((item) => String(item.pid) === String(pid));
        if (!record) continue;
        w.record(record, { account: owner, source: record.source ?? source });
      }
      for (const pid of deleted ?? []) w.deleteBookmark(owner, pid, source);
    }
    if (meta) w.sourceMeta(owner, source, meta);
  });
}

/**
 * 记一次「打开作品」：最后查看时间按账号、按作品各一行，重复打开就覆盖。
 *
 * 故意不经过文档层：查看时间是账号自己的数据，和收藏记录无关 ——
 * 看一件从没收藏的作品不该让它在收藏列表里多出一行。
 */
export function recordView(db, account, pid, at = Date.now()) {
  if (!db || !account || !pid) return false;
  db.prepare(
    `INSERT INTO artwork_views (account, pid, viewed_at) VALUES (?, ?, ?)
     ON CONFLICT(account, pid) DO UPDATE SET viewed_at = excluded.viewed_at`,
  ).run(String(account), String(pid), Math.round(Number(at) || 0));
  return true;
}

/* ── 分享记录 ─────────────────────────────────────────────── */

/**
 * 记一次分享。追加，不覆盖 —— 同一条作品可以分享很多次，
 * 每次的时间和目标都要留痕（用户明确要「每次，包括分享目标」）。
 */
export function logShare(db, { account, pid, at = Date.now(), target = null, pages = null, sent = 0, omitted = 0 }) {
  if (!db || !account || !pid) return false;
  db.prepare(
    `INSERT INTO share_log (account, pid, at, target, pages, sent, omitted)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(account),
    String(pid),
    Math.round(Number(at) || 0),
    target ? String(target) : null,
    Array.isArray(pages) && pages.length > 0 ? JSON.stringify(pages) : null,
    Math.round(Number(sent) || 0),
    Math.round(Number(omitted) || 0),
  );
  return true;
}

/** 最近一次分享；没分享过返回 null。前端据此决定要不要先拦一下。 */
export function lastShare(db, account, pid) {
  if (!db || !account || !pid) return null;
  const row = db.prepare(
    `SELECT at, target, pages, sent, omitted FROM share_log
      WHERE account = ? AND pid = ?
      ORDER BY at DESC, rowid DESC LIMIT 1`,
  ).get(String(account), String(pid));
  if (!row) return null;

  const out = { at: row.at, target: row.target, sent: row.sent, omitted: row.omitted };
  if (row.pages) {
    try {
      out.pages = JSON.parse(row.pages);
    } catch {
      /* 坏行就当没记页数，不影响「分享过」这个判断 */
    }
  }
  return out;
}

/* ── 读 ─────────────────────────────────────────────────────── */

function countOf(db, table) {
  return db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
}

export function counts(db) {
  return {
    artworks: countOf(db, 'artworks'),
    bookmarks: countOf(db, 'bookmarks'),
    artists: countOf(db, 'artists'),
    ratings: countOf(db, 'artist_ratings'),
  };
}

/**
 * 载入某个账号的全部收藏记录（作品层 + 用户层拼好）。
 *
 * `source` 顺序按 SOURCE_ORDER 传进来的顺序走，保证「同一 pid 出现在多个来源」
 * 时结果稳定（正常情况下不会出现）。
 */
export function loadRecords(db, account, sources = []) {
  const rows = db
    .prepare(
      `SELECT b.account, b.source, b.bid, b.bookmark_tags, b.private_bookmark, b.first_seen, b.removed,
              a.pid, a.type, a.title, a.description, a.title_trans, a.desc_trans,
              a.trans_hash, a.trans_at, a.trans_model, a.author, a.author_id, a.published,
              a.pages, a.width, a.height, a.text_length, a.language, a.tags, a.x_restrict,
              a.ai_type, a.status, a.url, a.cover_url,
              v.viewed_at AS last_viewed
         FROM bookmarks b
    LEFT JOIN artworks a ON a.pid = b.pid
    LEFT JOIN artwork_views v ON v.pid = b.pid AND v.account = b.account
        WHERE b.account = ?
        ORDER BY b.source, b.bid`,
    )
    .all(String(account));

  const bySource = new Map(sources.map((source) => [source, []]));
  for (const row of rows) {
    // 同一行里既有作品层字段也有用户层字段，两耳朵都传 row 即可
    const record = toRecord(row, row);
    if (!bySource.has(row.source)) bySource.set(row.source, []);
    bySource.get(row.source).push(record);
  }
  return bySource;
}

/**
 * 作品层里当前账号**没有收藏**的那些。
 *
 * 来源筛选一个都不选时，网格要显示「全部作品」—— 包括抓作者时带回来、
 * 但还没有收藏的那些（这正是抓作者的意义：先看见，再决定收不收）。
 * 它们没有 bookmarks 行，所以 `source` 是空的；界面据此显示空心红心。
 *
 * 只读：这些记录不进 docs（文档层一被 touch 就会写出 bookmarks 行，
 * 等于凭空收藏）。收藏之后由 server 把它们从这份列表里搬走。
 */
export function loadLooseArtworks(db, account) {
  const rows = db
    .prepare(
      `SELECT a.pid, a.type, a.title, a.description, a.title_trans, a.desc_trans,
              a.trans_hash, a.trans_at, a.trans_model, a.author, a.author_id, a.published,
              a.pages, a.width, a.height, a.text_length, a.language, a.tags, a.x_restrict,
              a.ai_type, a.status, a.url, a.cover_url,
              v.viewed_at AS last_viewed
         FROM artworks a
    LEFT JOIN bookmarks b ON b.pid = a.pid AND b.account = ?
    LEFT JOIN artwork_views v ON v.pid = a.pid AND v.account = ?
        WHERE b.pid IS NULL
        ORDER BY a.published DESC, a.pid`,
    )
    .all(String(account), String(account));

  return rows.map((row) => toRecord(row, null));
}

/**
 * 某位作者的作品层里，当前账号没收藏的那些。
 *
 * 抓完作者后用它把新作品增量灌进内存查询池：形状与 loadLooseArtworks 完全一致，
 * 且天然排除了当前账号已收藏的（那些在 state.records 里，不该再进 loose 池）。
 */
export function loadLooseByArtist(db, account, artistId) {
  const rows = db
    .prepare(
      `SELECT a.pid, a.type, a.title, a.description, a.title_trans, a.desc_trans,
              a.trans_hash, a.trans_at, a.trans_model, a.author, a.author_id, a.published,
              a.pages, a.width, a.height, a.text_length, a.language, a.tags, a.x_restrict,
              a.ai_type, a.status, a.url, a.cover_url,
              v.viewed_at AS last_viewed
         FROM artworks a
    LEFT JOIN bookmarks b ON b.pid = a.pid AND b.account = ?
    LEFT JOIN artwork_views v ON v.pid = a.pid AND v.account = ?
        WHERE b.pid IS NULL AND a.author_id = ?
        ORDER BY a.published DESC, a.pid`,
    )
    .all(String(account), String(account), String(artistId));

  return rows.map((row) => toRecord(row, null));
}

export function loadArtists(db) {
  return db.prepare('SELECT * FROM artists ORDER BY artist_id').all();
}

/** 每个来源的同步账本，键是来源名。 */
export function loadSourceMeta(db, account) {
  const rows = db
    .prepare('SELECT source, kind, last_sync, source_total, max_bid FROM source_meta WHERE account = ?')
    .all(String(account));
  const map = new Map();
  for (const row of rows) {
    map.set(row.source, {
      kind: row.kind ?? undefined,
      lastSync: row.last_sync ?? undefined,
      sourceTotal: row.source_total ?? undefined,
      maxBid: row.max_bid ?? undefined,
    });
  }
  return map;
}

/**
 * 某账号「还算收藏着」的作品 pid。
 *
 * 取消收藏只打 `removed: yes` 标记、不删行（见 sync.mjs），所以不能直接数
 * bookmarks 的行数 —— 那条记录还躺在表里，只是已经不算收藏了。
 *
 * 磁盘上的「未收藏作品」就靠这份名单标出来：抓作者会把整份作品拉下来，
 * 看完不想要的那些文件还留着，得能单独数出来、单独清掉。
 */
export function bookmarkedPids(db, account) {
  return new Set(
    db
      .prepare(`SELECT pid FROM bookmarks WHERE account = ? AND (removed IS NULL OR removed <> 'yes')`)
      .all(String(account))
      .map((row) => String(row.pid)),
  );
}

/**
 * 动图的原图是一整包 zip、没有页码，在 page_sizes 里用这个「页码」占位。
 * 只在写库和拼 key 时用，界面上看不出这一层。
 */
export const UGOIRA_ORIG_PAGE = -1;

/**
 * 记下一页原图的字节数。
 *
 * 一次下载写一行，键是 `pid + 页码`（和媒体索引的 `pid_pN` 对得上）。
 * 同一页重新下载就覆盖，不会重复累加 —— 「作品的原图总大小」最好是按页求和，
 * 而不是往一个数上加，否则重下一次就多算一次。
 *
 * 动图传 `UGOIRA_ORIG_PAGE`，一包一行。
 */
export function recordPageOrigSize(db, pid, page, bytes) {
  const size = Math.round(Number(bytes) || 0);
  if (!db || !pid || !Number.isFinite(size) || size <= 0) return;
  db.prepare(
    `INSERT INTO page_sizes (pid, page, orig_bytes, at) VALUES (?, ?, ?, ?)
     ON CONFLICT(pid, page) DO UPDATE SET orig_bytes = excluded.orig_bytes, at = excluded.at`,
  ).run(String(pid), Number(page), size, Date.now());
}

/** 单页记过的原图大小；没记过就是 null。 */
export function loadPageOrigSize(db, pid, page) {
  if (!db) return null;
  const row = db
    .prepare('SELECT orig_bytes FROM page_sizes WHERE pid = ? AND page = ?')
    .get(String(pid), Number(page));
  return row ? Number(row.orig_bytes) || null : null;
}

/** 全部原图的尺寸。键是 `pid_pN`（与压缩版的磁盘扫描结果同一套 key），动图是 `pid_ugoira`。 */
export function loadPageOrigSizes(db) {
  const out = new Map();
  if (!db) return out;
  for (const row of db.prepare('SELECT pid, page, orig_bytes FROM page_sizes').all()) {
    const key = Number(row.page) === UGOIRA_ORIG_PAGE ? `${row.pid}_ugoira` : `${row.pid}_p${row.page}`;
    out.set(key, Number(row.orig_bytes) || 0);
  }
  return out;
}

/** 库里出现过的账号。账号库丢了 / 没识别出来时用它兜底，别让界面一片空白。 */
export function accountsInDb(db) {
  return db
    .prepare('SELECT account, COUNT(*) AS c FROM bookmarks GROUP BY account ORDER BY c DESC')
    .all()
    .map((row) => row.account);
}

/** 当前账号关注的全部作者 uid。 */
export function loadFollows(db, account) {
  return db
    .prepare('SELECT artist_id FROM follows WHERE account = ?')
    .all(String(account))
    .map((row) => String(row.artist_id));
}

/**
 * 整份替换一个账号的关注列表。
 *
 * 关注是「以服务端为准」的：取消关注的人必须从本地消失，否则「只看关注」会一直
 * 把早就取关的人算进来。所以先删后写，放在同一个事务里。
 */
export function replaceFollows(db, account, items) {
  // 不开自己的事务：调用方往往还要同时写作者索引与同步时间，必须包在同一个事务里。
  db.prepare('DELETE FROM follows WHERE account = ?').run(String(account));
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO follows(account, artist_id, seq, restricted) VALUES(?, ?, ?, ?)',
  );
  items.forEach((item, index) => {
    const id = typeof item === 'string' ? item : item.id;
    const restricted = typeof item === 'string' ? 0 : (item.restricted ? 1 : 0);
    stmt.run(String(account), String(id), index, restricted);
  });
}

/** 关注关系里私密的那部分（界面不区分，导出/统计时才用得上）。 */
export function loadPrivateFollows(db, account) {
  return db
    .prepare('SELECT artist_id FROM follows WHERE account = ? AND restricted = 1')
    .all(String(account))
    .map((row) => String(row.artist_id));
}

/** 逐条键值的杂项表（关注列表最后同步时间这类）。 */
export function readMetaValue(db, key) {
  return db.prepare('SELECT value FROM meta WHERE key = ?').get(String(key))?.value ?? '';
}

export function writeMetaValue(db, key, value) {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(String(key), String(value));
}

export function loadRatings(db, account) {
  const rows = db.prepare('SELECT artist_id, score, at FROM artist_ratings WHERE account = ?').all(String(account));
  const map = new Map();
  for (const row of rows) map.set(String(row.artist_id), { score: row.score, at: row.at });
  return map;
}

/**
 * 作者页：某个作者名下的作品，带上「当前账号有没有收藏它」。
 *
 * 作品层是跨账号共用的，收藏层按账号 —— LEFT JOIN 出来，没收藏的 source 就是 NULL。
 * 排序用发布时间倒序：新作品在前，和 pixiv 作者页一致。
 */
export function artistWorks(db, account, artistId, { offset = 0, limit = 60 } = {}) {
  const rows = db
    .prepare(
      `SELECT a.pid, a.type, a.title, a.description, a.title_trans, a.desc_trans,
              a.trans_hash, a.trans_at, a.trans_model, a.author, a.author_id, a.published,
              a.pages, a.width, a.height, a.text_length, a.language, a.tags, a.x_restrict,
              a.ai_type, a.status, a.url, a.cover_url,
              b.source, b.bid, b.bookmark_tags, b.private_bookmark, b.first_seen, b.removed,
              v.viewed_at AS last_viewed
         FROM artworks a
    LEFT JOIN bookmarks b ON b.pid = a.pid AND b.account = ?
    LEFT JOIN artwork_views v ON v.pid = a.pid AND v.account = ?
        WHERE a.author_id = ?
        ORDER BY COALESCE(a.published, '') DESC, a.pid DESC
        LIMIT ? OFFSET ?`,
    )
    .all(String(account), String(account), String(artistId), limit, offset);

  return rows.map((row) => toRecord(row, row));
}

export function artistWorkCount(db, artistId) {
  return db.prepare('SELECT COUNT(*) AS c FROM artworks WHERE author_id = ?').get(String(artistId)).c;
}

/** 所有账号里这个作者的最高分 —— 调度频率按它算，切账号不会让频率抖。 */
/* ── 标签组 ─────────────────────────────────────────────────── */

/**
 * 一个账号的全部标签组，按存入时的顺序返回。
 *
 * 用 `(account, group_id, tag)` 一行一个成员，而不是把 tags 塞成一列 JSON：
 * 以后想查「这个标签在哪一组」「某个组覆盖了多少件作品」都是普通 SQL，
 * 也不用在每个调用点解析 JSON。
 */
export function loadTagGroups(db, account) {
  const rows = db
    .prepare('SELECT group_id, tag FROM tag_groups WHERE account = ? ORDER BY seq, tag_seq')
    .all(String(account));

  const groups = [];
  const byId = new Map();
  for (const row of rows) {
    let group = byId.get(row.group_id);
    if (!group) {
      group = { id: row.group_id, tags: [] };
      byId.set(row.group_id, group);
      groups.push(group);
    }
    group.tags.push(row.tag);
  }
  return groups;
}

/**
 * 整体替换某个账号的标签组（编辑器的「保存」就是一次整体提交）。
 *
 * 和 replaceFollows 一样不开自己的事务：调用方常常还要连带写别的，
 * 由一个事务包住才不会出现「组删了、新的没写上」。
 */
export function replaceTagGroups(db, account, groups) {
  const owner = String(account);
  db.prepare('DELETE FROM tag_groups WHERE account = ?').run(owner);
  const stmt = db.prepare(
    'INSERT INTO tag_groups(account, group_id, tag, seq, tag_seq) VALUES(?, ?, ?, ?, ?)',
  );
  groups.forEach((group, seq) => {
    group.tags.forEach((tag, tagSeq) => {
      stmt.run(owner, String(group.id), String(tag), seq, tagSeq);
    });
  });
}

/** 跨账号的最高分；一个评分都没有时返回 null（0 分不会入库，它表示清除评分）。 */
export function bestArtistRating(db, artistId) {
  const row = db
    .prepare('SELECT MAX(score) AS score FROM artist_ratings WHERE artist_id = ?')
    .get(String(artistId));
  return row?.score ?? null;
}

/**
 * 作者名下作品的发布时间（升序 ISO 字符串）。
 *
 * 作者调度要用它估更新间隔：只取作品层，按作者索引取全量，
 * 不关心这些作品有没有被当前账号收藏。空值和 1970 占位由调度模块过滤。
 */
export function publishedTimesOfArtist(db, artistId) {
  return db
    .prepare(
      "SELECT published FROM artworks WHERE author_id = ? AND published IS NOT NULL AND published <> '' ORDER BY published",
    )
    .all(String(artistId))
    .map((row) => row.published);
}

/**
 * 只更新作者索引里的几个字段（不动整行）。
 *
 * 单独写这个是因为 `createWriter().artist()` 是整行 upsert：只传 artist_id 和
 * next_check_at 会把名字、游标一起清成 NULL。
 */
export function updateArtist(db, artistId, fields = {}) {
  const columns = [
    'name', 'avatar', 'cursor', 'last_sync', 'next_check_at',
    'bio', 'webpage', 'twitter', 'instagram', 'pawoo', 'profile_at',
  ].filter((key) => fields[key] !== undefined);
  if (columns.length === 0) return false;
  const sets = columns.map((key) => `${key} = ?`).join(', ');
  const values = columns.map((key) => fields[key]);
  db.prepare(`UPDATE artists SET ${sets} WHERE artist_id = ?`).run(...values, String(artistId));
  return true;
}

/** 作者索引里还没有这个人时补一行（爬到新作者时用）。 */
export function ensureArtist(db, artistId, name = null) {
  db.prepare('INSERT OR IGNORE INTO artists(artist_id, name) VALUES(?, ?)').run(String(artistId), name);
}

/** 某个作者名下的作品 pid（作品层直接反查，不需要额外的索引表）。 */
export function pidsOfArtist(db, artistId) {
  return db
    .prepare('SELECT pid FROM artworks WHERE author_id = ? ORDER BY pid')
    .all(String(artistId))
    .map((row) => row.pid);
}
