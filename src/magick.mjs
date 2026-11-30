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
 * ImageMagick 的 `-monitor` 进度解析。
 *
 * 一直以为 AVIF 编码没有进度可看（libheif / libavif 都没暴露回调），
 * 实测 magick 7.1.1 加 `-monitor` 是会打的，stderr 上一个扫描行一条：
 *
 *   Save/Image/.cache/imgtest[nested.avif]: 600 of 1200, 50% complete
 *   save image[o.avif]: 600 of 1200, 50% complete
 *
 * 前缀里的「Save/Image/目录」会随路径变（分隔符也怪），**只认冒号后面那段**：
 * 「当前行 / 总行数」就是比例，末尾的百分比是四舍五入的，行数更细。
 * 代价约 1%（2600px 的图 ~90KB stderr，耗时在噪声范围内），值得。
 */

const LINE = /(\d+) of (\d+), (\d+)% complete/g;

/**
 * 从一段 stderr 里取出最后一个进度点，没有就返回 null。
 *
 * 一次 data 事件里可能挤着好几条（用 \r 覆盖刷新的），所以要取最后一个。
 */
export function lastMagickProgress(text) {
  if (!text || !text.includes('% complete')) return null;

  let match;
  let last = null;
  LINE.lastIndex = 0;
  while ((match = LINE.exec(text))) last = match;
  if (!last) return null;

  const done = Number(last[1]);
  const total = Number(last[2]);
  const ratio = total > 0 ? done / total : Number(last[3]) / 100;
  return { done, total, ratio: Math.max(0, Math.min(1, ratio)) };
}

/**
 * 报错信息里把进度行滤掉。
 *
 * 不加这层，一张 4000px 的图失败了，前 300 个字符全是进度，真正的报错被挤得看不见。
 */
export function stripMagickMonitor(text) {
  return String(text ?? '')
    .split(/[\r\n]+/)
    .filter((line) => line && !line.includes('% complete'))
    .join('\n');
}
