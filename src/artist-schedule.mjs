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
 * 作者多久查一次新作品 —— 按评分分档（2026-12-01 用户定稿）。
 *
 *   9~10 → 3 天   7~8 → 7 天   5~6 → 14 天
 *   未评分 → 14 天             3~4 → 30 天   1~2 → 90 天
 *
 * 评分是**跨账号取最高**再算周期的：切账号不该让查的频率跟着抖。
 * 到点还要再做一次随机抖动，否则几百个作者会在同一分钟一起出门。
 */

/** 评分下限 → 天数。从高到低匹配，第一个命中的就是。 */
const PERIODS = [
  { min: 9, days: 3 },
  { min: 7, days: 7 },
  { min: 5, days: 14 },
  { min: 3, days: 30 },
  { min: 1, days: 90 },
];

const UNRATED_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

/** 评分对应的天数。0 / 空 / 非法值都按「未评分」算。 */
export function periodDays(score) {
  const value = Number(score) || 0;
  for (const item of PERIODS) {
    if (value >= item.min) return item.days;
  }
  return UNRATED_DAYS;
}

/**
 * 下一次该查的时间（ISO 字符串）。
 *
 * 抖动取 0.85~1.15 倍：既能错开同一批作者，也不会把「3 天」抖成「5 天」。
 * `random` 可注入，方便自测断言范围。
 */
export function nextCheckAt(score, { now = Date.now(), random = Math.random } = {}) {
  const period = periodDays(score) * DAY;
  const jitter = 0.85 + random() * 0.3;
  return new Date(now + Math.round(period * jitter)).toISOString();
}

/**
 * 到期的作者，最早的排前面。
 *
 * 只看 `next_check_at`：它由评分周期 + 抖动算出，抓完一轮会重算。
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
