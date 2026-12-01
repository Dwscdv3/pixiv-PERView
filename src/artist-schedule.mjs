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
