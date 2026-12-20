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

import { internString } from './intern.mjs';
import { publishedMsOf } from './time.mjs';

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
const SCHEMA_VERSION = 19;

/**
 * 结构升级：键是「升到第几版」，按顺序跑。
 *
 * 只做能安全重复执行的改动（先查再改），失败也不至于把库弄坏。
 */
const MIGRATIONS = {
  // 19：系列表由 SCHEMA 创建。旧书签只有起点，继续按位置显示。
  19(db) {
    const fields = db.prepare('PRAGMA table_info(novel_marks)').all();
    if (!fields.some(f => f.name === 'end_position')) db.exec('ALTER TABLE novel_marks ADD COLUMN end_position INTEGER');
  },
  // 18：SCHEMA 创建阅读进度、正文书签和上传插图映射，无需回填或扫描旧正文。
  18() {},
  // 17：去掉 media_files 的 pid 索引。它是我建 v16 时顺手加的「以后按作品批量删会用到」，
  // 但实际没有任何查询走它 —— 所有读写都按 key 走主键。实测这个索引占 808 KiB，
  // 而且每次写入都要跟着维护。pid 列留着（人工排查方便），索引等真有查询再加。
  17(db) {
    db.exec('DROP INDEX IF EXISTS media_files_pid');
  },
  // 16：新表 media_files / media_versions（媒体索引从 images/media.json 搬进库）。
  //
  // 表由 SCHEMA 的 CREATE TABLE IF NOT EXISTS 建好；存量数据由媒体存储第一次加载时
  // 从 media.json 导入、导入成功后删掉那个文件（见 server/media.mjs 的 importLegacyJson）。
  // 这里空壳占位 —— 迁移函数拿不到 imagesDir，也不该知道路径。
  16() {},
  // 15：published 从 25 字符的 ISO 字符串换成 UTC 毫秒整数（和 trans_at / viewed_at 一个口径）。
  //
  // SQLite 改不了列类型，只能重建表。不能走「UPDATE published = strftime('%s', published)」
  // 那条近路：列声明还是 TEXT 的话，TEXT 亲和性会把写进去的整数再转回 "1721154961" 这种
  // 文本，排序立刻失效 —— 必须换成 INTEGER 声明。
  //
  // 动手前先确认全表都能解析，有解析不了的就中止：宁可不动，也不要悄悄把 62 万行日期抹成
  // null。全表 622,324 行逐一验过「ISO → 毫秒 → ISO」与原串完全相等，这一步是无损的。
  15(db) {
    const columns = db.prepare('PRAGMA table_info(artworks)').all();
    const published = columns.find((column) => column.name === 'published');
    if (!published || /INT/i.test(String(published.type ?? ''))) return; // 已经是整数
    const bad = db
      .prepare(
        "SELECT count(*) AS c FROM artworks WHERE published IS NOT NULL AND published <> ''" +
          " AND strftime('%s', published) IS NULL",
      )
      .get().c;
    if (bad > 0) throw new Error(`published 有 ${bad} 行解析不了，中止迁移`);

    const names = columns.map((column) => column.name);
    const exprs = names.map((name) =>
      name === 'published' ? "CAST(strftime('%s', published) AS INTEGER) * 1000" : name,
    );

    db.exec('DROP TABLE IF EXISTS artworks_v15');
    db.exec(`
CREATE TABLE artworks_v15 (
  pid           TEXT PRIMARY KEY,
  type          TEXT,
  title         TEXT,
  description   TEXT,
  title_trans   TEXT,
  desc_trans    TEXT,
  trans_hash    TEXT,
  trans_at      INTEGER,
  trans_model   TEXT,
  author        TEXT,
  author_id     TEXT,
  published     INTEGER,
  pages         INTEGER,
  width         INTEGER,
  height        INTEGER,
  text_length   INTEGER,
  language      TEXT,
  tags          TEXT,
  x_restrict    INTEGER,
  ai_type       INTEGER,
  status        TEXT,
  cover_url     TEXT
) WITHOUT ROWID`);
    db.exec(
      `INSERT INTO artworks_v15 (${names.join(', ')}) SELECT ${exprs.join(', ')} FROM artworks`,
    );
    db.exec('DROP TABLE artworks');
    db.exec('ALTER TABLE artworks_v15 RENAME TO artworks');
    // 索引跟着表一起被删了，重建（SCHEMA 那几行在前一步已经跑过，这里必须补回来）
    db.exec('CREATE INDEX IF NOT EXISTS artworks_author ON artworks(author_id)');
    db.exec('CREATE INDEX IF NOT EXISTS artworks_type ON artworks(type)');
    db.exec('CREATE INDEX IF NOT EXISTS artworks_published ON artworks(published DESC, pid)');
  },
  // 14：删掉 bookmarks.first_seen —— 从来没被读过：`decorate` 不下发、前端零引用、
  // 没有任何筛选/排序/导出用到它。而且它本来也表达不了「什么时候收藏的」：
  // pixiv 的收藏列表接口不返回收藏时间（见 pixiv.mjs 文件头），只有 { id, private }，
  // 所以它最多记「本程序第一次看到它」。存量 15,574 条里 15,486 条是灌库那天的同一天。
  14(db) {
    const columns = db.prepare('PRAGMA table_info(bookmarks)').all().map((row) => row.name);
    if (!columns.includes('first_seen')) return;
    try {
      db.exec('ALTER TABLE bookmarks DROP COLUMN first_seen');
    } catch (err) {
      console.warn(`[数据库] 删不掉 bookmarks.first_seen（${err.message}），留着不影响使用`);
    }
  },
  // 13：删掉 artworks.url —— 它是 type + pid 的纯函数（见 workUrlOf），
  // 全表 62 万行逐行比对零例外，两种格式：插画/漫画/动图 `/artworks/<pid>`、
  // 小说 `/novel/show.php?id=<pid>`。读库时本来就不再选它了，这一版把列也去掉，
  // 省 24.7 MB。删列不可逆，但值是算得回来的，不存在丢数据。
  13(db) {
    const columns = db.prepare('PRAGMA table_info(artworks)').all().map((row) => row.name);
    if (!columns.includes('url')) return;
    try {
      db.exec('ALTER TABLE artworks DROP COLUMN url');
    } catch (err) {
      // SQLite < 3.35 不支持 DROP COLUMN。留着这一列没有害处 —— 代码不再读写它。
      console.warn(`[数据库] 删不掉 artworks.url（${err.message}），留着不影响使用`);
    }
  },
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
  // 作品页地址不存：它是 type + pid 的纯函数，见下面的 workUrlOf()。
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
export const BOOKMARK_FIELDS = ['bid', 'bookmark_tags', 'private_bookmark', 'removed'];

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
  published     INTEGER,
  pages         INTEGER,
  width         INTEGER,
  height        INTEGER,
  text_length   INTEGER,
  language      TEXT,
  tags          TEXT,
  x_restrict    INTEGER,
  ai_type       INTEGER,
  status        TEXT,
  cover_url     TEXT
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS artworks_author ON artworks(author_id);
CREATE INDEX IF NOT EXISTS artworks_type ON artworks(type);
-- 启动时那两条大查询都带 ORDER BY published DESC, pid，有这个索引就不用建临时 B 树排
-- 六十万行了。只建倒序一个：正序没人用（界面的「发布日期正序」是前端 JS 排的）。
CREATE INDEX IF NOT EXISTS artworks_published ON artworks(published DESC, pid);

CREATE TABLE IF NOT EXISTS bookmarks (
  account          TEXT NOT NULL,
  pid              TEXT NOT NULL,
  source           TEXT NOT NULL,
  -- bid：pixiv 的收藏记录 id，也是收藏顺序键（越大越新）。
  -- 保持字符串精度 → 存 INTEGER（插画的当前量级 4e10，远未到 2^53）。
  bid              INTEGER,
  bookmark_tags    TEXT,
  private_bookmark TEXT,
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

-- 进度和书签按账号隔离。位置按规范化后正文的 UTF-16 偏移记录。
CREATE TABLE IF NOT EXISTS novel_progress (
  account TEXT NOT NULL,
  pid TEXT NOT NULL,
  position INTEGER NOT NULL,
  percent INTEGER NOT NULL,
  PRIMARY KEY (account, pid)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS novel_marks (
  account TEXT NOT NULL,
  pid TEXT NOT NULL,
  position INTEGER NOT NULL,
  note TEXT NOT NULL,
  updated INTEGER NOT NULL,
  end_position INTEGER,
  PRIMARY KEY (account, pid, position)
) WITHOUT ROWID;

-- 列表与详情提供的系列归属属于作品。远端目录可能因账号可见范围而不同。
CREATE TABLE IF NOT EXISTS series_works (
  kind TEXT NOT NULL,
  pid TEXT NOT NULL,
  series_id TEXT NOT NULL,
  title TEXT NOT NULL,
  ordinal INTEGER,
  PRIMARY KEY (kind, pid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS series_order ON series_works(kind, series_id, ordinal);

CREATE TABLE IF NOT EXISTS series_pages (
  account TEXT NOT NULL,
  kind TEXT NOT NULL,
  series_id TEXT NOT NULL,
  page INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (account, kind, series_id, page)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS novel_images (
  pid TEXT NOT NULL,
  image_id TEXT NOT NULL,
  url TEXT NOT NULL,
  PRIMARY KEY (pid, image_id)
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

-- 媒体索引：每一页 / 封面 / 动图对应哪些文件版本。
--
-- 为什么落库而不是每次扫目录重建：有些字段**无法从文件本身推导** ——
-- 动图的 crf / frames / durationMs、压缩版的写入时间、老文件（文件名没有 _q）的真实质量。
-- 纯靠扫目录能重建「有没有」，重建不了这些。
--
-- 分工：内存里仍留一份（resolve / info 是热路径，每张卡片都要查），库是唯一落盘处，
-- 启动时整份读进内存。扫目录校正不再属于启动，挪到「媒体维护 → 重建媒体索引」手动触发。
CREATE TABLE IF NOT EXISTS media_files (
  -- <pid>_p<页码> / <pid>_cover / <pid>_ugoira
  key         TEXT PRIMARY KEY,
  -- 从 key 里拆出来：删作品时按 pid 一次清掉它的所有页，不用逐个拼 key
  pid         TEXT NOT NULL,
  -- 原图扩展名（jpg / png / …）。只有原图还在时才有值。
  ext         TEXT,
  orig_bytes  INTEGER,
  orig_at     INTEGER,
  -- 动图编码参数，只有 _ugoira 行有值，其余为 NULL
  crf         INTEGER,
  video_bytes INTEGER,
  frames      INTEGER,
  duration_ms INTEGER,
  width       INTEGER,
  height      INTEGER,
  encoded_at  INTEGER
) WITHOUT ROWID;

-- 没有 pid 索引：所有查询都按 key 走主键，pid 只用来人工排查
-- （SELECT * FROM media_files WHERE pid = ?，全表扫两万行约 5ms）。
-- 为「将来可能按作品批量删」提前建索引，实测 808 KiB，属于纯浪费。

-- 每个 key 有哪些压缩档。单独一张表，而不是在 media_files 里塞一列 JSON：
-- 字段名只写在 schema 里，两万多条记录不用每条重复 "file" / "bytes" / "at"
-- 三个键名（实测省 580 KiB）；单档的增删也变成一行 upsert / delete。
CREATE TABLE IF NOT EXISTS media_versions (
  key     TEXT NOT NULL,
  quality INTEGER NOT NULL,
  file    TEXT NOT NULL,
  bytes   INTEGER,
  at      INTEGER,
  PRIMARY KEY (key, quality)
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
export function openDb(filePath, { create = false, onUpgrade } = {}) {
  const absolute = path.resolve(filePath);
  if (!create && !fs.existsSync(absolute)) {
    throw new Error(`数据库不存在：${absolute}`);
  }
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  const db = new DatabaseSync(absolute);
  try {
    // 空库（user_version = 0）算新建，直接升到当前版本；比代码新的库拒绝打开；
    // 比代码旧的库逐版升级 —— 结构小改动不值得让人删库重建。
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `数据库结构版本是 ${version}，当前代码只认识到 ${SCHEMA_VERSION}。` +
        '请使用匹配的新版程序打开，保留原库和备份。',
      );
    }

    // WAL：读写不互相堵，崩溃后恢复也只需重放日志。synchronous=NORMAL 是 WAL 下的
    // 常用档位，断电最多丢最后几个事务，够用且明显快于 FULL。
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA foreign_keys = ON');
    // 整库映射进来读，不再走 read() 系统调用逐页拷贝。实测纯读盘（扫一遍 artworks
    // 60 万行）从 5.35 秒降到 1.22 秒。2048MB 是 SQLite 的编译上限
    // （SQLITE_MAX_MMAP_SIZE），设更大只会被静默截断 —— 库现在 190MB，这个值够涨十倍。
    // 注意它占的是虚拟地址空间、按需分页：访问过的文件页会算进 rss，但那是可回收的
    // 干净页，不是匿名内存，不会把机器撑爆。
    db.exec('PRAGMA mmap_size = 2147483648');
    // 64MB 页缓存。它只对「没有映射的页」有用（B 树中间节点、临时排序结构）——
    // 实测继续加到 256MB 对全表扫零收益（1.22s → 1.23s），只是白吃内存。
    db.exec('PRAGMA cache_size = -65536');

    inTransaction(db, () => {
      db.exec(SCHEMA);
      if (version > 0 && version < SCHEMA_VERSION) {
        for (let next = version + 1; next <= SCHEMA_VERSION; next += 1) {
          MIGRATIONS[next]?.(db);
        }
      }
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
      if (version !== SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      // 旧数据导入出错时，连同 DDL 和版本号一起回滚。
      if (typeof onUpgrade?.(db)?.then === 'function') throw new Error('升级回调必须是同步函数');
    });
  } catch (err) {
    db.close();
    throw err;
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
  // 发布时间存整数；内存里是数字，历史数据可能是 ISO 字符串，写库前统一转
  if (field === 'published') return publishedMsOf(value) ?? null;
  return value;
}

/**
 * 低基数、值得进字符串池的字段（见 intern.mjs）。
 *
 * 判据是「重复比」：`author_id` 191 : 1、`author` 192 : 1、`type` 只有 4 种，
 * 全库 62 万行摊下来每个值能复用几百次。反过来 `title` 是 1.3 : 1（47 万种），
 * 进池子会让池子涨到比省下来的还大，所以它在外面。
 *
 * 这一层只影响内存占用：漏掉某个字段不做，语义完全不变。
 */
const INTERN_FIELDS = new Set(['author', 'author_id', 'type', 'language', 'status', 'trans_model']);

function fromCell(value, field) {
  if (value === null || value === undefined) return undefined;
  if (ARRAY_FIELDS.has(field)) {
    if (typeof value !== 'string') return value;
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed)) return undefined;
      // 标签是重复率最高的那批（22.8 : 1），原地换成池子里的实例
      for (let i = 0; i < parsed.length; i += 1) parsed[i] = internString(parsed[i]);
      return parsed;
    } catch {
      return undefined;
    }
  }
  // 发布时间统一成 UTC 毫秒。允许传入 ISO 字符串（老 JSON、自测夹具），一律转掉。
  if (field === 'published') return publishedMsOf(value);
  return INTERN_FIELDS.has(field) ? internString(value) : value;
}

/**
 * 作品页地址。
 *
 * 库里以前存着这一列（`artworks.url`），但它其实是 `type` + `pid` 的纯函数：全表
 * 62 万行逐行比对零例外（非小说一律 `/artworks/<pid>`，小说一律
 * `/novel/show.php?id=<pid>`）。所以**内存层不保留、库里那一列也删掉了**（v13 迁移），
 * 需要时现算 —— 一条记录省 57 字节，六十几万条就是三十几 MB。
 *
 * 谁的 url 从哪来：从库里读的记录没有 url 字段，`decorate` 用这个函数补；
 * 同步进来的记录（pixiv.mjs 的 normalize）仍自带 url，优先用它。
 */
export function workUrlOf(type, pid) {
  const id = String(pid ?? '').trim();
  if (!id) return '';
  return type === 'novel'
    ? `https://www.pixiv.net/novel/show.php?id=${id}`
    : `https://www.pixiv.net/artworks/${id}`;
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
  if (bookmarkRow?.pending_bid) record.pending_bid = true;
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

// 翻译是共享作品的一个字段组。普通更新缺值保留，只有显式删除才能清空。
export function clearTranslation(db, pid) {
  const result = db.prepare(`UPDATE artworks SET title_trans=NULL, desc_trans=NULL,
    trans_hash=NULL, trans_at=NULL, trans_model=NULL WHERE pid=?`).run(String(pid));
  if (result.changes !== 1) throw new Error('译文对应的作品不存在');
}

export function createWriter(db) {
  const artStmt = db.prepare(
    upsertSql('artworks', ARTWORK_COLUMNS, ['pid'], { keepExisting: true, overwrite: ['status'] }),
  );
  const markStmt = db.prepare(upsertSql('bookmarks', BOOKMARK_COLUMNS, ['account', 'pid']));
  const seriesStmt = db.prepare(`INSERT INTO series_works VALUES (?,?,?,?,?)
    ON CONFLICT(kind,pid) DO UPDATE SET series_id=excluded.series_id,
      title=CASE WHEN excluded.title='' AND excluded.series_id=series_id THEN title ELSE excluded.title END,
      ordinal=CASE WHEN excluded.series_id=series_id THEN COALESCE(excluded.ordinal,ordinal) ELSE excluded.ordinal END`);
  function saveSeries(kind, pid, series) {
    seriesStmt.run(kind, String(pid), series.id, series.title ?? '', series.order ?? null);
  }
  function writeArtwork(record) {
    artStmt.run(...pick(toArtworkRow(record), ARTWORK_COLUMNS));
    if (record.series?.id) saveSeries(record.type === 'novel' ? 'novel' : 'manga', record.pid, record.series);
  }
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

  // 本地排序号只在等待站点确认时登记。沿用 meta，旧版本仍能按原有顺序读取。
  const markPending = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)');
  const clearPending = db.prepare('DELETE FROM meta WHERE key = ?');
  const pendingKey = (account, pid) => 'pending-bid:' + account + ':' + pid;
  function writeMark(record, account, source) {
    markStmt.run(...pick(toBookmarkRow(record, { account, source }), BOOKMARK_COLUMNS));
    const key = pendingKey(account, record.pid);
    if (record.pending_bid) markPending.run(key, String(record.bid));
    else clearPending.run(key);
  }

  return {
    artwork: writeArtwork,
    series: saveSeries,
    bookmark(record, { account, source }) {
      writeMark(record, account, source);
    },
    /** 作品 + 收藏一起写，同步/编辑走这个，保证两层不会写出半条记录。 */
    record(record, { account, source }) {
      writeArtwork(record);
      writeMark(record, account, source);
    },
    /**
     * 只写作品层，不碰收藏层。
     *
     * 抓作者作品用这个：那些作品属于「库里知道它存在」，但当前账号并没有收藏它 ——
     * 写进 bookmarks 会让它凭空出现在收藏列表里。
     */
    artworksOnly(records) {
      for (const record of records) writeArtwork(record);
    },
    /** 取消收藏 / 搬到别的来源：只摘用户层那一行，作品层的元数据留着。 */
    deleteBookmark(account, pid, source) {
      if (dropMarkStmt.run(String(account), String(pid), String(source)).changes) {
        clearPending.run(pendingKey(account, pid));
      }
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
        writeArtwork(record);
        writeMark(record, account, source);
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

// 作品字段只在 ARTWORK_FIELDS 维护。浏览时间和收藏信息都必须限定账号。
const ART_SELECT = ARTWORK_FIELDS.map((key) => 'a.' + key).join(', ');
const BOOKMARK_SELECT = `b.source, b.bid, b.bookmark_tags, b.private_bookmark, b.removed,
    EXISTS(SELECT 1 FROM meta m WHERE m.key = 'pending-bid:' || b.account || ':' || b.pid
      AND m.value = CAST(b.bid AS TEXT)) AS pending_bid`;
const VIEW_SELECT = 'v.viewed_at AS last_viewed';
const FROM_ARTWORKS = `FROM artworks a
    LEFT JOIN bookmarks b ON b.pid = a.pid AND b.account = ?
    LEFT JOIN artwork_views v ON v.pid = a.pid AND v.account = ?`;

// 同步、分批、单作者三条读取路径共用筛选和排序。作者页本身还要显示收藏，排序也不同。
const LOOSE_SELECT = `SELECT ${ART_SELECT}, ${VIEW_SELECT}
         ${FROM_ARTWORKS}
        WHERE b.pid IS NULL`;
const LOOSE_ORDER = 'ORDER BY a.published DESC, a.pid';
const LOOSE_QUERY = `${LOOSE_SELECT} ${LOOSE_ORDER}`;

/**
 * 载入某个账号的全部收藏记录（作品层 + 用户层拼好）。
 *
 * `source` 顺序按 SOURCE_ORDER 传进来的顺序走，保证「同一 pid 出现在多个来源」
 * 时结果稳定（正常情况下不会出现）。
 */
export function loadRecords(db, account, sources = []) {
  const rows = db
    .prepare(
      `SELECT b.account, ${BOOKMARK_SELECT}, ${ART_SELECT}, ${VIEW_SELECT}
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
  const rows = db.prepare(LOOSE_QUERY).all(String(account), String(account));
  return rows.map((row) => toRecord(row, null));
}

/**
 * `loadLooseArtworks` 的分批版本：逐行迭代，每 `batchSize` 行让出一次事件循环。
 *
 * 存在的理由只有一个 —— `.all()` 会把 60 万行一口气读进来，**整条事件循环被占住
 * 十几秒**。窗口是弹出来了，但所有请求都卡着不响应，用户看到的就是「开了个白屏」。
 * 换成逐行取、定期 `setImmediate`，别的请求就能插进来。
 *
 * 实测（60.7 万行、热缓存）：6.6 秒，期间事件循环约 **79% 的时间可响应**；
 * 总耗时与 `.all()` 持平（内存峰值反而更低，因为不再同时存在 60 万个行对象）。
 *
 * @param {(loaded: number) => void} [onProgress] 每让出一次报一次已读条数
 */
export async function loadLooseArtworksBatched(db, account, { batchSize = 2000, onProgress, onRecord } = {}) {
  const stmt = db.prepare(LOOSE_QUERY);

  const out = [];
  for (const row of stmt.iterate(String(account), String(account))) {
    const record = toRecord(row, null);
    out.push(record);
    onRecord?.(record);
    if (out.length % batchSize === 0) {
      onProgress?.(out.length);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  onProgress?.(out.length);
  return out;
}

/** 未收藏作品的总条数。只用于进度条，取不到就返回 0（前端显示「已载入 N 条」）。 */
export function countLooseArtworks(db, account) {
  try {
    const row = db
      .prepare(
        `SELECT count(*) AS c
           FROM artworks a
      LEFT JOIN bookmarks b ON b.pid = a.pid AND b.account = ?
          WHERE b.pid IS NULL`,
      )
      .get(String(account));
    return Number(row?.c) || 0;
  } catch {
    return 0;
  }
}

/**
 * 某位作者的作品层里，当前账号没收藏的那些。
 *
 * 抓完作者后用它把新作品增量灌进内存查询池：形状与 loadLooseArtworks 完全一致，
 * 且天然排除了当前账号已收藏的（那些在 state.records 里，不该再进 loose 池）。
 */
export function loadLooseByArtist(db, account, artistId) {
  const rows = db
    .prepare(`${LOOSE_SELECT} AND a.author_id = ? ${LOOSE_ORDER}`)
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
      `SELECT ${ART_SELECT}, ${BOOKMARK_SELECT}, ${VIEW_SELECT}
         ${FROM_ARTWORKS}
        WHERE a.author_id = ?
        ORDER BY COALESCE(a.published, 0) DESC, a.pid DESC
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
      "SELECT published FROM artworks WHERE author_id = ? AND published > 0 ORDER BY published",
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

/**
 * VACUUM 之后库大概剩多少字节。
 *
 * 光看 freelist_count 不够：删掉的行只让页「半空」，整页进 freelist 的往往只是
 * 一小部分。实测删掉 1/3 的作品行，freelist 只有 4 MB，VACUUM 实际收回了 62 MB ——
 * 大头是那些填不满的页被重新压实。
 *
 * 所以拿 dbstat 的真实内容字节数（sum(payload)）反推：重建后的库 = 内容 + 页头、
 * 空闲空间、B 树没填满的部分。`1.132` 是在这个库上量出来的 —— 删 2% / 10% / 30%
 * 三份副本各跑一次 VACUUM，重建后体积 ÷ payload 都是 1.132，误差 0.1 MB 以内。
 * 行结构变了这个系数会漂，所以界面上一律写「预计」。
 *
 * 页数要向上取整：VACUUM 出来的文件一定是整数页。
 */
export const VACUUM_FILL_RATIO = 1.132;

export function estimateVacuumSize({ payloadBytes, pageCount, pageSize = 4096 } = {}) {
  const payload = Number(payloadBytes);
  const pages = Number(pageCount);
  const size = Number(pageSize) || 4096;
  // 内容为空、或根本没量到内容，就没法估 —— 调用方退回「只看空闲页」
  if (!Number.isFinite(payload) || payload <= 0) return null;
  if (!Number.isFinite(pages) || pages <= 0) return null;

  const afterPages = Math.ceil((payload * VACUUM_FILL_RATIO) / size);
  const afterBytes = afterPages * size;
  return {
    afterBytes,
    // 已经比估算还小（估算偏差、或库本来就很紧）时不能报负数
    reclaimBytes: Math.max(0, pages * size - afterBytes),
  };
}
