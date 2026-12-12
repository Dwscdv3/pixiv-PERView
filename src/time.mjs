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
 * 发布时间的换算。
 *
 * 库里和内存里统一用 **UTC 毫秒**（和 trans_at / viewed_at / share_log.at 一个口径），
 * 只有对外下发（`decorate` 给前端、Telegram 文案）才格式化成 pixiv 的字符串。
 *
 * 为什么要现算而不是存字符串：原来每行是 25 字符的 `2022-07-26T02:36:01+09:00`，
 * 62 万行就是 15.5 MB；换成整数是 6 MB。更要紧的是口径统一 —— 之前一半时间字段是
 * 整数、一半是字符串，排序和比较得各自小心。
 *
 * 时区固定 **+09:00**：pixiv 的发布时间就是日本时间。用 UTC 格式化回去会让
 * 00:00–08:59 发布的作品显示成前一天，所以 `publishedIsoOf` 里显式加 9 小时再截。
 *
 * 转换是无损的：全表 622,324 行逐一验证过「ISO → 毫秒 → ISO」与原串完全相等
 * （原始串一律 25 字符、无毫秒、固定 +09:00）。
 */

/**
 * pixiv 对「作品已删除 / 不可见」的发布日期占位：`1970-01-01T00:00:00+09:00`。
 * 换成毫秒是 **-32400000**（负数），所以排序时自然沉到末尾，不用额外特判。
 */
export const PUBLISHED_PLACEHOLDER_MS = Date.parse('1970-01-01T00:00:00+09:00');

/**
 * 任意形态的发布时间 → UTC 毫秒。
 *
 * 接受：毫秒数字（原样）、ISO 字符串（`+09:00` / `Z` / 带毫秒都行）、空值。
 * 空值或解析不了返回 `undefined`，调用方据此判断「没有日期」。
 */
export function publishedMsOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : undefined;
}

/** UTC 毫秒 → pixiv 口径的 ISO 串（固定 +09:00、不带毫秒）。没有日期返回 ''。 */
export function publishedIsoOf(value) {
  const ms = publishedMsOf(value);
  if (ms === undefined) return '';
  return `${new Date(ms + 9 * 3600_000).toISOString().slice(0, 19)}+09:00`;
}

/**
 * 是不是「失效作品」的占位发布日期。
 *
 * 同步时用它判断：pixiv 把已删作品的 published 换成 1970 占位，不能拿它覆盖
 * 本地存着的真实发布日期（见 sync.mjs 的 keepPreviousMeta）。
 */
export function isPlaceholderPublished(value) {
  return publishedMsOf(value) === PUBLISHED_PLACEHOLDER_MS;
}
