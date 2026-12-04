/**
 * 抓一个作者的全部作品。
 *
 * 和「抓收藏」的关键区别：**作者是原子单位**。一个作者的作品要么整份写进库，
 * 要么一条都不写 —— 中途停止、网络出错、被限流，这一位已抓到的部分全部丢弃。
 * 这样库里永远不会出现「这个作者只抓到一半」的状态，下次重抓时不必猜哪条是旧账。
 *
 * 但「丢弃」不意味着「白干」：游标就是 last_sync（完成后才写）。没写成就还是空，
 * 下次照样从头全量 —— 这是用户要的「断点续抓，粒度到作者」。
 */

// profile/{illusts,novels} 的 ids[] 一次最多认 100 个（2026-12-03 实测：
// 100 原样返回，101 起直接 400「不正确的请求」，不是静默截断）。
const BATCH_SIZE = 100;

export class ArtistFetchStop extends Error {
  constructor() {
    super('已按请求停止');
    this.name = 'ArtistFetchStop';
  }
}

/**
 * 这次该走全量还是增量。
 *
 * - 用户明确点「全量」→ 全量，不管以前抓过没有；
 * - 否则看 last_sync：为空说明从来没完整抓过，这时候「增量」无从谈起，按全量做；
 *   有值才真的增量（只抓库里还没有的作品）。
 *
 * 所以界面上其实只有两个按钮，没有第三种「自动」—— 自动就是这里的默认分支。
 */
export function resolveMode(requested, lastSync) {
  if (requested === 'full') return 'full';
  return lastSync ? 'incremental' : 'full';
}

/**
 * 跳过判断：最后抓取时间距今不足 skipHours 小时就跳过。
 *
 * `skipHours <= 0` 表示不跳过。`lastSync` 为空（没抓过）永远不跳过 ——
 * 否则「跳过 24 小时内抓过的」会把从没抓过的作者也一起跳掉，正好反了。
 */
export function shouldSkipArtist(lastSync, skipHours, now = Date.now()) {
  if (!(skipHours > 0) || !lastSync) return false;
  const at = Date.parse(lastSync);
  if (!Number.isFinite(at)) return false; // 时间写得认不出来就当没抓过
  return now - at < skipHours * 3600 * 1000;
}

/** 把三个列表按「还没有的作品」筛一遍。增量用。 */
export function pickPendingIds(ids, knownPids) {
  const known = knownPids instanceof Set ? knownPids : new Set(knownPids ?? []);
  return {
    illust: ids.illust.filter((id) => !known.has(id)),
    manga: ids.manga.filter((id) => !known.has(id)),
    novel: ids.novel.filter((id) => !known.has(id)),
  };
}

function countIds(ids) {
  return ids.illust.length + ids.manga.length + ids.novel.length;
}

/**
 * 抓取并归一化。
 *
 * @param client      PixivClient
 * @param artistId    作者 uid
 * @param mode        'full' | 'incremental'
 * @param knownPids   增量时已知的作品号（Set）
 * @param normalize   由调用方注入 (raw, kind, firstSeen) → 记录，避免这里依赖具体字段映射
 * @param onProgress  每批完成时回调 { done, total, got }
 * @param shouldStop  返回 true 时抛 ArtistFetchStop，调用方据此丢弃
 * @returns {Promise<{ records: object[], mode, total, skippedKnown }>}
 */
export async function fetchArtistWorks(client, options) {
  const {
    artistId,
    mode = 'full',
    knownPids = new Set(),
    normalize,
    firstSeen = '',
    onProgress,
    shouldStop,
  } = options;

  const all = await client.fetchUserWorkIds(artistId);
  const targets = mode === 'incremental' ? pickPendingIds(all, knownPids) : all;
  const total = countIds(targets);
  const skippedKnown = countIds(all) - total;

  const records = [];
  const seen = new Set();
  let done = 0;

  const kinds = [
    { kind: 'illust', ids: targets.illust },
    { kind: 'manga', ids: targets.manga },
    { kind: 'novel', ids: targets.novel },
  ];

  for (const { kind, ids } of kinds) {
    for (let start = 0; start < ids.length; start += BATCH_SIZE) {
      if (shouldStop?.()) throw new ArtistFetchStop();

      const slice = ids.slice(start, start + BATCH_SIZE);
      const details = await client.fetchUserWorkDetails(artistId, kind, slice);
      for (const raw of details) {
        const record = normalize(raw, kind, firstSeen);
        if (!record || seen.has(record.pid)) continue;
        seen.add(record.pid);
        records.push(record);
      }

      done += slice.length;
      await onProgress?.({ done, total, got: records.length });
    }
  }

  // 接口说有这么多个 ID，但详情一个都没回来：多半是被限流或返回了空壳。
  // 这时候「提交」等于把这个作者标成抓完了，下次不会再重抓 —— 宁可当失败。
  if (total > 0 && records.length === 0) {
    throw new Error(`取到 ${total} 个作品号，但详情一条都没拿到（可能被限流）`);
  }

  return { records, mode, total, skippedKnown };
}
