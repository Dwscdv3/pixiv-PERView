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
 * 配置的默认值与合并规则。
 *
 * 单独成模块，是为了让「默认值」只有一份：以前查看器直接返回 `JSON.parse` 的结果，
 * config.json 里少写一段，那边就是 `undefined`。收藏标签开关（bookmarkTags）就是这么
 * 静默失效的：文件里没写 → `config.bookmarkTags?.enabled` 恒为 undefined →
 * 同步时永远不抓标签，界面上还看不到任何报错。
 */
import { DEFAULT_PACER } from './pacer.mjs';

export const DEFAULT_CONFIG = {
  proxy: 'http://127.0.0.1:7897',
  intervalMs: 2000,
  cookie: '',
  cookieFile: '.secrets/cookies.txt',
  userId: '',
  includeNovels: true,
  pageSize: { illust: 100, novel: 100 },
  maxPagesPerRun: 0,
  output: {
    illustPublic: 'data/bookmarks-illust.json',
    illustPrivate: 'data/bookmarks-illust-private.json',
    novelPublic: 'data/bookmarks-novel.json',
    novelPrivate: 'data/bookmarks-novel-private.json',
  },
  download: {
    dir: 'images',
    avifQuality: 50,
    thumbQuality: 50,
    imageIntervalMs: 1000,
    keepOriginal: false,
  },

  bookmarkTags: {
    enabled: true,
    cacheDir: '.cache',
  },

  // 防封号守卫：默认开启，额度按天算
  guard: {
    enabled: true,
    checkEveryFiles: 100,
    checkEveryRequests: 300,
    minCheckIntervalMs: 200000,
    dailyFileLimit: 2000,
    dailyByteLimit: 0,
  },

  // 请求节奏：攒够若干次请求就整队随机休息一段，模拟真人的使用习惯
  pacer: { ...DEFAULT_PACER },

  // 启动方式：browser 决定用什么打开前端，port 是首选端口（占用时自动 +1）。
  // 托盘 launcher（PLAN 11.4）也读这一份，不要再让它自己维护一套。
  launch: {
    browser: 'edge-app', // edge-app | default | chrome-app | none
    port: 7788,
    // 应用窗口（edge-app / chrome-app）开出来就最大化。真正的动作在托盘启动器里：
    // node 只把开关通过 `[launch] maximize=` 握手行告诉它，由 C# 用 Win32 ShowWindow 做
    // —— Chromium 的 --start-maximized 对 --app 窗口无效（2026-12-09 实测）。
    // default / none 两种方式下这个键没有意义；直接跑 PERView.cmd 不经启动器时也不生效。
    maximized: true,
  },

  // 动图编码：pixiv 的 ugoira zip 转 AV1/MP4。
  // ffmpegPath 留空时自动探测（需要带 libsvtav1 的 ffmpeg 6+）。
  video: {
    ffmpegPath: '',
    crf: 45,
    preset: 6,
    keepZip: true,
  },

  // LLM（第 15 条翻译用）：目前只接 Google AI Studio，官方 SDK @google/genai
  ai: {
    provider: 'google',
    baseUrl: '',
    apiKey: '',
    model: 'gemma-4-31b-it',
    targetLang: '简体中文',
  },
};

/**
 * 把文件里的配置叠到默认值上。
 *
 * 嵌套段必须逐段合并，不能靠外层 spread —— `{ ...DEFAULT, ...raw }` 会让
 * `raw.output` 整个替换掉默认的 output，只写了一半的段就把另一半丢了。
 */
export function withDefaults(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};

  // 以 _ 开头的是说明字段（config.json 里给人看的），不进配置
  for (const key of Object.keys(source)) {
    if (key.startsWith('_')) delete source[key];
  }

  return {
    ...DEFAULT_CONFIG,
    ...source,
    pageSize: { ...DEFAULT_CONFIG.pageSize, ...(source.pageSize ?? {}) },
    output: { ...DEFAULT_CONFIG.output, ...(source.output ?? {}) },
    download: { ...DEFAULT_CONFIG.download, ...(source.download ?? {}) },
    bookmarkTags: { ...DEFAULT_CONFIG.bookmarkTags, ...(source.bookmarkTags ?? {}) },
    guard: { ...DEFAULT_CONFIG.guard, ...(source.guard ?? {}) },
    pacer: { ...DEFAULT_CONFIG.pacer, ...(source.pacer ?? {}) },
    launch: { ...DEFAULT_CONFIG.launch, ...(source.launch ?? {}) },
    video: { ...DEFAULT_CONFIG.video, ...(source.video ?? {}) },
    ai: { ...DEFAULT_CONFIG.ai, ...(source.ai ?? {}) },
  };
}
