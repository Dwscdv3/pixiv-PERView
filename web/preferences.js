/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 经典脚本，保持 index.html 中的执行顺序。
function createViewerPreferences(api) {
  const SETTINGS_KEY = 'pixiv-viewer-settings.v2';

  const DEFAULT_SETTINGS = {
    reader: {}, // 排版与视图选项。正文书签、进度按账号另存于 SQLite。
    sort: 'desc',
    ratio: '3:4', // auto | 32:45 (= 640×900) | 3:4 | 1:1 | 4:3 | 16:9
    cardWidth: 260,
    showOwnTags: true,
    showTags: false,
    // 封面上的 5 颗星。开启时评分标签不再占用卡片的标签位，改用星星表达
    showRating: true,
    autoDownload: true,
    overlayInfo: true, // 标题 / 作者 / 标签叠在图片上，而不是图片外
    tagIncludeWork: false, // 标签面板是否把作品本身的标签也算进来
    onlyGroups: false, // 标签面板是否只列标签组
    tagSettingsOpen: false, // 标签面板的设置项（含作品标签 / 只看标签组 / 隐藏流行度）是否展开
    hidePopularTags: true, // 隐藏 100users入り、1000users入り 这类流行度标签
    // 作品标签的显示门槛：出现次数少于它的作品标签不再列出。
    // 只作用于「来自作品的标签」——自己打的收藏标签和标签组里的成员一律保留。
    // 0 = 不过滤。作品标签的分布极度长尾，35 万条作品时 12.3 万个标签里有 78% 只出现过 1–4 次，
    // 把它们挡在列表外能让响应体从 10MB 降到 2MB 出头。
    tagMinWork: 5,
    ratingFilter: [], // 评分筛选：选中的分值（1~10），多选按 OR 处理
    // 特殊筛选：'unrated'（未评分）/ 'untagged'（未打标签），两个可以同时开，按 AND 处理。
    // 未评分和上面那排评分按钮互斥，点一边会清掉另一边（见两处 click 处理）。
    specialFilter: [],
    defaultFilter: '-is:lost', // 默认只藏「失效且没有图」的；失效但图还在的照常显示
    filterEnabled: true, // 默认过滤器的总开关：关掉后条件保留但不参与查询
    filterOpen: false, // 默认过滤器输入框是否展开（纯 UI 状态，不影响过滤是否生效）
    leftOpen: true,
    rightOpen: true,
    transMode: 'both', // 详情面板简介显示哪一版：orig | trans | both（标题固定对照，不受影响）
    // 侧栏筛选的默认值：空数组 = 没存过（等于全选）。只存这两个维度，
    // 作者 / 标签 / 搜索是一次性的，跟着存只会在下次打开时把人锁在某个作者里。
    filterSources: [],
    filterTypes: [],
    // 「只看关注」也算默认筛选的一部分（2026-12-08 用户要求）：
    // 只有钉住（settings.filterFollowed）才跨会话记住，临时切换和来源 / 类型一样不保留。
    filterFollowed: false,
    followedOnly: false, // 顶栏那颗「只看关注」的当前状态：网格与左栏一起收窄到关注作者
    authorSort: 'score', // 作者面板排序：count（收藏数）| score（按评分分组）
  };

  /** 老版本把默认过滤器存成 -is:unavailable；现在只藏「失效且没有图」的，跟着升级一次。 */
  function upgradeSettings(merged) {
    if (merged.defaultFilter === '-is:unavailable') merged.defaultFilter = '-is:lost';
    // 这一档刚加上时用的是未约分的写法，已经点过的设置跟着换过来
    if (merged.ratio === '640:900') merged.ratio = '32:45';
    return merged;
  }

  /** 只认 DEFAULT_SETTINGS 里的键：文件里可能留着旧版本删掉的键，别让它跟着进来。 */
  function pickKnown(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (key in raw) out[key] = raw[key];
    }
    return out;
  }

  function readLocalSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch {
      return {};
    }
  }

  function writeLocalSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* 隐私模式之类，忽略 */
    }
  }

  // settings 的引用保持稳定，筛选和界面事件始终读取同一份当前值。
  const defaults = () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  const settings = defaults();
  let settingsSaved = defaults();

  function resetSettings() {
    const { leftOpen, rightOpen, defaultFilter, filterOpen } = settings;
    Object.assign(settings, defaults(), { leftOpen, rightOpen, defaultFilter, filterOpen });
    saveSettings();
  }

  // 先拉偏好，再应用 URL 和渲染。服务端可达但没有文件时直接用默认值。
  async function loadSettings() {
    let raw;
    try {
      raw = (await api('/api/settings')).settings;
    } catch {
      raw = readLocalSettings();
      console.warn('[settings] 服务端不可用，正在用本机 localStorage 副本');
    }
    Object.assign(settings, upgradeSettings({ ...defaults(), ...pickKnown(raw) }));
    settingsSaved = JSON.parse(JSON.stringify(settings));
  }

  let settingsSaveTimer = null;
  let settingsDirty = false;
  let settingsFlushing = false;
  let settingsRetries = 0;

  function scheduleFlush(delay) {
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(flushSettings, delay);
  }

  /** 这次相对上一次已同步状态，哪些键变了。 */
  function changedPatch() {
    const patch = {};
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (JSON.stringify(settings[key]) !== JSON.stringify(settingsSaved[key])) {
        patch[key] = settings[key];
      }
    }
    return patch;
  }

  /** 改任何设置后调用。本地先写一份留底，再 debounce 200ms 推到服务端。 */
  function saveSettings() {
    writeLocalSettings();
    settingsDirty = true;
    scheduleFlush(200);
  }

  async function flushSettings() {
    if (settingsFlushing || !settingsDirty) return;

    const patch = changedPatch();
    if (Object.keys(patch).length === 0) {
      settingsDirty = false;
      return;
    }

    settingsFlushing = true;
    settingsDirty = false;
    // 响应回来时 settings 可能已被再次修改，只能确认这一次发出的快照。
    const body = JSON.stringify({ patch });
    try {
      await api('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      Object.assign(settingsSaved, JSON.parse(body).patch);
      settingsRetries = 0;
    } catch {
      // 服务不可用：localStorage 那份已经写了，界面照常；退避重试两次再放弃
      settingsDirty = true;
      if (settingsRetries === 0) {
        console.warn('[settings] 保存失败，先用本机副本，稍后重试');
      }
      if (settingsRetries < 2) {
        settingsRetries += 1;
        scheduleFlush(1500 * settingsRetries);
      }
    } finally {
      settingsFlushing = false;
      // 发送期间用户又改了：补一次
      if (settingsDirty && settingsRetries === 0) scheduleFlush(200);
    }
  }

  return { settings, loadSettings, saveSettings, resetSettings };
}
