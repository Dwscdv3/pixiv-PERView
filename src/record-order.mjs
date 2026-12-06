/**
 * 作品列表排序。从 server/server.mjs 抽出来，好让 selftest 直接覆盖。
 *
 * 四档固定顺序 + 一档随机：
 *   asc    最早收藏在前（按收藏序号 id 升序）
 *   desc   最新收藏在前（id 降序）
 *   pubAsc 发布日期从旧到新（库里 published 是 ISO 字符串，统一 +09:00，字典序即时间序）
 *   pubDesc 发布日期从新到旧 —— 也是「无筛选视图」下按收藏顺序被禁用时的回退档
 *   recent 最近浏览在前（last_viewed 毫秒时间戳降序）；**没看过的直接剔除**，
 *          这一档只列出点开过的作品
 *   random 带种子的洗牌，同一个种子每页顺序一致，翻页才不会重复/漏项
 */

/** 确定性 PRNG。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(list, seed) {
  const rand = mulberry32(seed);
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 缺发布日期的排末尾（两个方向都如此），其余按字符串比较。 */
function comparePublished(a, b, direction) {
  const av = a.published ? String(a.published) : '';
  const bv = b.published ? String(b.published) : '';
  if (!av && !bv) return 0;
  if (!av) return 1;
  if (!bv) return -1;
  if (av === bv) {
    // 同一时刻的作品按 pid 兜底，保证分页之间顺序稳定（否则不同页取到的是不同切片）
    return Number(a.pid) - Number(b.pid);
  }
  return av < bv ? -direction : direction;
}

export function orderRecords(list, sort, seed = 1) {
  if (sort === 'random') return seededShuffle(list, seed);
  if (sort === 'pubAsc') return list.slice().sort((a, b) => comparePublished(a, b, 1));
  if (sort === 'pubDesc') return list.slice().sort((a, b) => comparePublished(a, b, -1));
  if (sort === 'recent') {
    return list
      .filter((record) => Number(record.last_viewed) > 0)
      .sort((a, b) => Number(b.last_viewed) - Number(a.last_viewed) || Number(b.pid) - Number(a.pid));
  }
  if (sort === 'desc') return list.slice().sort((a, b) => Number(b.id) - Number(a.id));
  return list.slice().sort((a, b) => Number(a.id) - Number(b.id));
}
