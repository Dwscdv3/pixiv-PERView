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
 * 作者多久查一次新作品（2026-12-04 用户定稿）。
 *
 * 先看这位作者在库里作品的发布时间，用相邻作品的间隔估计一个指数分布，
 * 再把「下一件作品何时出现」的 95% 分位作为下次检查时间：
 *
 *   · 样本取最近 25 件作品（最多 24 个间隔）；中位数比均值更抗偶尔的停更；
 *   · 指数分布下 q95 = λ⁻¹·ln20，取 λ = ln2 / 中位间隔，即 4.32 × 中位间隔；
 *   · 起算点是这位作者**最新一件作品的发布时间**，不是上次抓取的时间；
 *   · 评分 ≤ 7 的作者再乘 1.5^(8−score) —— 分越低查得越少，8 分正好是 1 倍；
 *     **未评分按 5 分算**（2026-12-07 改）：没打分当兴趣不大，系数 1.5³ = 3.375；
 *   · 比一天还频繁的作者不按小时排：周期夹到 1 天，并在 1～1.5 天之间随机；
 *   · 其余作者到点再做一次小抖动（±5%），否则几百个作者会在同一分钟一起出门；
 *   · 95% 分位已经过去（作者比预期还慢）时不从旧起点补算，而是**从当前时间起
 *     重排一个完整周期**（2026-12-09 用户定）。查完发现没新作品就跳到下一个
 *     计划点，不要按「逾期一小段」原地重排 —— 那样 5 分钟后的下一轮扫描会
 *     立刻又把它挑中，一直空转。
 *
 * 作品太少（少于 4 件可解析的）时不估计分布，退回旧的分档表（periodDays），
 * 起算点仍然用最新作品时间。那张表本身已经按评分拉开差距，不再叠加惩罚；
 * 未评分在表里也是 5 分那一档（14 天），两边口径一致。
 *
 * 评分是**跨账号取最高**再算周期的：切账号不该让查的频率跟着抖。
 */

/** 评分下限 → 天数。从高到低匹配，第一个命中的就是。只在样本不足时兜底。 */
const PERIODS = [
  { min: 9, days: 3 },
  { min: 7, days: 7 },
  { min: 5, days: 14 },
  { min: 3, days: 30 },
  { min: 1, days: 90 },
];

// 未评分归一成 5 分后必然命中 PERIODS 的 min:5 档（也是 14 天），这里只是防御性兜底
const UNRATED_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

/** 最近多少件作品参与估计：25 件 → 最多 24 个间隔。 */
const RECENT_WORKS = 25;
/** 少于这么多个间隔就不估计，改用分档表。 */
const MIN_GAPS = 3;
/** 指数分布 95% 分位 = 中位间隔 × ln20 / ln2（≈ 4.32）。 */
const Q95_FACTOR = Math.log(20) / Math.LN2;
/** 低分惩罚的底数：1.5^(8−score)。 */
const PENALTY_BASE = 1.5;
/** 抖动幅度（±5%）：只用于错开同批作者，不挪动 95% 分位本身。 */
const JITTER = 0.05;
/** 高频作者的随机延长：周期夹到 1 天后，在 1～1.5 天之间取。 */
const CLAMP_SPREAD = 0.5;
/** 同一位作者两次自动检查至少隔一天；也 clamp 掉比一天更短的周期。 */
const MIN_INTERVAL_MS = DAY;
/** 更早的 published 是失效作品的 1970 占位，不能当真实发布时间。 */
const EARLIEST_MS = Date.parse('2000-01-01T00:00:00.000Z');

/** 未评分当作 5 分算：没打分 = 兴趣不大，但不像低分那样一罚到底。 */
export const UNRATED_AS_SCORE = 5;

/**
 * 算周期时用的评分：未评分 / 0 / 非法值统一按 UNRATED_AS_SCORE 处理。
 *
 * 归一化只在算排期的地方做，**不要塞进 scorePenalty()** —— 那个是
 * 「评分 → 惩罚系数」的纯函数，未评分在它那里仍然是「不罚」，自测直接断言它。
 */
export function effectiveScore(score) {
  const value = Number(score);
  return Number.isFinite(value) && value > 0 ? value : UNRATED_AS_SCORE;
}

/** 评分对应的天数。0 / 空 / 非法值都按「未评分」算（即 5 分那一档，14 天）。 */
export function periodDays(score) {
  const value = effectiveScore(score);
  for (const item of PERIODS) {
    if (value >= item.min) return item.days;
  }
  return UNRATED_DAYS;
}

/**
 * 低分惩罚系数：8 分及以上、未评分都不罚；7 分起进入惩罚区间。
 *
 * 系数是 1.5^(8 − score)：7 分 1.5 倍、6 分 2.25 倍、4 分约 5.1 倍、1 分约 17.1 倍。
 * 0 分表示「未评分」（评分 0 会被删掉），单独按 1 处理。
 *
 * 这里的「未评分不罚」是纯函数语义；排期里未评分会先被 effectiveScore()
 * 归一成 5 分再传进来，所以实际系数是 3.375。改口径时改 effectiveScore()。
 */
export function scorePenalty(score) {
  const value = Number(score);
  if (!Number.isFinite(value) || value <= 0 || value > 7) return 1;
  return Math.pow(PENALTY_BASE, 8 - value);
}

/** 把 ISO 发布时间整理成升序去重的时间戳（毫秒）；无效值和 1970 占位丢掉。 */
function publishTimes(published) {
  const times = [];
  for (const value of published ?? []) {
    if (value === null || value === undefined || value === '') continue;
    const at = typeof value === 'number' ? value : Date.parse(String(value));
    if (!Number.isFinite(at) || at < EARLIEST_MS) continue;
    times.push(at);
  }
  times.sort((a, b) => a - b);
  return times.filter((at, i) => i === 0 || at !== times[i - 1]);
}

/**
 * 结算一位作者的下次检查时间。
 *
 * 纯函数：发布时间、评分、当前时间、随机源都由调用方给，方便自测。
 * 返回里带上估算用的中间量（间隔天数、样本数、惩罚系数、起算点），
 * 排查「怎么排到这么久之后」时不用再猜。
 */
export function nextCheckSchedule({
  published = [],
  score = null,
  now = Date.now(),
  random = Math.random,
} = {}) {
  const times = publishTimes(published);
  const latest = times.length > 0 ? times[times.length - 1] : 0;
  // 未评分按 5 分算：主路径与兜底表用同一个分数，口径不分叉
  const scoreUsed = effectiveScore(score);

  const gaps = [];
  for (let i = 1; i < times.length; i += 1) gaps.push(times[i] - times[i - 1]);
  const recent = gaps.slice(-(RECENT_WORKS - 1));

  let intervalMs;
  let penalty;
  let samples = 0;
  let fallback = true;

  if (recent.length >= MIN_GAPS) {
    const sorted = [...recent].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    penalty = scorePenalty(scoreUsed);
    intervalMs = median * Q95_FACTOR * penalty;
    samples = recent.length;
    fallback = false;
  } else {
    penalty = 1;
    intervalMs = periodDays(scoreUsed) * DAY;
  }

  // 更新比一天还频繁的作者不按小时排：周期夹到 1 天，再随机延长 0～0.5 天，
  // 免得一批高频作者每天同一分钟一起出门。
  const tooFrequent = intervalMs < MIN_INTERVAL_MS;
  intervalMs = Math.max(intervalMs, MIN_INTERVAL_MS);
  if (tooFrequent) intervalMs = MIN_INTERVAL_MS * (1 + random() * CLAMP_SPREAD);

  const anchor = latest || now;
  const jitter = 1 - JITTER + random() * JITTER * 2;
  // 一个周期至少一天：高频作者的周期已经被上面夹过，这里再兜一次底
  const period = Math.max(intervalMs * jitter, MIN_INTERVAL_MS);
  const target = anchor + period;

  // 目标点已经过去 = 这位作者比 95% 分位还慢，这一轮查完多半没有新作品。
  // 这时**从当前时间起重排一个完整周期**，不往旧起点上补算：
  // 补算出来的时间仍在过去，下一轮 5 分钟扫描会立刻又挑中它，一直空转。
  const at = target > now ? target : now + period;

  return {
    next: new Date(at).toISOString(),
    intervalDays: intervalMs / DAY,
    anchor: new Date(anchor).toISOString(),
    penalty,
    samples,
    fallback,
    // 实际参与计算的评分（未评分已归一成 5），排查「怎么排这么远」时看这个
    scoreUsed,
  };
}

/**
 * 到期的作者，最早的排前面。
 *
 * 只看 `next_check_at`：它由作品发布节奏（或分档表）+ 抖动算出，抓完一轮会重算。
 *   · `last_sync` 为空的跳过 —— 那表示从没完整抓过，首次是整份全量，
 *     该由用户在抓取对话框里决定，不该在后台悄悄跑起来；
 *   · `next_check_at` 为空 / 不是合法时间也跳过（没有排期就没有「到期」）。
 *
 * 传 `state.artists.values()` 进来就能用；抽成纯函数是为了自测能断言顺序与过滤。
 */
export function dueArtists(artists, { now = Date.now() } = {}) {
  const due = [];
  for (const artist of artists ?? []) {
    const id = String(artist?.artist_id ?? '');
    if (!id || id === '0') continue;
    if (!artist.last_sync) continue;
    const at = Date.parse(artist.next_check_at ?? '');
    if (!Number.isFinite(at) || at > now) continue;
    due.push({ id, at });
  }
  return due.sort((a, b) => a.at - b.at);
}
