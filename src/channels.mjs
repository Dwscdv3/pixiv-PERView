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
 * 收藏同步的「通道」概念。
 *
 * 通道 = 一种收藏类型 × 一种可见性，落到一个 JSON 文件。四条：插画公开/私密、小说公开/私密。
 * 以前这套规则散在入口脚本里，谁再要同步就得复制一份 —— 两份口径迟早分叉，所以抽到这里。
 *
 * 这里只管「怎么跑」，不管「往哪打印」：进度通过 log 回调交出去，调用方自己收集。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { updateBookmarkTagMap, applyBookmarkTags, refreshBookmarkTags } from './bookmark-tags.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 按配置和筛选条件拼出要同步的通道列表。
 *
 * @param {object} config 完整配置
 * @param {{ novelOnly?: boolean, illustOnly?: boolean, publicOnly?: boolean, privateOnly?: boolean }} [filters]
 * @returns {Array<{ kind: string, visibility: string, label: string, file: string }>}
 */
export function buildChannels(config, filters = {}) {
  const wantIllust = !filters.novelOnly;
  const wantNovel = config.includeNovels && !filters.illustOnly;
  const wantPublic = !filters.privateOnly;
  const wantPrivate = !filters.publicOnly;

  const channels = [];

  if (wantIllust) {
    if (wantPublic) {
      channels.push({
        kind: 'illust',
        visibility: 'public',
        label: '插画/漫画·公开',
        file: config.output.illustPublic,
      });
    }
    if (wantPrivate) {
      channels.push({
        kind: 'illust',
        visibility: 'private',
        label: '插画/漫画·私密',
        file: config.output.illustPrivate,
      });
    }
  }

  if (wantNovel) {
    if (wantPublic) {
      channels.push({
        kind: 'novel',
        visibility: 'public',
        label: '小说·公开',
        file: config.output.novelPublic,
      });
    }
    if (wantPrivate) {
      channels.push({
        kind: 'novel',
        visibility: 'private',
        label: '小说·私密',
        file: config.output.novelPrivate,
      });
    }
  }

  return channels.filter((channel) => Boolean(channel.file));
}

/**
 * 同步某一个通道的收藏标签。
 *
 * 两种模式：
 *   · 增量（默认）：只查本次新增的作品，一个作品一次请求，便宜；
 *   · 全量（full 或 rebuildTags）：逐标签反推，一次要把所有标签翻一遍（约 868 个），贵。
 *
 * @param {object} client PixivClient
 * @param {object} options
 * @param {object} options.entry 通道（buildChannels 里的一项）
 * @param {object} options.config 完整配置
 * @param {object[]} options.records 这个通道在内存里的记录数组
 * @param {boolean} [options.full] 全量同步
 * @param {boolean} [options.rebuildTags] 强制重建标签缓存
 * @param {number} [options.sourceTotal] 该通道收藏总数（写进 meta）
 * @param {object} [options.result] syncKind 的返回值，增量模式要用其中的 added
 * @param {object} options.guard 守卫，用来按请求数记账
 * @param {(text: string) => void} [options.log] 进度输出
 * @param {(meta: object) => void} [options.commit] 标签有变化时标脏，meta 要写进文件头
 */
export async function syncTagsForChannel(
  client,
  {
    entry,
    config,
    records,
    full = false,
    rebuildTags = false,
    sourceTotal,
    result,
    guard,
    log = () => {},
    commit = () => {},
    accept,
    // 可选：每条标签检查前的回调，调用方可以在这里抛异常来中断（查看器用它响应「停止」）
    onTagProgress,
  },
) {
  const meta = {
    // 字段名与 _meta.kind 一致，内存层拿到就能直接写进文件头
    kind: entry.label,
    lastSync: new Date().toISOString().replace('T', ' ').slice(0, 19),
    sourceTotal: sourceTotal || undefined,
  };

  // ---- 差分：只查本次新增的作品，一个作品一次请求 ----
  // 全量才用「逐标签反推」，因为反推一次要把所有标签翻一遍（约 868 个标签）。
  if (!full && !rebuildTags) {
    const pids = [...new Set([...(result?.added ?? []).map((record) => record.pid), ...(result?.recollected ?? [])].filter(Boolean))];

    if (pids.length === 0) {
      log('    收藏标签：本次没有新增作品，无需检查');
      return { changed: 0, stats: { total: 0, checked: 0, changed: 0, failed: 0 } };
    }

    const stats = await refreshBookmarkTags(client, {
      records,
      kind: entry.kind,
      accept,
      pids,
      commit: () => commit(meta),
      onProgress: async (event) => {
        // 先给调用方一次机会：查看器在这里检查「用户点了停止」，抛异常就能中断。
        // 没有这一步的话，标签阶段点停止是没反应的 —— 每条都要等两秒，几十条就是一分多钟。
        if (onTagProgress) await onTagProgress(event);
        if (event.index % 10 === 0 || event.index === event.total) {
          log(`    逐个检查标签 ${event.index}/${event.total}（已改 ${event.changed}）`);
        }
        // 一个作品一次请求
        await guard.bump({ requests: 1 });
      },
    });

    const failedNote = stats.failed > 0 ? `，${stats.failed} 个读取失败（保留原值）` : '';
    log(`    收藏标签：检查 ${stats.checked}/${stats.total} 个新增作品，${stats.changed} 条更新${failedNote}`);

    return { changed: stats.changed, stats };
  }

  // ---- 全量：逐标签反推 ----
  const cacheDir = path.resolve(PROJECT_ROOT, config.bookmarkTags.cacheDir);

  let lastRequests = 1;
  const { map, stats } = await updateBookmarkTagMap(client, {
    kind: entry.kind,
    visibility: entry.visibility,
    cacheDir,
    limit: Number(config.pageSize[entry.kind] ?? 100),
    force: full || rebuildTags,
    onProgress: async (event) => {
      // 和差分一样，先给调用方一次机会：查看器在这里更新进度、检查「停止」。
      // 全量反推是几百个标签、几十分钟，没有进度和停止入口看起来就是死机。
      // 注意这里抛异常中断是安全的：缓存每 10 个标签落一次盘，下次能接着扫；
      // 而且不会走到下面的 applyBookmarkTags —— 半张映射表会把未扫到的作品标签清空。
      if (onTagProgress) {
        await onTagProgress({ mode: 'scan', ...event, changed: 0, failed: 0 });
      }
      if (event.index % 20 === 0 || event.index === event.total) {
        log(`    标签扫描 ${event.index}/${event.total}（当前「${event.tag}」）已映射 ${event.mapped} 个作品`);
      }
      // scanTag 一个标签可能翻好几页，按实际增量记账，别只记 1 次
      const delta = Math.max(1, (event.requests ?? lastRequests + 1) - lastRequests);
      lastRequests = event.requests ?? lastRequests + delta;
      await guard.bump({ requests: delta });
    },
  });

  if (stats.truncated) {
    log('    注意：Pixiv 标记了 tooManyBookmarkTags，可能有标签没返回。');
  }

  if (stats.reused) {
    log(`    收藏标签：缓存有效（${stats.tags} 个标签），未产生额外请求`);
  } else {
    log(`    收藏标签：扫描 ${stats.scannedTags} 个标签 / ${stats.requests} 次请求，映射 ${stats.mapped} 个作品`);
  }

  const changed = await applyBookmarkTags(records, map, { accept, commit: () => commit(meta) });

  if (changed > 0) {
    log(`    收藏标签：${changed} 条记录已更新`);
  }

  return { changed, stats };
}
