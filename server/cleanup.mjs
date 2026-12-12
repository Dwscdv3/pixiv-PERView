/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';

// 共享媒体默认保留所有账号的收藏（含历史记录）以及失效作品，防止删除不可重取的副本。
export function protectedMedia(db) {
  const rows = db.prepare("SELECT pid FROM bookmarks UNION SELECT pid FROM artworks WHERE status='unavailable'").all();
  return new Set(rows.map((row) => String(row.pid)));
}

export function createCleanupPreview() {
  let last;
  return {
    publish(uid, candidates) {
      const token = randomUUID();
      last = { token, uid, candidates, expires: Date.now() + 300_000 };
      return token;
    },
    take(uid, token) {
      if (!last || !uid || uid !== last.uid || token !== last.token || Date.now() >= last.expires) {
        throw new Error('清理预览已失效，请刷新存储统计后重新确认');
      }
      const { candidates } = last;
      last = undefined;
      return Array.from(candidates, ([pid, files]) => ({ uid, pid, files }));
    },
  };
}

// 一次只处理一件作品。在最后一次引用检查和 unlink 之间不让出事件循环。
export function removePreviewed(target, protectedNow, onRemoved) {
  for (const item of target.files) {
    if (protectedNow(target)) throw new Error('作品已受保护或正在使用，已跳过');
    const stat = fs.lstatSync(item.path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.size !== item.bytes || stat.mtimeMs !== item.mtimeMs || stat.ino !== item.ino) {
      throw new Error('预览后文件已变化，已跳过');
    }
    fs.unlinkSync(item.path);
    onRemoved(stat.size);
  }
}
