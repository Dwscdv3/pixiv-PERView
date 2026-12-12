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
 * 差分同步。
 *
 * 两种模式，语义不同，别混用：
 *
 *   增量（默认）：从收藏列表头部往后翻，直到「连续两页的 id 全都已在本地」为止。
 *     因为列表是按收藏时间倒序的，出现整页已知就说明已经追平，后面只会更旧。
 *     只追加、不标记移除，最省请求 —— 日常跑这个。
 *
 *   全量（--full）：翻完所有页，以服务端为准比对，能发现取消收藏和元数据变更。
 *     请求量随收藏数线性增长（每页至少 2 秒）。
 *
 * 公开与私密是**两个独立的列表**（rest=show / rest=hide），各有自己的总数和分页，
 * 必须分别同步、分别落盘，无法合并成一次翻页。
 *
 * 两个必须存在的安全阀：
 *   1. 全量模式如果绝大多数记录都没在服务端出现（典型场景是 cookie 失效、接口返回
 *      空列表），绝不写入。宁可不更新，也不能把整个收藏夹误标成「已移除」。
 *   2. 旧版本数据没有 id（收藏序号）时拒绝增量同步 —— 否则新记录带序号、旧记录没有，
 *      排序会彻底错乱。必须先跑一次全量完成迁移。
 */
import { normalizeIllust, normalizeNovel } from './pixiv.mjs';
import { diffRecords } from './store.mjs';
import { isPlaceholderPublished } from './time.mjs';
import { isPlaceholderText } from './placeholder.mjs';

/**
 * 简介的保全。
 *
 * 收藏列表接口几乎不返回 description（实测前 100 条只有 3 条非空，还都是失效
 * 作品的占位符），真正的简介是按需从作品详情接口抓的。全量同步会用列表的新记录
 * 整条替换旧记录，如果不把旧简介带过去，用户点开看过、已经落盘的简介就会被抹掉。
 *
 * 只补空值：列表接口偶尔给了非空简介时仍然以它为准。
 */
function keepDescription(incoming, previous) {
  if (!previous?.description) return incoming;
  if (incoming.description) return incoming;
  return { ...incoming, description: previous.description };
}

/**
 * 译文同样是「本地算不出来的作品数据」。
 *
 * 全量同步会用列表接口的新记录整条替换旧记录，而列表接口从不给译文 ——
 * 不在这里捞一把，每同步一次就得把所有翻译重新花钱买一遍。
 * 原文变了也不清空：旧的至少能看，界面上会按 trans_hash 提示「建议重翻」。
 */
function keepTranslations(incoming, previous) {
  if (!previous) return incoming;
  const fields = ['title_trans', 'desc_trans', 'trans_hash', 'trans_at', 'trans_model'];
  let out = incoming;
  for (const field of fields) {
    if (out[field] !== undefined && out[field] !== '') continue;
    if (previous[field] === undefined || previous[field] === '') continue;
    if (out === incoming) out = { ...incoming };
    out[field] = previous[field];
  }
  return out;
}

/**
 * 失效作品的元数据保全。
 *
 * 作品被删之后，收藏接口会把整条记录的文本字段换成一套占位值
 * （`-----` / `1970-01-01` / 100×100 / 1 页）。本地以前存过的真实标题、简介、
 * 收藏标签是仅剩的东西，不能被这轮同步抹掉 —— 所以拿旧记录把占位字段补回来。
 *
 * 只对 `status: 'unavailable'` 的记录生效；正常作品照旧以服务端为准。
 */
export function keepPreviousMeta(incoming, previous) {
  const carried = keepTranslations(keepDescription(incoming, previous), previous);
  if (!previous || carried.status !== 'unavailable') return carried;

  const out = { ...carried };

  for (const key of ['title', 'description', 'author', 'tags']) {
    if (isPlaceholderText(out[key]) && !isPlaceholderText(previous[key])) out[key] = previous[key];
  }

  if (String(out.author_id ?? '') === '0' && String(previous.author_id ?? '') !== '0') {
    out.author_id = previous.author_id;
  }

  if (isPlaceholderPublished(out.published) && !isPlaceholderPublished(previous.published)) {
    out.published = previous.published;
  }

  // 占位的尺寸固定是 100×100、页数固定是 1，别拿它覆盖本地记过的真实值
  if (Number(out.width) === 100 && Number(out.height) === 100) {
    if (Number(previous.width) > 100 || Number(previous.height) > 100) {
      out.width = previous.width;
      out.height = previous.height;
    }
  }
  if (Number(out.pages) <= 1 && Number(previous.pages) > 1) out.pages = previous.pages;

  // 失效之后接口常常不再返回收藏标签，本地那份是唯一的记录
  if ((out.bookmark_tags ?? []).length === 0 && (previous.bookmark_tags ?? []).length > 0) {
    out.bookmark_tags = previous.bookmark_tags;
  }

  return out;
}

/** 全量模式下判定「结果可疑」的阈值：未在服务端出现的记录占比超过它就中止。 */
const SHRINK_GUARD_RATIO = 0.5;
const SHRINK_GUARD_MIN_COUNT = 10;

/**
 * 判断「本地这些 bid 可不可信」的口径。
 *
 * 早先想用数值大小判（小于 1e9 当迁移期的伪值），实测行不通：插画的收藏 id 在 2.5e9–4.0e10，
 * 小说的却从 6.8e8 到 3.7e9 —— 两套 id 空间量级差一截，还互相交叠，任何阈值都会把一侧判错。
 *
 * 所以改成看**来源账本的水位**：水位只在这条通道真的追平过之后才有值，
 * 而在那之前所有行的 bid 才可能还是 seq 伪值。水位建立了 = 可信，没建立 = 保守处理
 * （只补 bid，不把「id 变了」当重新收藏，免得把本地收藏标签冲掉）。
 */

export class SyncAbort extends Error {
  constructor(message) {
    super(message);
    this.name = 'SyncAbort';
  }
}

function formatDuration(ms) {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m${String(seconds).padStart(2, '0')}s`;
}

/**
 * 拉取一类收藏并合并到内存记录里。
 *
 * @param {object} client PixivClient
 * @param {object} options
 * @param {object[]} options.records 这个通道在内存里的记录数组（就地读取当前值）
 * @param {(records: object[], meta: object) => void} [options.commit] 合并结果写回内存并标脏
 */
export async function syncKind(client, options) {
  const {
    kind,
    visibility = 'public',
    records,
    commit,
    limit,
    full = false,
    dryRun = false,
    maxPages = 0,
    // 来源账本里记下的「本地已确认覆盖到的最新收藏 id」。0 / 缺省 = 还不知道，退回旧判据。
    priorMaxBid = 0,
    onProgress,
    label,
  } = options;

  // 内存里的那份就是当前值，不用再读文件。同步要跑几分钟，期间你手动改的记录
  // 改的是同一批对象，不会被「开始时的快照」盖回去。
  const existing = Array.isArray(records) ? records : [];
  const knownIds = new Set(existing.map((r) => String(r.pid)));
  const existingById = new Map(existing.map((r) => [String(r.pid), r]));

  // 本地「已经确认覆盖到哪一条」—— 来自来源账本（source_meta.max_bid），不是从当前记录里现算。
  //
  // 现算会把「上次被 --max-pages 截断时抓到的那几条新收藏」也算进去，等于同步自己把水位
  // 抬高了：下一轮一翻第 1 页就看到比它小的 bid，立刻判追平，剩下的一大截永远补不上。
  // 所以只有真的追平（翻到末尾 / bid 回落 / 连续两页已知）的那一次才推进它。
  //
  // 按通道各算各的：bid 是全站共用的 id 空间，四条通道的数字混在一个区间里，
  // 拿全局最大值来判会让落后那条通道当场「追平」。priorMaxBid 由调用方按来源传入。
  const trustedMaxBid = Number(priorMaxBid) > 0 ? Number(priorMaxBid) : 0;

  // 旧数据迁移保护：没有 id（收藏序号）就建立不起收藏顺序，增量会写出乱序文件。
  const missingSeq = existing.filter((r) => !(Number(r.id) > 0)).length;
  if (missingSeq > 0 && !full) {
    throw new SyncAbort(
      `${label}：本地有 ${missingSeq} 条记录还没有 id（收藏顺序号），属于旧版本数据。` +
        `请在查看器里跑一次「全量同步」完成迁移，之后再回到增量模式。`,
    );
  }

  const fetched = [];
  const fetchedIds = new Set();

  let total = 0;
  let offset = 0;
  let page = 0;
  let consecutiveKnownPages = 0;
  let stoppedReason = '';
  let complete = false;
  let maxBidSeen = 0;
  const startedAt = Date.now();

  for (;;) {
    if (maxPages > 0 && page >= maxPages) {
      stoppedReason = `达到本次页数上限 (${maxPages})`;
      break;
    }

    const { total: serverTotal, items } = await client.fetchBookmarkPage(kind, offset, {
      limit,
      visibility,
    });

    if (!Number.isSafeInteger(serverTotal) || serverTotal < 0 || !Array.isArray(items) ||
        (page && serverTotal !== total) || offset + items.length > serverTotal) {
      throw new SyncAbort(`${label}：分页总数异常或发生变化，请重新同步`);
    }
    if (page === 0) total = serverTotal;

    page += 1;

    if (items.length === 0) {
      if (offset !== total) throw new SyncAbort(`${label}：提前返回空页，保留原列表`);
      complete = true;
      stoppedReason = '服务端返回空页';
      break;
    }

    let newInPage = 0;
    let pageMinBid = 0;
    for (const { item, bookmark } of items) {
      const record =
        kind === 'novel'
          ? normalizeNovel(item, bookmark)
          : normalizeIllust(item, bookmark);
      if (!record) continue;

      const bid = Number(record.bid);
      if (Number.isFinite(bid) && bid > 0) {
        pageMinBid = pageMinBid === 0 ? bid : Math.min(pageMinBid, bid);
        if (bid > maxBidSeen) maxBidSeen = bid;
      }

      const pid = record.pid;
      if (fetchedIds.has(pid)) continue;
      fetchedIds.add(pid);

      if (!knownIds.has(pid)) newInPage += 1;
      fetched.push(record);
    }

    const allKnownInPage = newInPage === 0;
    consecutiveKnownPages = allKnownInPage ? consecutiveKnownPages + 1 : 0;

    if (onProgress) {
      await onProgress({
        label,
        page,
        offset,
        fetchedSoFar: fetched.length,
        serverTotal: total,
        newInPage,
        elapsedMs: Date.now() - startedAt,
        limit,
      });
    }

    offset += items.length;

    if (offset >= total) {
      complete = true;
      stoppedReason = '已翻到列表末尾';
      break;
    }

    // 追平判断，两个判据按「账本里有没有可信位置」二选一：
    //
    //   有：本页最小 bid 回落到这个位置以内 —— 硬判据。它只会在真的追平时前进，
    //      所以「上次被截断」这件事不会污染它：那一轮水位没动，这一轮自然继续往深翻。
    //      bid 随收藏时间单调，翻到它以下就说明后面全是旧账，不必等「连续两页全已知」。
    //
    //   没有（新库 / 刚迁移完）：退回原来的「连续两页全已知 + 覆盖率 ≥90%」启发式。
    //      等第一次真的追平，账本就有了位置，之后都走硬判据。
    const coverage = total > 0 ? existing.length / total : 1;
    const bidFellBack = trustedMaxBid > 0 && pageMinBid > 0 && pageMinBid <= trustedMaxBid;
    if (!full && bidFellBack) {
      stoppedReason = '已翻到本地已有区间（收藏 id 回落）';
      break;
    }
    if (!full && trustedMaxBid === 0 && consecutiveKnownPages >= 2 && coverage >= 0.9) {
      stoppedReason = '连续两页均为已知收藏，判定已追平';
      break;
    }
  }

  // ---- 收藏顺序键 ----
  //
  // 以前这里是同步层自己发号（从数组末尾往前，让最早的收藏拿到最小号）。现在不需要了：
  // 直接用 pixiv 的 bid —— 它本身就是「越大越新」，一次给定、永远稳定，
  // 而且公开与私密两个列表共用同一个 id 空间，跨列表也能比先后。
  //
  // 拿不到 bid 的极少数情况（接口没给 bookmarkData）就沿用本地旧值；本地也没有就留空。
  // 留空在排序里会垫到最前，比编一个假号更不容易误导。
  if ((full && !complete) || (complete && fetchedIds.size !== total)) {
    throw new SyncAbort(`${label}：分页不完整，保留原列表和水位`);
  }
  const recollected = [];
  for (const record of fetched) {
    const previous = existingById.get(String(record.pid));
    if (!(Number(record.bid) > 0) && Number(previous?.bid) > 0) {
      record.bid = Number(previous.bid);
      if (previous.pending_bid) record.pending_bid = true;
    }
    if (Number(record.bid) > 0) record.id = Number(record.bid);
    if (!previous) continue;
    if (previous.last_viewed != null) record.last_viewed = previous.last_viewed;
    const renewed = previous.removed === 'yes' ||
      (!previous.pending_bid && trustedMaxBid > 0 && Number(previous.bid) > 0 && Number(record.bid) > 0 &&
        Number(previous.bid) !== Number(record.bid));
    if (renewed) recollected.push(record.pid);
    else if (previous.bookmark_tags !== undefined) record.bookmark_tags = previous.bookmark_tags;
  }

  // ---- 合并 ----
  let merged;
  const kept = [];

  if (full) {
    // 全量：以服务端为准，但**不删除**本地记录 —— 服务端没出现的只打 removed 标记，
    // 内容原样留在文件里，改动就是多出一行 `removed: yes`。
    for (const record of existing) {
      if (fetchedIds.has(String(record.pid))) continue;
      kept.push(record.removed ? record : { ...record, removed: 'yes' });
    }
    const renewed = new Set(recollected);
    merged = [...fetched.map((record) => {
      const fresh = keepPreviousMeta(record, existingById.get(String(record.pid)));
      if (renewed.has(record.pid)) delete fresh.bookmark_tags;
      return fresh;
    }), ...kept];
  } else {
    // 增量：只追加新记录，已有记录原样保留（增量只翻头部几页，没有完整更新视野，
    // 而且接口返回的 tags 顺序并不稳定，拿它覆盖旧值只会制造假 diff）。
    //
    // 例外一：重新收藏。本地标了 removed 又重新出现，或者**同一件作品的 bid 变了** ——
    //   bid 属于收藏记录本身，取消后再收藏会拿到一个新值，这是「它确实被重新收了一次」
    //   最直接的证据，不必再靠 removed 标记撞运气。
    //   前提是本地 bid 可信（水位已建立），否则迁移期的 seq 伪值会让每条都看着像重收藏。
    // 例外二：过渡期补值。bid 还不可信时只把 bid 补成真实值，其余字段一律不动，
    //   免得把 tags 顺序之类的噪声（甚至本地收藏标签）写丢。
    const revived = new Set(recollected.map(String));
    const received = new Map(fetched.map((r) => [String(r.pid), r]));
    merged = existing.filter((r) => !revived.has(String(r.pid))).map((r) => {
      const fresh = received.get(String(r.pid));
      const bid = Number(fresh?.bid);
      if (!bid || fresh.pending_bid || (!r.pending_bid && (trustedMaxBid || bid === Number(r.bid)))) return r;
      const confirmed = { ...r, bid, id: bid };
      delete confirmed.pending_bid;
      return confirmed;
    });
    for (const record of fetched) {
      const previous = existingById.get(String(record.pid));
      if (!previous || revived.has(String(record.pid))) {
        merged.push(keepPreviousMeta(record, previous));
      }
    }
  }

  // ---- 安全阀：结果异常缩水时拒绝写入 ----
  if (full && existing.length >= SHRINK_GUARD_MIN_COUNT) {
    const vanished = kept.filter((r) => !existingById.get(String(r.pid))?.removed).length;
    if (vanished > existing.length * SHRINK_GUARD_RATIO) {
      throw new SyncAbort(
        `${label}：本次有 ${vanished} 条记录没在服务端出现（本地共 ${existing.length} 条），` +
          `比例过高，已中止且未修改文件 —— 通常是 cookie 失效导致接口返回空列表，请检查后重试。`,
      );
    }
  }

  const diff = diffRecords(existing, merged);

  // ---- 总账核对 ----
  //
  // 增量判「追平」现在靠 bid 回落，但可见性搬移仍是个盲区：公开↔私密切换**不改 bid**
  // （2026-12 实测确认），作品只是换了个列表，位置还按原来的先后待在中间，
  // 增量只翻头部永远够不到它 —— 而覆盖率又够高，于是每次都判追平，这条就再也补不上。
  // 所以追平之后核一次账：差得太多就提示跑全量。抓不到零星几条，但能抓住大洞。
  const caughtUp =
    complete ||
    stoppedReason === '已翻到列表末尾' ||
    stoppedReason === '连续两页均为已知收藏，判定已追平' ||
    stoppedReason === '已翻到本地已有区间（收藏 id 回落）';
  const activeAfter = merged.filter((record) => !record.removed).length;
  const gap = total > 0 ? total - activeAfter : 0;
  const warning =
    !full && caughtUp && gap > Math.max(30, total * 0.01)
      ? `本地 ${activeAfter} 条、服务端 ${total} 条，差 ${gap} 条。` +
        `可能有收藏改了可见性（私密↔公开）—— 增量翻不到它们。建议跑一次全量。`
      : '';

  // 「已移除」单独统计；把只含 removed 变化的条目从 changed 里剔除，避免数字虚高。
  const newlyRemoved = kept.filter((r) => !existingById.get(String(r.pid))?.removed);
  const changed = diff.changed.filter((item) => item.fields.some((f) => f.key !== 'removed'));

  const meta = {
    // 和 _meta.kind 同一个字段名：内存层直接拿这份覆盖文件头
    kind: `${kind === 'novel' ? '小说' : '插画/漫画'}（${visibility === 'private' ? '私密' : '公开'}）`,
    lastSync: new Date().toISOString().replace('T', ' ').slice(0, 19),
    sourceTotal: total || undefined,
    // 水位只在真的追平时前进。被截断 / 中途停止的那一轮原样返回旧值（可能是 undefined），
    // 下一轮仍从老位置继续往深翻 —— 这是「自己抬高水位」那个坑的解药。
    maxBid: (caughtUp ? Math.max(trustedMaxBid, maxBidSeen) : trustedMaxBid) || undefined,
  };

  if (!dryRun) {
    // 交给内存层：合并结果替换这个通道的记录，标脏之后由定时器落盘。
    // 这里不需要锁 —— 没有「读文件 → 改 → 写回」这段，就不会有谁盖掉谁的问题。
    if (commit) await commit(merged, meta);
  }

  return {
    kind,
    visibility,
    label,
    total,
    pages: page,
    fetchedCount: fetched.length,
    localBefore: existing.length,
    localAfter: merged.length,
    unavailableCount: merged.filter((r) => r.status === 'unavailable').length,
    removedCount: merged.filter((r) => r.removed).length,
    added: diff.added,
    recollected,
    removed: newlyRemoved,
    changed,
    stoppedReason,
    // 这次同步之后账本里的水位（没追平时与进来时相同）
    maxBid: meta.maxBid,
    // 本地和服务端对不上账时的提示（只在增量追平后算），调用方负责显示
    warning,
    elapsedMs: Date.now() - startedAt,
  };
}

export function formatDurationMs(ms) {
  return formatDuration(ms);
}
