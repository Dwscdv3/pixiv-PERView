/* pixiv 收藏查看器 —— 单页应用
 *
 * 布局：顶栏 + 左栏（作者/标签）+ 网格 + 右栏（下载管理）。
 * 所有界面偏好（排序、封面比例、卡片宽度、标签显示）存服务端 data/viewer-settings.json，
 * 换浏览器 / 换端口都跟着走；localStorage 留一份副本，服务没起来时兜底。
 */

const { settings, loadSettings, saveSettings, resetSettings } = createViewerPreferences(api);

// ---------- 状态 ----------

/** 随机种子：0 会被服务端当成「没传」，所以从 1 起步。 */
function freshSeed() {
  return Math.floor(Math.random() * 1e9) + 1;
}

const state = {
  sources: [],
  followsTotal: 0, // 当前账号关注了多少位作者（/api/state 的 artists.followed）
  // 全部作品池的后台载入进度（/api/state 的 pool）。
  // loading 为 true 时，界面上的条数只是「已载入的那一部分」，顶栏要如实说明。
  pool: null,
  // 来源是二选一（可都不选 = 不限），类型可多选；都不选时这一维不限制。
  // 类型默认全选，读起来就是「什么都没筛」。
  filters: {
    sources: new Set(),
    types: new Set(FILTER_TYPES.map((item) => item.v)),
  },
  // 网格数据按页稀疏缓存：只装看过的页，视口在哪就直接拉哪一页，
  // 不再要求「从 0 开始连续」。页码 = 绝对下标 / PAGE_SIZE。
  pages: new Map(),
  pagesInflight: new Set(),
  total: 0,
  query: '',
  tag: '',
  authorId: '',
  seed: freshSeed(),
  submitted: new Set(),
  cardMap: new Map(),
  observer: null,
  sidePanel: 'authors',
  sideQuery: '',
  authors: [],
  tags: [],
  tagGroups: [], // 完整组定义（编辑用）
  groupSummaries: [], // /api/tags 带回的组汇总（带计数）
  special: { unrated: 0, untagged: 0, ratings: {} }, // 未评分 / 未打标签 / 各分值的作品数（跟来源走）
  expandedGroups: new Set(), // 展开了哪些组卡片（默认全部折叠）
  pendingConvert: null, // 待确认的批量转换
  lastConvert: null, // 上一次轮询到的转换任务快照
  finishedConverts: new Set(),
};

const {
  activeSources, activeTypes, singleSource, scopeParams, isFiltered,
  isAllWorksView, effectiveSort, listParams,
} = createListFilters(state, settings);

const PAGE_SIZE = 120;

const els = {};
for (const id of [
  'search', 'sortMode', 'btnReshuffle', 'btnView', 'btnConfig', 'queueState', 'counter',
  'cfgModal', 'cfgTabs', 'cfgBody', 'cfgClose', 'cfgReload', 'cfgSave', 'cfgStatus',
  'syncStart', 'syncMeta', 'syncBar', 'syncFill',
  'syncModal', 'syncClose', 'syncCancel', 'syncGo', 'syncDryRun', 'syncNovels', 'syncPrivate',
  'artistFetchStart', 'artistFetchMeta', 'artistFetchBar', 'artistFetchFill',
  'artistProfileStart', 'artistProfileMeta', 'artistProfileBar', 'artistProfileFill',
  'artistFetchModal', 'afClose', 'afCancel', 'afGo', 'afSkip', 'afCountFiltered', 'afCountAll',
  'reload', 'sideLeft', 'sideRight', 'sideTabs', 'scopeBar', 'sideQuery', 'sideList', 'btnLeft', 'btnRight',
  'authorFilter', 'followsRefresh', 'authorSort',
  'addAuthor', 'addAuthorDialog', 'addAuthorForm', 'addAuthorInput', 'addAuthorError',
  'addAuthorCancel', 'addAuthorSubmit',
  'followsSyncWrap', 'followsSyncText', 'followsSyncFill',
  'autoFetchBar', 'autoFetchState', 'autoFetchToggle',
  'searchSuggest', 'tagIncludeWrap', 'tagIncludeWork',
  'onlyGroupsWrap', 'onlyGroups', 'sideMenu', 'ctxMenu',
  'tagSettingsToggle', 'tagSettings', 'ratingFilter', 'specialFilter', 'hidePopularWrap', 'hidePopularTags',
  'tagMinWorkWrap', 'tagMinWork',
  'convertBanner', 'convertText', 'convertFill', 'convertStop', 'pacerFill',
  'tgModal', 'tgTitle', 'tgSub', 'tgClose', 'tgCount', 'tgMembers', 'tgHint',
  'tgSearch', 'tgCandidates', 'tgDissolve', 'tgCancel', 'tgSave',
  'tcModal', 'tcTitle', 'tcClose', 'tcLead', 'tcCancel', 'tcStart',
  'shareModal', 'shareTitle', 'shareSub', 'shareClose', 'shareGrid', 'shareCount', 'shareHint',
  'shareInput', 'shareCancel', 'shareGo', 'shareAll', 'shareFirst', 'shareClear',
  'btnFilter', 'filterPill', 'filterEnabled', 'filterBox', 'defaultFilter', 'filterSuggest',
  'grid', 'sentinel', 'guardBanner', 'guardText', 'guardResume',
  'pacerBanner', 'pacerText', 'pacerSkip',
  'dlSummary', 'dlBarDone', 'dlBarMiss', 'dlScope', 'dlQueueRows', 'dlQueueStats', 'dlMedia', 'dlMediaTotal',
  'dlAll', 'dlFirst', 'dlDesc', 'dlDescMeta', 'dlDescBar', 'dlDescFill', 'dlClear', 'dlVerify', 'dlSources', 'dlFails',
  'dlBackfill', 'dlCompressAll', 'dlCovers', 'dlThumbs', 'dlAvatars', 'dlOrigSizes', 'dlOrigSizesWrap', 'dlMaintStatus', 'dlMaintActions', 'dlMaintStop',
  'dlRebuildIndex',
  'dlVerifyStatus',
  'dlEncodeRows', 'dlEncodeStats', 'dlEncodeActions', 'dlEncodeStop',
  'dlUgoiraAll',
  'viewPopover', 'optRatio', 'optWidth', 'optWidthVal', 'optShowOwnTags', 'optShowTags',
  'optShowRating', 'optAutoDownload', 'optOverlayInfo', 'optReset',
  'lightbox', 'lbStage', 'lbImage', 'lbVideo', 'lbEmpty', 'lbPages', 'lbPanel', 'lbPanelBody',
  'lbClose', 'lbPrev', 'lbNext', 'lbCopy', 'lbShare',
  'reader', 'rdCoverBox', 'rdTitle', 'rdAuthor', 'rdTags', 'rdLink', 'rdBody', 'rdClose', 'rdEdit',
  'bmModal', 'bmClose', 'bmSub', 'bmThumb', 'bmWorkTitle', 'bmWorkAuthor', 'bmTagInput', 'bmTagEntry',
  'bmCount', 'bmHint', 'bmWorkTags', 'bmTagSearch', 'bmMineTags', 'bmMineCount', 'bmFetch', 'bmRestrict',
  'bmRating',
  'bmSave', 'bmCancel', 'bmStatus', 'bmRemove',
  'bmPick', 'bmPickClose', 'bmPickLead', 'bmPickList', 'bmPickStatus',
  'toast',
  'vacuumMask', 'vacuumSub',
  'accountMenu', 'btnAccount', 'accountName', 'accountAvatar', 'accountPop',
]) {
  els[id] = document.getElementById(id);
}

// 实验性外观只接管表现与手势。缺少组件脚本时仍走原有控件和定位逻辑。
const glassUI = globalThis.createGlassUI?.(els);

/* ── 慢接口诊断 ──────────────────────────────────────────────
 * 只在列表类接口上记端到端耗时（含网络 + 服务端 + 解析 JSON），用来区分
 * 「服务端慢」还是「浏览器渲染慢」。默认超过 200ms 才打，地址栏带 ?timing=1
 * 时全部打印。服务端会把分段放在 X-Server-Timing 里，这里一并带出来。
 */
const TIMING_PATHS = /^\/api\/(records|pagescope|tags|authors)(\?|$)/;
const TIMING_SLOW_MS = 200;
const TIMING_ALWAYS = new URLSearchParams(location.search).has('timing');

function reportApiTiming(path, res, startedAt, data) {
  if (!TIMING_PATHS.test(path)) return;

  const ms = performance.now() - startedAt;
  if (!TIMING_ALWAYS && ms < TIMING_SLOW_MS) return;

  const server = res.headers.get('X-Server-Time');
  const timing = res.headers.get('X-Server-Timing');
  const count = data?.total ?? data?.works ?? data?.authors?.length ?? data?.tags?.length ?? '';

  console.log(
    `[慢接口] ${path.split('?')[0]} ${ms.toFixed(0)}ms` +
      (server ? `（服务端 ${server}ms）` : '') +
      (count === '' ? '' : ` → ${count} 条`) +
      (timing ? `\n  ${timing.replace(/,/g, ' | ')}` : ''),
  );
}

// 归属只在第一次读到状态时绑定。轮询和另一个标签页的切号都不能改绑旧卡片。
let pageAccount;
let accountConflict;

function changedAccount() {
  if (!accountConflict) {
    const message = '当前账号已变更，请刷新页面后再操作';
    accountConflict = Object.assign(new Error(message), {
      status: 409, data: { code: 'ACCOUNT_CHANGED', error: message },
    });
    toast(message, 'warn', 10000);
  }
  return accountConflict;
}

async function api(path, options) {
  if (accountConflict) throw accountConflict;
  const reading = /^(GET|HEAD)$/i.test(options?.method ?? 'GET');
  if (pageAccount !== undefined) {
    const headers = new Headers(options?.headers);
    headers.set('X-PERView-Account', pageAccount);
    options = { ...options, headers };
  } else if (!reading || (path !== '/api/state' && path !== '/api/settings')) {
    throw new Error('正在读取账号信息，请稍后再试');
  }
  const startedAt = performance.now();
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  reportApiTiming(path, res, startedAt, data);
  if (res.status === 409 && data.code === 'ACCOUNT_CHANGED') throw changedAccount();
  // 旧页不接收迟到的读取或重试提示。切号、分享、收藏等可能在旧账号下已
  // 成功，不能因轮询的 409 先到就误报失败。下一次调用仍会在发出前拦下。
  if (accountConflict && (reading || !res.ok)) throw accountConflict;
  if (!res.ok) {
    const error = new Error(data.error || `HTTP ${res.status}`);
    // 业务错误码要能传到调用方（例如 TAGS_FULL 需要弹「挑一个删」的窗）
    error.status = res.status;
    error.data = data;
    throw error;
  }
  if (path === '/api/state') {
    const uid = data.account?.uid;
    if (uid == null) throw new Error('未能确认账号，请刷新页面重试');
    const owner = String(uid) || '-';
    // 两个首次请求都可能在没有请求头时发出，后返回的不能覆盖先到的一方。
    if (pageAccount !== undefined && pageAccount !== owner) throw changedAccount();
    pageAccount = owner;
  }
  return data;
}

function postJson(path, body) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
}

/**
 * 「去别处找找」的入口。
 *
 * 关键词用 pid + 标题 + 作者：pixiv 的 pid 常被转载站写进 source 字段，
 * 标题和作者则适合喂给搜索引擎。没标题（dead-bare）时只留 pid，
 * 别把占位符「(无标题)」也拼进去。
 */
function searchTargets(record) {
  const pid = String(record.pid);
  const title = isPlaceholderText(record.title) ? '' : String(record.title ?? '').trim();
  const author = isPlaceholderText(record.author) ? '' : String(record.author ?? '').trim();
  const query = [title, author, pid].filter(Boolean).join(' ') || `pixiv ${pid}`;
  const artwork = `https://www.pixiv.net/artworks/${pid}`;

  return [
    { key: 'google', label: 'Google', url: `https://www.google.com/search?q=${encodeURIComponent(query)}` },
    { key: 'bing', label: 'Bing', url: `https://www.bing.com/search?q=${encodeURIComponent(query)}` },
    {
      key: 'danbooru',
      label: 'Danbooru',
      // source: 反查转载：从 pixiv 搬来的图通常把作品页 URL 记在 source 里
      url: `https://danbooru.donmai.us/posts?tags=${encodeURIComponent(`source:${artwork}`)}`,
    },
    { key: 'ehentai', label: 'E-Hentai', url: `https://e-hentai.org/?f_search=${encodeURIComponent(query)}` },
    { key: 'wayback', label: 'Wayback', url: `https://web.archive.org/web/2024/${artwork}` },
    { key: 'archive', label: 'archive.today', url: `https://archive.ph/newest/${artwork}` },
  ];
}

/** 舞台没图可看时的面板：失效作品给搜索入口，动图未编码给编码按钮。 */
function renderEmptyStage(record, kind) {
  const box = els.lbEmpty;
  box.hidden = false;
  box.replaceChildren();

  const wrap = document.createElement('div');
  wrap.className = 'lb-empty-inner';

  if (kind === 'loading') {
    wrap.textContent = '正在载入作品…';
    box.appendChild(wrap);
    return;
  }

  if (kind === 'ugoira') {
    // 下载和编码都由后端负责，这里只负责说清楚「在等什么」——
    // 有活干着就不给按钮，免得用户手动点一次把同一个任务又排一遍
    const pending = Boolean(record.ugoiraPending);

    const title = document.createElement('div');
    title.className = 'lb-empty-note';
    title.textContent = pending ? '动图正在准备…' : '动图已下载，但还没编码成视频';
    wrap.appendChild(title);

    const hint = document.createElement('div');
    hint.className = 'lb-empty-hint';
    hint.textContent = pending
      ? '下载 zip 和编码都排在后台，编好会自动换成视频，不用管。'
      : '编码后可以直接在这里循环播放；画质在配置面板「动图」里调。';
    wrap.appendChild(hint);

    if (!pending) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lb-empty-btn';
      button.dataset.encodeUgoira = String(record.pid);
      button.textContent = '编码为视频';
      wrap.appendChild(button);
    }

    const status = document.createElement('div');
    status.className = 'lb-empty-hint';
    status.dataset.encodeStatus = '';
    wrap.appendChild(status);
    box.appendChild(wrap);
    return;
  }

  const level = deadLevelOf(record);
  const note =
    level === 'dead-image'
      ? ''
      : level === 'dead-meta'
        ? '作品已失效，图片没下载过，只剩标题与简介'
        : level === 'dead-bare'
          ? '作品已失效，本地只剩一条记录'
          : record.removed === 'yes'
            ? '已取消收藏，图片没下载过'
            : '这张图还没下载';

  if (note) {
    const noteEl = document.createElement('div');
    noteEl.className = 'lb-empty-note';
    noteEl.textContent = note;
    wrap.appendChild(noteEl);
  }

  if (record.removed !== 'yes' && record.status !== 'unavailable') {
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'lb-empty-btn';
    download.dataset.downloadRecord = String(record.pid);
    download.textContent = '下载这张图';
    wrap.appendChild(download);
  }

  const section = document.createElement('div');
  section.className = 'lb-search';
  const heading = document.createElement('div');
  heading.className = 'lb-search-title';
  heading.textContent = '去别处找找';
  section.appendChild(heading);

  const list = document.createElement('div');
  list.className = 'lb-search-list';
  for (const target of searchTargets(record)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lb-search-btn';
    button.dataset.external = target.url;
    button.textContent = target.label;
    list.appendChild(button);
  }
  section.appendChild(list);
  wrap.appendChild(section);
  box.appendChild(wrap);
}

/** 把动图编码成视频，成功后重新渲染舞台。 */
async function encodeUgoiraNow(record, statusEl, button) {
  if (statusEl) statusEl.textContent = '正在编码…（一百来帧通常要一两分钟）';
  try {
    const info = await postJson('/api/ugoira/encode', { pid: record.pid });
    record.localUgoiraVideo = true;
    record.localUgoira = true;
    toast(`编码完成 · ${formatBytes(info.videoBytes)}`);
    if (lb.record === record) showLightboxPage();
  } catch (err) {
    if (statusEl) statusEl.textContent = `编码失败：${err.message}`;
    if (button) button.disabled = false;
    toast(`编码失败：${err.message}`, 'warn');
  }
}

els.lbEmpty.addEventListener('click', (event) => {
  const target = event.target.closest('button');
  if (!target) return;

  if (target.dataset.external) {
    void openExternal(target.dataset.external);
    return;
  }

  if (target.dataset.encodeUgoira && lb.record) {
    target.disabled = true;
    void encodeUgoiraNow(lb.record, els.lbEmpty.querySelector('[data-encode-status]'), target);
    return;
  }

  if (target.dataset.downloadRecord) void downloadEmptyPage(target);
});

/**
 * 用系统默认浏览器打开链接。
 *
 * 查看器是 Edge `--app` 模式起的，页面里 window.open 只会在 Edge 里再开一个窗口，
 * 那就等于「用 Edge 打开」，和用户点链接的预期不符。所以统一走本地服务，
 * 由它调系统默认浏览器。
 *
 * pixiv 链接走 /api/open，第三方站点走 /api/open-external —— 后者有域名白名单，
 * 不让网页随便指挥本地进程去启动任意 URL。
 */
async function openExternal(url) {
  if (!url) return;
  const isPixiv = /^https:\/\/(www\.)?pixiv\.net\//.test(url);
  try {
    await postJson(isPixiv ? '/api/open' : '/api/open-external', { url });
  } catch (err) {
    toast(`打开失败：${err.message}`, 'warn');
  }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]),
  );
}

// ---------- 复制 ----------

const COPY_ICON =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">' +
  '<path d="M6.2 9.8a2.4 2.4 0 0 0 3.4 0l2.6-2.6a2.4 2.4 0 0 0-3.4-3.4l-1 1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' +
  '<path d="M9.8 6.2a2.4 2.4 0 0 0-3.4 0L3.8 8.8a2.4 2.4 0 0 0 3.4 3.4l1-1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' +
  '</svg>';

// ---------- 底部提示 ----------

/**
 * 一条提示至少留 5 秒，长句再按字数往上加 —— 之前固定 1.9 秒，
 * 稍微长一点的句子根本读不完。多条同时来就往上叠，最多留 4 条。
 */
const TOAST_MIN_MS = 5000;
const TOAST_MAX_MS = 20000;
const TOAST_FREE_UNITS = 12;   // 前 12 个字不额外加时
const TOAST_MS_PER_UNIT = 110; // 超出部分每字 110ms
const TOAST_MAX_STACK = 4;

/** 汉字/全角按 1 个字记，西文数字按半个 —— 两者阅读速度不一样。 */
function toastWeight(text) {
  let units = 0;
  for (const ch of String(text)) {
    units += /[\u3000-\u303f\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]/.test(ch) ? 1 : 0.5;
  }
  return units;
}

function toastDuration(message, explicit) {
  const extra = Math.max(0, toastWeight(message) - TOAST_FREE_UNITS);
  const byLength = TOAST_MIN_MS + extra * TOAST_MS_PER_UNIT;
  const wanted = Math.max(TOAST_MIN_MS, Number(explicit) || 0, byLength);
  return Math.min(TOAST_MAX_MS, wanted);
}

/** 计时归零：淡出再摘掉。悬停暂停中的那条不会走到这里。 */
function dismissToast(el) {
  el._toastTimer = null;
  if (!el.isConnected || el.classList.contains('out')) return;
  el.classList.add('out');
  el._toastRemove = setTimeout(() => el.remove(), 200);
}

/** 进度条重新从头走：改时长要重启动画，光改变量浏览器不会买账。 */
function restartToastFill(el, ttl) {
  el.style.setProperty('--toast-ttl', `${ttl}ms`);
  const fill = el.querySelector('.toast-fill');
  if (!fill) return;
  fill.style.animation = 'none';
  void fill.offsetWidth;
  fill.style.animation = '';
}

/**
 * 排一次倒计时。`keepHold` 是给重复提示用的：鼠标正压在这条上时只换进度条，
 * 不要重新上闹钟。新插入的那条不走这一步 —— 元素刚落进 DOM 时 :hover 还没算准，
 * 万一把自己判成悬停又收不到 mouseenter，就再也消失不了了。
 */
function armToast(el, ttl, keepHold = false) {
  clearTimeout(el._toastTimer);
  clearTimeout(el._toastRemove);
  el.classList.remove('out');
  el._ttl = ttl;
  el._remaining = ttl;
  el._deadline = Date.now() + ttl;

  const hovering = keepHold && el.matches(':hover');
  el.classList.toggle('hold', hovering);
  restartToastFill(el, ttl);
  if (hovering) return;

  el._toastTimer = setTimeout(() => dismissToast(el), ttl);
}

function holdToast(el) {
  if (!el._toastTimer) return;
  clearTimeout(el._toastTimer);
  el._toastTimer = null;
  el._remaining = Math.max(600, el._deadline - Date.now());
  el.classList.add('hold');
}

/** 松开悬停。文字还被选着就先别恢复 —— 正在复制的人手一抖就白选了。 */
function releaseToast(el, delay = 0) {
  clearTimeout(el._leaveTimer);
  el._leaveTimer = setTimeout(() => {
    if (!el.isConnected || el.matches(':hover')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && el.contains(sel.anchorNode)) return;
    resumeToast(el);
  }, delay);
}

function resumeToast(el) {
  if (el._toastTimer || !el.classList.contains('hold')) return;
  el.classList.remove('hold');
  el._deadline = Date.now() + el._remaining;
  el._toastTimer = setTimeout(() => dismissToast(el), el._remaining);
}

// 点别处清掉选区后，被选中的那条要能自己接着走完
document.addEventListener('selectionchange', () => {
  for (const el of els.toast?.children ?? []) {
    if (el.classList.contains('hold') && !el.matches(':hover')) releaseToast(el, 400);
  }
});

function toast(message, tone = 'ok', duration) {
  const stack = els.toast;
  if (!stack) return;
  const text = String(message ?? '');
  const ttl = toastDuration(text, duration);

  // 同一句话还在屏上：不再叠一条，只把它的倒计时重新算一遍。
  const dup = [...stack.children].find(
    (node) => node.dataset.text === text && node.dataset.tone === tone,
  );
  if (dup) {
    armToast(dup, ttl, true);
    return;
  }

  const el = document.createElement('div');
  el.className = `toast ${tone}`.trim();
  el.dataset.text = text;
  el.dataset.tone = tone;
  el.innerHTML = '<i class="toast-fill"></i><span class="toast-text"></span>';
  el.querySelector('.toast-text').textContent = text;
  el.addEventListener('mouseenter', () => holdToast(el));
  el.addEventListener('mouseleave', () => releaseToast(el, 260));
  stack.append(el);

  while (stack.children.length > TOAST_MAX_STACK) stack.firstElementChild.remove();
  armToast(el, ttl);
}

/**
 * 数据落盘失败的提示。
 *
 * 改动先落在内存里，写盘是异步的 —— 所以失败时那次操作早就返回成功了，
 * 拦不回来。能做的就是把原因说清楚，并且别重复刷屏：同一个错误只提示一次，
 * 等下一次真的写失败（时间戳变了）再提。
 */
let lastSaveErrorAt = 0;

function reportSaveState(save) {
  const error = save?.lastError;
  if (!error) {
    lastSaveErrorAt = 0;
    return;
  }
  if (error.at === lastSaveErrorAt) return;
  lastSaveErrorAt = error.at;

  const where = String(error.where ?? '').trim();
  toast(`没能写进 ${where || '数据库'}：${error.message}　改动还在内存里，会继续重试`, 'err', 6000);
}

/** 复制纯文本。局域网 http 下没有 clipboard API，退回 execCommand 老路子。 */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** 作品页地址：优先用后端给的 url，没有就按 pid 拼一个（小说走 novel 的路由）。 */
function recordLink(record) {
  if (!record) return '';
  if (record.url) return record.url;
  if (!record.pid) return '';
  return record.type === 'novel'
    ? `https://www.pixiv.net/novel/show.php?id=${record.pid}`
    : `https://www.pixiv.net/artworks/${record.pid}`;
}

async function copyLink(record) {
  const link = recordLink(record);
  if (!link) {
    toast('这个作品没有可复制的链接', 'warn');
    return;
  }
  const ok = await copyText(link);
  toast(ok ? '已复制作品链接' : '复制失败，请手动复制地址栏', ok ? 'ok' : 'warn');
}

/** 剪贴板只认 image/png，而本地原图多是 avif，所以统一过一遍 canvas 转码。 */
async function toPngBlob(blob) {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (out) => (out ? resolve(out) : reject(new Error('图片转码失败'))),
      'image/png',
    );
  });
}

/**
 * 把当前页图片塞进剪贴板，可以直接粘到聊天窗口或画图软件里。
 * 需要安全上下文（localhost 或 https）且浏览器支持写图，失败时退回复制链接，
 * 不让按钮看起来「点了没反应」。
 */
async function copyImage(record, page = 0) {
  if (!record) return;
  if (record.type === 'novel') {
    toast('小说没有图片，已改为复制链接', 'warn');
    await copyLink(record);
    return;
  }

  try {
    const res = await fetch(fullImageUrl(record, page));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const png = await toPngBlob(await res.blob());
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    toast(Number(record.pages) > 1 ? `已复制第 ${page + 1} 页图片` : '已复制图片，可直接粘贴');
  } catch (err) {
    const ok = await copyText(recordLink(record));
    toast(
      ok ? `复制图片失败，已改为复制链接` : `复制失败：${err.message}`,
      'warn',
    );
  }
}

// ---------- 右键菜单 ----------

const CTX_MENU_GROUPS = [
  [
    { icon: 'copy', label: '复制 PID', run: (record) => copyPid(record) },
    { icon: 'link', label: '复制 pixiv 链接', run: (record) => copyLink(record) },
    { icon: 'photo', label: '复制图片', run: (record, page) => copyImage(record, page) },
    { icon: 'info', label: '复制作品信息', run: (record) => copyWorkInfo(record) },
    { icon: 'file', label: '复制本地文件路径', run: (record, page) => copyLocalPath(record, page) },
  ],
  [
    { icon: 'send', label: '分享到 Telegram（前 10 页）', run: (record) => shareToTelegram(record) },
    { icon: 'pages', label: '分享指定页…', run: (record) => openSharePicker(record) },
    { icon: 'folder', label: '在文件夹中显示', run: (record, page) => revealInFolder(record, page) },
  ],
];

const ctx = { record: null, page: 0 };
glassUI?.bindCardMenu(CTX_MENU_GROUPS, openLightbox);

async function copyPid(record) {
  const ok = await copyText(String(record.pid ?? ''));
  toast(ok ? `已复制 PID：${record.pid}` : '复制失败', ok ? 'ok' : 'warn');
}

/** 作品信息：标题 + 作者 + 链接，粘到聊天窗口里能直接看懂。 */
function workInfoText(record) {
  const lines = [record.title || '（无标题）'];
  if (record.author) lines.push(`作者：${record.author}`);
  const link = recordLink(record);
  if (link) lines.push(link);
  return lines.join('\n');
}

async function copyWorkInfo(record) {
  const ok = await copyText(workInfoText(record));
  toast(ok ? '已复制作品信息' : '复制失败', ok ? 'ok' : 'warn');
}

// ---------- 分享到 Telegram ----------

/** 上传是同步等的（服务器转码 + 上传），所以先挂一条长时效提示，出结果再换掉。 */
const SHARE_PENDING_MS = 90000;

// 与阅读器一致，保留浏览器的原生 Tab 顺序。只在首尾和重建后焦点丢失时接管。
function cycleDialogFocus(event, root) {
  if (event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  const controls = [...root.querySelectorAll(
    'button:enabled:not([tabindex="-1"]), input:enabled, select:enabled, textarea:enabled, a[href], video[controls], [tabindex="0"]',
  )].filter((el) => el.tabIndex >= 0 && !el.disabled && !el.closest('[inert], [hidden]') && el.getClientRects().length);
  const active = document.activeElement;
  if (!controls.includes(active) || active === (event.shiftKey ? controls[0] : controls.at(-1))) {
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
  }
}

function dismissToastByText(text) {
  const el = [...(els.toast?.children ?? [])].find((node) => node.dataset.text === text);
  if (el) dismissToast(el);
}

function shareLabel(record, pages) {
  if (record.type === 'novel') return '小说';
  if (record.type === 'ugoira') return '动图';
  // 没指定页码时实际发的是前 10 页，别照着总页数报数
  const count = pages ? pages.length : Math.min(Number(record.pages) || 1, SHARE_QUICK_PAGES);
  return count > 1 ? `${count} 页` : '单张';
}

/** 再次确认只属于原来那次打开和同一组页码，不能借给重开的窗口或快速分享。 */
const SHARE_ARM_MS = 20000;
let shareArm;
const sharePending = new Map();

/** 分享时间说人话：刚刚 / 12 分钟前 / 3 小时前 / 12-06 23:41。 */
function formatShareTime(ms) {
  const at = Number(ms) || 0;
  if (!at) return '之前';
  const diff = Date.now() - at;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  const d = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 分享一条作品。返回是否真的发出去了 —— 被「分享过」拦下来时返回 false，
 * 挑页弹窗据此决定要不要留着（不然用户得重新选一遍页）。
 */
async function shareToTelegram(record, pages) {
  if (!record?.pid) return false;

  const pid = String(record.pid);
  if (sharePending.has(pid)) return false;
  const sequence = pages ? shareState.sequence : 0;
  const selection = pages?.join(',') ?? '';
  const force = shareArm?.pid === pid && shareArm.sequence === sequence &&
    shareArm.selection === selection && Date.now() < shareArm.until;
  sharePending.set(pid, sequence);
  updateShareButtons(pid);
  const pending = `正在分享到 Telegram…（PID ${pid} · ${shareLabel(record, pages)}）`;
  toast(pending, '', SHARE_PENDING_MS);

  const payload = { pid: record.pid };
  // 1 基页码；不发这个字段就是服务端的「前 10 页」
  if (pages && pages.length > 0) payload.pages = pages;
  if (force) payload.force = true;

  try {
    const data = await postJson('/api/telegram/share', payload);
    dismissToastByText(pending);
    toast(data.message || '已分享到 Telegram', 'ok');
    if (shareArm?.pid === pid) shareArm = null;
    return true;
  } catch (err) {
    dismissToastByText(pending);

    if (err.status === 409 && err.data?.code === 'SHARED_BEFORE') {
      if (sequence && sequence !== shareState.sequence) {
        toast(`PID ${pid} 已分享过，本次没有重复发送`, 'warn');
        return false;
      }
      shareArm = { pid, sequence, selection, until: Date.now() + SHARE_ARM_MS };
      const when = formatShareTime(err.data.lastAt);
      const where = err.data.target ? `到 ${err.data.target}` : '';
      toast(`PID ${pid} ${when} 分享过${where}，再点一次确认`, 'warn');
    } else {
      toast(`分享失败：${err.message}`, 'warn');
    }
    return false;
  } finally {
    sharePending.delete(pid);
    updateShareButtons(pid);
  }
}

/* ── 挑页弹窗 ───────────────────────────────────────────
 * 页码一律 1 基（界面上「第 1 页」就是 1），跟参考项目 parsePageSelection 一致。 */

const SHARE_QUICK_PAGES = 10;
const shareState = { record: null, total: 0, selected: new Set(), sequence: 0, returnFocus: null };

function updateShareButtons(pid) {
  if (!shareState.record || String(shareState.record.pid) !== pid) return;
  const pending = sharePending.get(pid);
  // 可以关闭后重开另选页码，但同一作品的上次分享结束前不能再发。
  const locked = pending === shareState.sequence;
  if (locked && document.activeElement === els.shareGo) els.shareCancel.focus({ preventScroll: true });
  els.shareGrid.inert = locked;
  els.shareInput.disabled = locked;
  els.shareAll.disabled = els.shareFirst.disabled = els.shareClear.disabled = locked;
  els.shareGo.disabled = pending !== undefined || shareState.selected.size === 0;
  els.shareGo.textContent = pending !== undefined ? '分享中…' : '分享';
  els.shareCancel.textContent = locked ? '关闭' : '取消';
}

/**
 * `1,3,5-7` → 页码集合。
 *
 * 分隔符和范围写法照抄参考项目：ASCII/全角逗号、顿号、斜杠、空格都认，
 * 范围超过 200 页直接丢掉（那是手滑写了 1-9999，不是真的要发）。
 */
function parsePageSelection(text, total) {
  const picked = new Set();
  for (const token of String(text ?? '').split(/[\s,，、/]+/)) {
    if (!token) continue;

    const single = /^(\d{1,4})$/.exec(token);
    if (single) {
      const page = Number(single[1]);
      if (page >= 1 && page <= total) picked.add(page);
      continue;
    }

    const range = /^(\d{1,4})-(\d{1,4})$/.exec(token);
    if (!range) continue;
    const from = Number(range[1]);
    const to = Number(range[2]);
    if (Math.abs(to - from) > 200) continue;
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
      if (i >= 1 && i <= total) picked.add(i);
    }
  }
  return picked;
}

/** 页码集合 → `1-3,5` 这样的紧凑写法，方便人看也方便再编辑。 */
function formatPageSelection(pages) {
  const sorted = [...pages].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i];
    out.push(start === end ? String(start) : `${start}-${end}`);
  }
  return out.join(',');
}

/** 只改勾选状态和计数，不动输入框 —— 边打字边回写会把光标弹到末尾。 */
function paintShareSelection() {
  for (const cell of els.shareGrid.querySelectorAll('.share-cell')) {
    const selected = shareState.selected.has(Number(cell.dataset.page));
    cell.classList.toggle('on', selected);
    cell.setAttribute('aria-pressed', String(selected));
  }
  els.shareCount.textContent = `${shareState.selected.size} / ${shareState.total}`;
  updateShareButtons(String(shareState.record.pid));
}

function openSharePicker(record) {
  if (!record?.pid) return;

  const total = Math.max(1, Number(record.pages) || 1);
  // 没有分页可挑的直接走快速分享：单页作品、小说、动图都不该弹一个只有一格的网格
  if (record.type === 'novel' || record.type === 'ugoira' || total <= 1) {
    shareToTelegram(record);
    return;
  }

  if (els.shareModal.hidden) shareState.returnFocus = document.activeElement;
  shareState.sequence++;
  shareState.record = record;
  shareState.total = total;
  shareState.selected = new Set(
    Array.from({ length: Math.min(total, SHARE_QUICK_PAGES) }, (_, i) => i + 1),
  );

  els.shareSub.textContent =
    `${record.title_trans || record.title || record.pid} · 共 ${total} 页`;
  els.shareGrid.innerHTML = Array.from({ length: total }, (_, i) => {
    const page = i + 1;
    const src = `/api/thumb/${record.pid}/${i}?w=200&v=${record._thumbV ?? thumbUrlVersion}`;
    return `<button type="button" class="share-cell" data-page="${page}" title="第 ${page} 页" aria-label="第 ${page} 页">` +
      `<img loading="lazy" src="${src}" alt="">` +
      `<span>${page}</span></button>`;
  }).join('');

  els.shareHint.hidden = true;
  els.shareInput.value = formatPageSelection(shareState.selected);
  paintShareSelection();
  els.shareModal.hidden = false;
  els.shareInput.focus({ preventScroll: true });
  els.shareInput.select();
}

function closeSharePicker() {
  if (els.shareModal.hidden) return;
  const opener = shareState.returnFocus;
  shareState.sequence++;
  els.shareModal.hidden = true;
  shareState.record = null;
  shareState.returnFocus = null;
  if (opener?.isConnected && opener !== document.body && !opener.closest('[hidden], [inert]')) {
    opener.focus({ preventScroll: true });
  } else if (!els.lightbox.hidden) els.lbShare.focus({ preventScroll: true });
}

async function submitShare() {
  const { record, sequence } = shareState;
  if (!record || shareState.selected.size === 0) return;
  const pages = [...shareState.selected].sort((a, b) => a - b);
  // 被「分享过」拦下来时把弹窗留着：用户不用重新挑一遍页，再点一次即可
  if (await shareToTelegram(record, pages) && shareState.sequence === sequence) closeSharePicker();
}

els.shareGrid.addEventListener('click', (event) => {
  const cell = event.target.closest('.share-cell');
  if (!cell) return;
  const page = Number(cell.dataset.page);
  if (shareState.selected.has(page)) shareState.selected.delete(page);
  else shareState.selected.add(page);
  els.shareInput.value = formatPageSelection(shareState.selected);
  paintShareSelection();
});

els.shareInput.addEventListener('input', () => {
  shareState.selected = parsePageSelection(els.shareInput.value, shareState.total);
  paintShareSelection();
});

els.shareFirst.addEventListener('click', () => {
  const take = Math.min(shareState.total, SHARE_QUICK_PAGES);
  shareState.selected = new Set(Array.from({ length: take }, (_, i) => i + 1));
  els.shareInput.value = formatPageSelection(shareState.selected);
  paintShareSelection();
});

els.shareAll.addEventListener('click', () => {
  shareState.selected = new Set(Array.from({ length: shareState.total }, (_, i) => i + 1));
  els.shareInput.value = formatPageSelection(shareState.selected);
  paintShareSelection();
});

els.shareClear.addEventListener('click', () => {
  shareState.selected = new Set();
  els.shareInput.value = '';
  paintShareSelection();
});

els.shareClose.addEventListener('click', closeSharePicker);
els.shareCancel.addEventListener('click', closeSharePicker);
els.shareGo.addEventListener('click', submitShare);

els.shareModal.addEventListener('click', (event) => {
  if (event.target === els.shareModal) closeSharePicker();
});

async function copyLocalPath(record, page) {
  try {
    const data = await api(`/api/localpath/${encodeURIComponent(record.pid)}/${page}`);
    const ok = await copyText(data.path);
    toast(ok ? `已复制路径：${data.name}` : '复制失败', ok ? 'ok' : 'warn');
  } catch {
    toast('本地还没有这个文件', 'warn');
  }
}

async function revealInFolder(record, page) {
  try {
    await api('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: record.pid, page }),
    });
  } catch {
    toast('本地还没有这个文件', 'warn');
  }
}

function openContextMenu(record, page, clientX, clientY) {
  if (!record || !els.ctxMenu) return;
  ctx.record = record;
  ctx.page = Math.max(0, Number(page) || 0);

  els.ctxMenu.innerHTML = CTX_MENU_GROUPS.map(
    (group, gi) =>
      (gi ? '<div class="ctx-sep"></div>' : '') +
      group
        .map(
          (item, ii) =>
            `<button type="button" class="ctx-item" role="menuitem" data-g="${gi}" data-i="${ii}">` +
            `${escapeHtml(item.label)}</button>`,
        )
        .join(''),
  ).join('');

  els.ctxMenu.hidden = false;
  // 先渲染再量尺寸，超出视口的往回收
  const rect = els.ctxMenu.getBoundingClientRect();
  const x = Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8));
  const y = Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8));
  els.ctxMenu.style.left = `${x}px`;
  els.ctxMenu.style.top = `${y}px`;
}

function closeContextMenu() {
  if (!els.ctxMenu || els.ctxMenu.hidden) return;
  els.ctxMenu.hidden = true;
  ctx.record = null;
}

els.ctxMenu?.addEventListener('click', (event) => {
  const btn = event.target.closest('.ctx-item');
  if (!btn) return;
  const item = CTX_MENU_GROUPS[Number(btn.dataset.g)]?.[Number(btn.dataset.i)];
  const record = ctx.record;
  const page = ctx.page;
  closeContextMenu();
  if (item && record) item.run(record, page);
});

document.addEventListener('click', closeContextMenu);
document.addEventListener('scroll', closeContextMenu, true);
window.addEventListener('resize', closeContextMenu);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (!els.ctxMenu.hidden) closeContextMenu();
  else if (!els.shareModal.hidden) closeSharePicker();
  else if (!glassUI && accountUi.open) {
    setAccountPop(false);
    els.btnAccount.focus({ preventScroll: true });
  } else return;
  // 关闭上层后 hidden 已变化，不能让同一次 Escape 再落到查看器或阅读器。
  event.preventDefault();
  event.stopImmediatePropagation();
});

// 网格封面：卡片对象上挂着 _record
els.grid.addEventListener('contextmenu', (event) => {
  if (event.defaultPrevented) return;
  const card = event.target.closest('.card');
  if (!card?._record) return;
  event.preventDefault();
  openContextMenu(card._record, 0, event.clientX, event.clientY);
});

// 作品页：大图与右侧详情面板都能右键，页号取当前正在看的那一页
for (const el of [els.lbStage, els.lbPanel]) {
  el?.addEventListener('contextmenu', (event) => {
    if (el === els.lbStage && event.target !== els.lbImage) return;
    if (!lb.record) return;
    event.preventDefault();
    openContextMenu(lb.record, Math.max(0, Number(lb.index) || 0), event.clientX, event.clientY);
  });
}

// ---------- 设置应用 ----------

/** 只同步「是否在过滤」的视觉状态，不碰输入框内容。 */
function syncFilterActive() {
  const text = String(settings.defaultFilter ?? '').trim();
  const active = settings.filterEnabled && text !== '';

  els.filterEnabled.checked = settings.filterEnabled;
  glassUI?.refreshSwitch(els.filterEnabled);
  els.filterPill.classList.toggle('on', active);
  els.filterBox.classList.toggle('off', !settings.filterEnabled);
  els.btnFilter.classList.toggle('on', active);
  els.btnFilter.title = active
    ? `默认过滤器：${text}`
    : settings.filterEnabled
      ? '默认过滤器未设置'
      : '默认过滤器已停用';
}

/** 把默认过滤器的文本 / 展开状态同步到界面。 */
function syncFilterUI() {
  const text = String(settings.defaultFilter ?? '');
  // 正在这个框里打字时别回写，否则 trim 会把刚敲的尾随空格吃掉、光标也会跳
  if (document.activeElement !== els.defaultFilter && els.defaultFilter.value !== text) {
    els.defaultFilter.value = text;
    glassUI?.refreshField(els.defaultFilter);
  }
  els.filterBox.hidden = !settings.filterOpen;
  els.btnFilter.setAttribute('aria-expanded', String(Boolean(settings.filterOpen)));
  syncFilterActive();
}

/** 排序下拉与「换一批」按钮：选项可用性跟着当前视图走，值显示生效档位。 */
function syncSortUI() {
  const noFilter = isAllWorksView();
  for (const option of els.sortMode.options) {
    option.disabled = noFilter && BOOKMARK_SORTS.has(option.value);
  }
  const effective = effectiveSort();
  if (els.sortMode.value !== effective) els.sortMode.value = effective;
  glassUI?.refreshSort();
  els.btnReshuffle.hidden = effective !== 'random';
}

// 桌面可以并排常驻两栏。窄屏抽屉只在本页临时展开，不能把手机的
// 开关写回桌面偏好，也不能用桌面偏好决定是否刷新眼前的列表。
let openDrawer = '';
function sideOpen(side) {
  return glassUI?.compactSides.matches ? openDrawer === side : settings[side + 'Open'];
}

function syncSidePanels() {
  for (const [side, pane, button] of [
    ['left', els.sideLeft, els.btnLeft], ['right', els.sideRight, els.btnRight],
  ]) {
    const open = sideOpen(side);
    if (!open && side === 'left') invalidateSideActions();
    if (!open && pane.contains(document.activeElement)) button.focus({ preventScroll: true });
    pane.classList.toggle('collapsed', !open);
    button.classList.toggle('on', open);
    button.setAttribute('aria-expanded', String(open));
  }
  if (glassUI) {
    gridWrap.inert = !!openDrawer;
    document.body.toggleAttribute('data-glass-drawer', !!openDrawer);
  }
}

function applySettings({ rerender = true } = {}) {
  document.documentElement.style.setProperty('--card-w', `${settings.cardWidth}px`);

  syncSortUI();
  for (const btn of els.optRatio.querySelectorAll('button')) {
    btn.classList.toggle('on', btn.dataset.v === settings.ratio);
  }
  els.optWidth.value = String(settings.cardWidth);
  els.optWidthVal.textContent = `${settings.cardWidth}px`;
  els.optShowOwnTags.checked = settings.showOwnTags;
  els.optShowTags.checked = settings.showTags;
  els.optShowRating.checked = settings.showRating;
  els.optAutoDownload.checked = settings.autoDownload;
  els.optOverlayInfo.checked = settings.overlayInfo;
  glassUI?.refreshOptions();
  // 信息叠在图上时，卡片高度只由图片决定，CSS 那边靠这个 class 切换
  const overlayChanged = document.body.classList.contains('overlay-info') !== !!settings.overlayInfo;
  if (overlayChanged && !rerender) remeasureGrid();
  document.body.classList.toggle('overlay-info', settings.overlayInfo);
  glassUI?.tagBlur?.(settings.overlayInfo && (settings.showOwnTags || settings.showTags));

  syncSidePanels();

  syncFilterUI();

  // 卡片外观变了，行高全部作废；只重画视口附近这些行
  if (rerender) {
    resetGridRender();
    scheduleGridPaint(true);
  }
}

// ---------- 筛选（来源 × 类型） ----------

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前，超过一个月给日期。 */
function formatWhen(iso) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 31) return `${days} 天前`;
  return new Date(at).toLocaleDateString('zh-CN');
}

/** 绝对时间，给 tooltip 用：2026-12-01 21:08。 */
function formatStamp(iso) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const d = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 当前筛选是否正好等于「已钉住」的那一组。
 *
 * 三样都要对上：来源、类型、只看关注（2026-12-08 起关注开关也归这里管）。
 * 存的全是「不限」= 没存过，这时候永远算「不是」，否则钉子会一直亮着、点下去却是清空。
 */
function filterDefaultMatches() {
  const savedSources = settings.filterSources ?? [];
  const savedTypes = settings.filterTypes ?? [];
  const savedFollowed = Boolean(settings.filterFollowed);
  // 「没筛」有几种写法：来源一个都没选、类型全选、关注开关关着。三样都等于不限才叫没存过。
  const sourcesAll = savedSources.length === 0;
  const typesAll = savedTypes.length === 0 || savedTypes.length === FILTER_TYPES.length;
  if (sourcesAll && typesAll && !savedFollowed) return false;
  const same = (saved, set) => saved.length === set.size && saved.every((value) => set.has(value));
  return same(savedSources, state.filters.sources) &&
    same(savedTypes, state.filters.types) &&
    savedFollowed === Boolean(settings.followedOnly);
}

/**
 * 把当前筛选钉住（再点一次取消）。
 *
 * 存「全选」等于没筛选，所以这种情况直接清空默认值 —— 否则下次打开会以为
 * 有个默认筛选在生效，其实什么都没有。取消只清「存下来的那一份」，
 * 不改当前画面上已有的选择（和来源 / 类型的行为一致）。
 */
function saveFilterDefault() {
  if (filterDefaultMatches()) {
    settings.filterSources = [];
    settings.filterTypes = [];
    settings.filterFollowed = false;
    saveSettings();
    renderFilters();
    toast('已取消默认筛选');
    return;
  }

  const sources = [...state.filters.sources];
  const types = [...state.filters.types];
  // 来源不限 = 一个都没选（二选一里两个都不选）；类型全选也等于不限；
  // 关注开关单独看 —— 只有它关着才算「全部」
  const isAll = sources.length === 0 && (types.length === 0 || types.length === FILTER_TYPES.length) &&
    !settings.followedOnly;
  settings.filterSources = isAll ? [] : sources;
  settings.filterTypes = isAll ? [] : types;
  settings.filterFollowed = isAll ? false : Boolean(settings.followedOnly);
  saveSettings();
  renderFilters();
  toast(isAll ? '已清空默认筛选' : '已设为默认筛选');
}

/**
 * 顶栏「存为默认」的大头针。
 *
 * 2026-12-08 从星号换成针：星在这套界面里是评分，含义打架；「把筛选钉住」用针更直白。
 * 2026-12-09 换成斜插姿态并左右镜像：原来直立的版本太板正。路径是 Material 的 push_pin，
 * 先缩到 16 格里（scale .62，绕 12,12 这个原图中心），再旋转 -35°；
 * **镜像写在旋转左边**（transform 从右往左作用），所以是「斜起来的针再整体左右翻」，不是「翻完再斜」。
 * 已钉住用实心、未钉住用描边 —— **形状本身能区分**，别只靠颜色。
 */
const PIN_PATH =
  'M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z';
const PIN_SHAPE = `<g transform="translate(8 8) scale(-1 1) rotate(-35) scale(.62) translate(-12 -12)"><path d="${PIN_PATH}"/></g>`;
const ICON_PIN = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor">${PIN_SHAPE}</svg>`;
const ICON_PIN_OFF = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round">${PIN_SHAPE}</svg>`;

/**
 * 顶栏的「只看关注」（2026-12-08 从作者面板挪上来）。
 *
 * 它只管「看什么」：网格按关注关系筛（`follow=yes`，查询层现成的 `follow:`），
 * 左栏作者列表跟着收窄。抓取范围那边的收敛照旧读同一个 settings.followedOnly。
 * 三个刷新都上来 —— 网格、左栏、右栏标题（isFiltered）都看这个状态。
 */
function toggleFollowedOnly() {
  settings.followedOnly = !settings.followedOnly;
  saveSettings();
  renderFilters();
  syncSortUI(); // 右栏「当前筛选 / 全部收藏」与收藏顺序档位的可用性都看 isFiltered()
  reloadAll();
  // 左栏收起时不用重拉（展开时补刷，见 btnLeft 的处理）；开着才跟着收回列表并定位
  if (sideOpen('left')) loadSidePanel({ locateAuthor: true });
}

function renderFilters() {
  const groups = [
    { dim: 'sources', items: FILTER_SOURCES, hint: '两项都不选时包含未收藏作品' },
    { dim: 'types', items: FILTER_TYPES, hint: '可多选，不选时显示全部类型' },
  ];

  const saved = filterDefaultMatches();
  const followed = Boolean(settings.followedOnly);

  const pinTitle = saved ? '取消默认筛选' : '将来源、类型和关注状态设为默认';

  // 两组各一块，看着就是「来源一组、类型一组」；不给组名也不给数字，
  // 顶栏一行要省地方，按钮上的数也一直在变，看着反而吵。
  // 「只看关注」自己一枚、不进任何 .sc-group：它不是第三档筛选，
  // 而是让整块范围收窄到关注的人，所以单独一圈边。
  // 筛选项固定。保留按钮、键盘焦点、横向滚动位置和正在回弹的玻璃。
  const create = !els.scopeBar.childElementCount;
  if (create) {
    els.scopeBar.innerHTML =
      groups
        .map(
          (group) =>
            `<div class="sc-group">${group.items
              .map((item) =>
                `<button type="button" class="sc-btn" data-dim="${group.dim}" data-v="${item.v}"
                  title="${group.hint}">${escapeHtml(item.label)}</button>`,
              )
              .join('')}</div>`,
        )
        .join('') +
      '<button type="button" class="sc-follow" title="同时筛选作品和作者列表">只看关注</button>' +
      '<button type="button" class="sc-save"><span class="sc-pin-art" aria-hidden="true"></span></button>';
  }
  const mark = (button, on) => {
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  };
  for (const button of els.scopeBar.querySelectorAll('.sc-btn')) {
    mark(button, state.filters[button.dataset.dim].has(button.dataset.v));
  }
  mark(els.scopeBar.querySelector('.sc-follow'), followed);
  const pin = els.scopeBar.querySelector('.sc-save');
  if (pin.getAttribute('aria-pressed') !== String(saved)) {
    mark(pin, saved);
    pin.title = pinTitle;
    pin.setAttribute('aria-label', pinTitle);
    pin.querySelector('.sc-pin-art').innerHTML = saved ? ICON_PIN : ICON_PIN_OFF;
  }
  if (create) glassUI?.mountScopes();
}

/**
 * 切一个按钮。不重置作者 / 标签 / 搜索 —— 那两个是另外的维度，
 * 用户要的正是「这个作者 + 私密」这种组合，撞空就照实显示 0 条。
 */
function toggleFilter(dim, value) {
  const set = state.filters[dim];
  const wasOn = set.has(value);

  // 两个维度都是普通多选。「来源」那组虽然只有两个，但三态是刻意的：
  // 都不选 = 不筛收藏（连未收藏的作品一起看）；只要选了（一个或两个）都是只看收藏。
  if (wasOn) {
    set.delete(value);
  } else {
    set.add(value);
  }
  renderFilters();
  syncSortUI(); // 来源变了可能进出「无筛选视图」，收藏顺序档位的可用性与生效值要跟着换
  // 列表先发、面板后发：两路并发，但服务端单线程，先发的那一路先算，
  // 别让左栏的标签聚合把网格挤到后面去。
  // 左栏收起时根本没有人在看这份列表，就别去算那一次全池聚合了 ——
  // 展开时统一补刷（见 btnLeft 的点击处理）。
  // reloadAll → loadPage(true) 里已经强制重算页数账，这里不用再补一次
  reloadAll();
  // 切来源 / 类型会让左栏整列重拉并回到顶部，把正在看的作者顶出视口 ——
  // 拉回来之后把它滚回中间（列表里没有这个人就保持不动）
  if (sideOpen('left')) loadSidePanel({ locateAuthor: true });
}

/**
 * 更新关注列表。
 *
 * 公开关注和悄悄关注是两个独立列表，各要翻十几页（每页 100、页间 2 秒 + 抖动），
 * 整轮一两分钟，所以改成后台任务：面板里给一行进度（两个列表各占一半），
 * ↻ 只转箭头本身；跑起来时再点一下就是停止，停下不会写入半份列表。
 */
let followsRunning = false;
let followsWasRunning = false;
let followsSettledAt = 0;

function renderFollowsSync(job) {
  if (!job) {
    // 旧后端没有这个快照字段：别让箭头一直转（重启后端后走下面那套）
    els.followsRefresh.classList.remove('busy');
    return;
  }

  const running = Boolean(job.running);
  followsRunning = running;
  if (running) followsWasRunning = true;

  els.followsRefresh.classList.toggle('busy', running);
  els.followsRefresh.title = running
    ? '停止更新，保留原关注列表'
    : '更新关注列表（每天自动更新）';

  els.followsSyncWrap.hidden = !running || state.sidePanel !== 'authors';
  if (running) {
    const phaseLabel =
      job.phase === 'private' ? '悄悄关注' : job.phase === 'write' ? '写入' : '公开关注';
    if (!job.listTotal) {
      els.followsSyncText.textContent = `更新关注 · ${phaseLabel} 准备中`;
      els.followsSyncFill.style.width = job.phase === 'private' ? '50%' : '0%';
    } else {
      const fraction = Math.min(1, job.fetched / job.listTotal);
      const percent = job.phase === 'private' ? 50 + fraction * 50 : job.phase === 'write' ? 100 : fraction * 50;
      const pageNo = Math.max(1, Math.min(job.page, job.pages));
      const page = job.pages > 1 ? ` · 第 ${pageNo}/${job.pages} 页` : '';
      els.followsSyncText.textContent = `更新关注 · ${phaseLabel} ${job.fetched}/${job.listTotal}${page}`;
      els.followsSyncFill.style.width = `${percent.toFixed(1)}%`;
    }
    return;
  }

  // 只对「这次看着它跑完」的轮次提示；页面刚打开时别把上次的结果再弹一遍
  if (!followsWasRunning || !job.finishedAt || job.finishedAt === followsSettledAt) return;
  followsWasRunning = false;
  followsSettledAt = job.finishedAt;

  if (job.stopped) {
    toast('已停止更新关注列表，本地列表没有改动', 'warn', 3200);
    return;
  }
  if (job.error) {
    toast(`更新关注列表失败：${job.error}`, 'err', 4000);
    return;
  }

  state.followsTotal = Number(job.total) || state.followsTotal;
  toast(
    `关注列表已更新：${job.total} 位（公开 ${job.publicCount} / 悄悄 ${job.privateCount}）`,
    'ok',
    3200,
  );
  // 关注关系变了：带 follow: 条件的网格、只看关注的左栏都要重拉
  reloadAll();
  if (sideOpen('left') && state.sidePanel === 'authors') loadSidePanel({ silent: true });
}

els.followsRefresh.addEventListener('click', async () => {
  if (followsRunning) {
    try {
      await api('/api/follows/stop', { method: 'POST' });
    } catch {
      /* 停止失败不打断界面 */
    }
    return;
  }

  els.followsRefresh.classList.add('busy');
  try {
    await api('/api/follows/sync', { method: 'POST' });
    // 极小概率下整轮在第一次轮询前就结束，先记下「这次是用户主动开的」好弹结果
    followsWasRunning = true;
    startPolling();
  } catch (err) {
    els.followsRefresh.classList.remove('busy');
    toast(err.message || '更新关注列表失败', 'err', 4000);
  }
});

els.scopeBar.addEventListener('click', (event) => {
  if (event.target.closest('.sc-save')) {
    saveFilterDefault();
    return;
  }
  // 「只看关注」是单独的开关，不是第三个筛选维度：网格和左栏一起收窄
  if (event.target.closest('.sc-follow')) {
    toggleFollowedOnly();
    return;
  }
  const btn = event.target.closest('.sc-btn');
  if (!btn) return;
  toggleFilter(btn.dataset.dim, btn.dataset.v);
});

els.authorSort.addEventListener('change', () => {
  settings.authorSort = els.authorSort.value === 'score' ? 'score' : 'count';
  saveSettings();
  renderAuthors();
});

// ---------- 左栏 ----------

function renderSideTabs() {
  for (const btn of els.sideTabs.querySelectorAll('button[data-panel]')) {
    btn.classList.toggle('active', btn.dataset.panel === state.sidePanel);
  }
  glassUI?.refreshTabs();
}

// 换类别 / 换面板时可能有多个请求同时在飞，只让最后一次的结果落地
let sidePanelSeq = 0;

// 用实际请求区分列表范围。收起左栏时切换来源或从封面跳转到作者，
// 面板种类与已显示的数据可能已经不一致，重新打开时不能沿用那份列表。
function sidePanelUrl() {
  const scope = scopeParams().toString();
  if (state.sidePanel === 'authors') return `/api/authors?${scope}${settings.followedOnly ? '&followed=1' : ''}`;
  const include = settings.tagIncludeWork ? '&include=1' : '';
  // 冷门作品标签的门槛交给服务端过滤，避免先传输和解析整份列表。
  return `/api/tags?${scope}${include}&minWork=${Number(settings.tagMinWork) || 0}`;
}

function sidePanelReady(panel) {
  return state.sidePanel === panel && sidebarView.source === sidePanelUrl();
}

/**
 * 拉左栏数据（标签或作者）。成功返回 true，失败返回 false，过期请求不返回值。
 *
 * `silent` 用于「列表已经有一份、只是补刷」的场合（展开左栏时）：不清空、
 * 不跳回顶部，请求回来直接换数据重画。若收起期间筛选变了，或之前
 * 加载失败，则按首次请求显示加载状态。
 *
 * `locateAuthor` 用于「切来源 / 类型」：整列重拉会回到顶部，把当前选中的作者
 * 顶出视口，所以作者列表画完后把它滚回中间。**别挂到静默刷新上** ——
 * 抓取完成后的补刷如果也定位，用户在别处浏览会被拽回来。
 */
async function loadSidePanel({ silent = false, locateAuthor = false } = {}) {
  const seq = ++sidePanelSeq;
  const panel = state.sidePanel;
  const source = sidePanelUrl();
  const current = () => seq === sidePanelSeq && source === sidePanelUrl();
  silent = silent && sidebarView.source === source;
  if (!silent && panel === 'tags') state.special = null;

  renderSideTabs();
  // 「只看关注」是作者面板专属的，标签面板上藏起来
  els.authorFilter.hidden = panel !== 'authors';
  els.addAuthor.hidden = panel !== 'authors';
  // 还未取得调度状态时不要把“暂停”单独挂在空行上。
  els.autoFetchBar.hidden = panel !== 'authors' || !autoFetchLast;
  els.followsSyncWrap.hidden = panel !== 'authors' || !followsRunning;
  if (panel === 'authors') renderAuthorSort();
  els.tagIncludeWork.checked = settings.tagIncludeWork;
  els.onlyGroups.checked = settings.onlyGroups;
  els.hidePopularTags.checked = settings.hidePopularTags;
  els.tagMinWork.value = String(Number(settings.tagMinWork) || 0);
  // 门槛只管「作品标签」；不含作品标签时整个列表都是自己打的标签，这一项没有意义
  els.tagMinWork.disabled = !settings.tagIncludeWork;
  for (const field of [els.tagIncludeWork, els.onlyGroups, els.hidePopularTags, els.tagMinWork]) {
    glassUI?.refreshField(field);
  }
  renderRatingFilter();
  renderSpecialFilter();
  applyTagPanelVisibility();

  // 换面板 / 换来源时回到顶部，旧的高度缓存保留（按 key 命中，不会串行）
  if (!silent) {
    sidebarView.items = [];
    sidebarView.layout = null;
    sidebarView.source = null;
    els.sideList.scrollTop = 0;
    els.sideList.innerHTML = '<div class="side-empty" role="status">加载中…</div>';
  }

  try {
    // 连续评分之间发起的查询可能只读到中间值。只等作者列表相关的写入，
    // 读取期间又有改分就丢弃这份快照，不能把旧响应写进同 ID 的新对象。
    let data;
    for (;;) {
      if (panel === 'authors' && artistRatingWrites.size) {
        await Promise.all([...artistRatingWrites.values()].map((entry) => entry.request));
        if (!current()) return;
        continue;
      }
      const version = artistRatingVersion;
      data = await api(source);
      if (!current()) return;
      if (panel !== 'authors' || version === artistRatingVersion) break;
    }
    sidebarView.source = source;
    if (panel === 'authors') {
      state.authors = data.authors;
      renderAuthors();
      // 定位放在并发保护之后，免得对着过期列表滚；找不到这一行（被新范围筛掉）就不动
      if (locateAuthor && state.authorId) scrollSidebarToAuthor(state.authorId);
    } else {
      state.tags = data.tags;
      state.groupSummaries = data.groups ?? [];
      state.tagGroups = state.groupSummaries.map((group) => ({ id: group.id, tags: [...group.tags] }));
      // 未评分 / 未打标签 / 各分值的作品数：跟来源走，和标签计数同一次请求带回来。
      // loaded 用来区分「还没拿到」和「真的是 0」
      state.special = { unrated: 0, untagged: 0, ratings: {}, ...(data.special ?? {}), loaded: true };
      renderRatingFilter(); // tooltip 里的作品数要等这次请求回来才准
      renderSpecialFilter();
      renderTags();
    }
    return true;
  } catch (err) {
    if (!current()) return;
    // 静默刷新失败就留着旧列表，别把能看的东西换成一句报错
    if (!silent) {
      sidebarView.items = [];
      sidebarView.layout = null;
      sidebarView.source = null;
      const retry = glassUI ? 'lg-action' : 'bm-btn';
      els.sideList.innerHTML = `<div class="side-empty">
        <p role="status">加载失败：${escapeHtml(err.message)}</p>
        <button type="button" class="${retry}" data-retry-side>重试</button>
      </div>`;
    }
    return false;
  }
}

/* ── 侧栏虚拟列表 ──────────────────────────────────────────
 * 作者和标签都可能上千条，一次性塞进 DOM 会卡住面板。这里只渲染视口附近的一小段，
 * 用上下两个占位块撑起预估的总高度，滚动条从第一帧起就能跨区跳转。
 *
 * 每项高度在渲染后实测并缓存（组展开/折叠用不同的 key），所以折叠组、展开组、
 * 头像行混在一起也能算准；滚动时高度变了会同步修正占位块，必要时把 scrollTop
 * 拉回原来的锚点，避免列表内容跳一下。
 */

const sidebarView = {
  items: [],
  heights: new Map(),
  source: null,
  empty: '',
  version: 0,
  layout: null,
  frame: 0,
};

function sidebarItemHtml(item) {
  if (item.kind === 'head') {
    return `<div class="side-group-head"><span class="label">${escapeHtml(item.data.label)}</span><span class="n">${item.data.count}</span></div>`;
  }
  if (item.kind === 'author') return authorRowHtml(item.data);
  if (item.kind === 'group') return groupCardHtml(item.data.group, item.data.expanded, item.data.filtering);
  return tagRowHtml(item.data, item.showBadge);
}

/**
 * 作者行的星星：和作品评分同一个组件 —— 5 颗、每颗 2 分、支持半颗。
 * 不再单画一排 10 颗小星，那套和作品评分的交互（点半边）本来就不一致。
 */
function authorStarsHtml(a) {
  const score = Number(a.score) || 0;
  const stars = starsHtml(score, { small: true, clear: false, decoration: !!glassUI, attrs: ` data-real="${score}"` });
  if (!glassUI) return `<span class="as-stars">${stars}</span>`;
  // 半星为一步。整行只有一个评分焦点，鼠标仍可直接点星星的左右两半。
  return `<span class="as-stars" role="slider" tabindex="0"
    aria-label="${escapeHtml(a.name || a.author_id)} 的评分" aria-valuemin="0" aria-valuemax="10"
    aria-valuenow="${score}" aria-valuetext="${score ? score + ' 分' : '未评分'}">${stars}</span>`;
}

// 作者 ID 决定要显示谁。缓存缺失时会用当前账号补抓头像和资料，需另带发起页的账号。
function avatarUrl(authorId) {
  const uid = pageAccount === '-' ? '' : encodeURIComponent(pageAccount);
  return `/api/avatar/${encodeURIComponent(authorId)}?uid=${uid}`;
}

// 行内名称、评分和操作菜单是三个独立的操作，不能互相嵌套。
function sideName(text, style = '', selected) {
  const name = escapeHtml(text);
  if (!glassUI) return `<span class="name"${style}>${name}</span>`;
  const pressed = selected === undefined ? '' : ` aria-pressed="${selected}"`;
  return `<button type="button" class="name"${style}${pressed}>${name}</button>`;
}

function sideMenuAttrs(label) {
  return `aria-label="${escapeHtml(label)}" aria-haspopup="menu" aria-expanded="false"`;
}

function authorRowHtml(a) {
  const score = Number(a.score) || 0;
  // 评分不再写成数字：名字本身的颜色就是分数（见 style.css 里 .name.sN）。
  // 一行里再塞一个金色小数字太吵，而颜色扫一眼就能分出高低。
  const fetched = Boolean(a.last_sync);
  // 名字的颜色就是分数：直接用作品评分那套色阶，10 分再补一层辉光
  const nameStyle = score > 0 ? ` style="color:${ratingColor(score, 'author')}${ratingGlow(score)}"` : '';

  // 作品数用 works（全库，含未收藏），行内角标用筛选后的收藏数 count。
  // 单行展开评分时长名可能省略，保留完整名称供悬停查看。
  const tip = [`${Number(a.works) || 0} 件作品`];
  if (glassUI && a.name) tip.push(a.name);
  if (a.followPrivate) tip.push('悄悄关注（别人看不到）');
  tip.push(fetched ? `上次抓取 ${formatStamp(a.last_sync)}（${formatWhen(a.last_sync)}）` : '还没抓过全部作品');
  tip.push(a.next_check_at ? `下次计划 ${formatStamp(a.next_check_at)}` : '下次计划：未安排');

  return `
    <div class="side-item${a.author_id === state.authorId ? ' active' : ''}"
         data-author="${escapeHtml(a.author_id)}" title="${escapeHtml(tip.join('\n'))}">
      <img class="avatar" src="${avatarUrl(a.author_id)}" loading="lazy" alt="">
      <span class="name-wrap">
        ${sideName(a.name, nameStyle, a.author_id === state.authorId)}
        ${fetched ? '' : '<span class="fetch-dot" aria-hidden="true"></span>'}
      </span>
      <span class="grow"></span>
      ${authorStarsHtml(a)}
      <span class="cnt" title="${a.count} 个收藏">${a.count}</span>
      <button type="button" class="author-more" data-author-more="${escapeHtml(a.author_id)}"
              title="作者菜单" ${sideMenuAttrs(`作者菜单 · ${a.name || a.author_id}`)}>⋯</button>
    </div>`;
}

// 侧栏、详情、账号按钮和账号菜单共用补图逻辑。占位立即返回，慢请求留在后台。
const probePendingAvatar = createAvatarMonitor(async (src) => {
  const res = await fetch(src, { cache: 'no-store', method: 'HEAD', signal: AbortSignal.timeout(5000) });
  if (!res.ok) return 'error';
  if (res.headers.get('X-Avatar') === 'ready') return 'ready';
  return res.headers.get('X-Avatar-Job') || 'idle';
});

document.addEventListener('load', (event) => {
  const img = event.target;
  if (img.tagName === 'IMG' && img.getAttribute('src')?.startsWith('/api/avatar/')) {
    probePendingAvatar(img);
  }
}, true);

function reprobeAvatars() {
  for (const img of document.querySelectorAll('img[src^="/api/avatar/"]')) probePendingAvatar(img);
}

/** 找到起点不超过 value 的最后一项。侧栏查数组，网格按需查询偏移。 */
function findSlot(count, offset, value) {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offset(mid) <= value) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// 每份列表只累计一次估值。之后复用网格的稀疏索引记实测差值，
// 即使一次拖过几万行，也只需要查找视口和测量可见的十几行。
function createSidebarLayout(items, heights) {
  const base = new Float64Array(items.length + 1);
  for (let i = 0; i < items.length; i += 1) {
    base[i + 1] = base[i] + (heights.get(items[i].key) ?? items[i].estimate);
  }
  const corrections = createGridHeights(items.length);
  const offset = (i) => base[i] + corrections.offset(i, 0, 0);
  function measure(i, height) {
    if (!height) return false;
    const key = items[i].key;
    const last = heights.get(key);
    if (last !== undefined && Math.abs(last - height) <= 0.5) return false;
    heights.set(key, height);
    const delta = height - (base[i + 1] - base[i]);
    if (!delta && !corrections.measured.has(i)) return false;
    corrections.measure(i, delta);
    return true;
  }
  return { offset, measure, range: null, resize: false };
}

function sidebarRowsHtml(items, start, end) {
  const chunks = [];
  for (let i = start; i < end; i += 1) {
    chunks.push(
      `<div class="vitem" data-vkey="${escapeHtml(items[i].key)}">${sidebarItemHtml(items[i])}</div>`,
    );
  }
  return chunks.join('');
}

function replaceSidebarRows(box, items, start, end) {
  const active = glassUI && box.contains(document.activeElement) ? document.activeElement : null;
  const row = active?.closest('.vitem');
  const actions = 'button,[role=slider]';
  const index = row ? [...row.querySelectorAll(actions)].indexOf(active) : -1;
  box.innerHTML = '<div class="vpad"></div>' + sidebarRowsHtml(items, start, end) + '<div class="vpad"></div>';
  if (index < 0) return;
  // 折叠和展开分开缓存行高，焦点仍属于同一个展开按钮。其余操作
  // 只在同一行的同一个目标上恢复，不能跟随虚拟位置转到别的作者或标签。
  const toggle = active.dataset.toggleGroup;
  const next = toggle !== undefined
    ? box.querySelector(`[data-toggle-group="${CSS.escape(toggle)}"]`)
    : box.querySelector(`[data-vkey="${CSS.escape(row.dataset.vkey)}"]`)?.querySelectorAll(actions)[index];
  if (next && next.className === active.className &&
      next.closest('[data-tag]')?.dataset.tag === active.closest('[data-tag]')?.dataset.tag) return next;
}

// 预渲染行可能仍在 DOM 中。手动滚动和按评分重新排序都可能把评分控件
// 移出视口，此后方向键不应继续改分。
function focusSidebarRow(box, target) {
  const rect = target.getBoundingClientRect();
  const clip = box.getBoundingClientRect();
  if (rect.bottom <= clip.top || rect.top >= clip.bottom) target = els.sideLeft;
  if (target !== document.activeElement) target.focus({ preventScroll: true });
}

function paintSidebar() {
  const box = els.sideList;
  const { items, empty } = sidebarView;
  // 面板收起时量不到高度。请求尚未完成时不能覆盖加载或失败提示。
  if (!box.clientHeight || !sidebarView.source) return;
  if (!items.length) {
    box.innerHTML = `<div class="side-empty">${escapeHtml(empty || '没有内容')}</div>`;
    return;
  }

  const layout = sidebarView.layout ??= createSidebarLayout(items, sidebarView.heights);
  const { offset, range } = layout;
  const top = box.scrollTop;
  if (range && glassUI && box.contains(document.activeElement)) {
    focusSidebarRow(box, document.activeElement);
  }
  const first = findSlot(items.length, offset, top);
  const last = findSlot(items.length, offset, top + box.clientHeight);
  const start = Math.max(0, first - 4);
  const end = Math.min(items.length, last + 5);
  if (!layout.resize && range?.start === start && range.end === end) return;
  layout.resize = false;
  layout.range = { start, end };
  const firstTop = offset(first);
  // 首次拖到底部会把一整屏估值换成实测值。仍按首行补偿会把最后几行
  // 推出视口。仅在同一列表已滚到底时锚定末尾，换数据或从顶部起步不跟随。
  const atEnd = range && top > 0 && box.scrollHeight - box.clientHeight - top <= 1;

  // 同一份数据的重叠行保留原节点，不重新创建头像、评分控件和焦点。
  // 替换数据、切换筛选或跨区跳转时完整重画，不跨版本复用可操作的行。
  let restore;
  if (range && range.start < end && range.end > start) {
    const head = box.firstElementChild;
    const tail = box.lastElementChild;
    for (let i = range.start; i < start; i += 1) head.nextElementSibling.remove();
    for (let i = range.end; i > end; i -= 1) tail.previousElementSibling.remove();
    if (start < range.start) head.insertAdjacentHTML('afterend', sidebarRowsHtml(items, start, range.start));
    if (end > range.end) tail.insertAdjacentHTML('beforebegin', sidebarRowsHtml(items, range.end, end));
  } else {
    restore = replaceSidebarRows(box, items, start, end);
  }
  box.firstElementChild.style.height = `${offset(start)}px`;
  box.lastElementChild.style.height = `${offset(items.length) - offset(end)}px`;
  let changed = false;
  let i = start;
  for (let node = box.firstElementChild.nextElementSibling; i < end; i += 1, node = node.nextElementSibling) {
    if (layout.measure(i, node.getBoundingClientRect().height)) changed = true;
  }
  if (changed) {
    // 只有视口上方的预渲染行影响当前位置。两端占位的行都未参与测量。
    const delta = offset(first) - firstTop;
    if (atEnd) box.scrollTop = box.scrollHeight;
    else if (Math.abs(delta) > 0.5) box.scrollTop = top + delta;
    box.dispatchEvent(new Event('scroll'));
    scheduleSidebarPaint();
  }
  // 提前 focus 会触发布局，把较大的 scrollTop 截断到没有占位块的高度。
  if (restore) focusSidebarRow(box, restore);
}

function scheduleSidebarPaint() {
  if (sidebarView.frame) return;
  sidebarView.frame = requestAnimationFrame(() => {
    sidebarView.frame = 0;
    paintSidebar();
  });
}

function setSidebarItems(items, emptyText) {
  sidebarView.items = items;
  sidebarView.empty = emptyText;
  sidebarView.version += 1;
  sidebarView.layout = null;
  paintSidebar();
}

/**
 * 把左栏滚到某位作者那一行，位置居中。
 *
 * 列表是虚拟的，DOM 里只有视口附近那几项，所以不能 scrollIntoView ——
 * 只能拿「前面所有项的高度之和」自己算 scrollTop。没量过的项用 estimate，
 * 落地后 paintSidebar 会实测并把偏差补回去，视觉上不会跳。
 */
function scrollSidebarToAuthor(authorId) {
  const key = `a:${authorId}`;
  const items = sidebarView.items;
  const index = items.findIndex((item) => item.key === key);
  if (index < 0) return false;

  const box = els.sideList;
  if (!box.clientHeight) return false; // 左栏收起着，等展开后位置还在

  const { offset } = sidebarView.layout ??= createSidebarLayout(items, sidebarView.heights);
  const centered = (offset(index) + offset(index + 1) - box.clientHeight) / 2;
  // 头尾自然贴边：滚过头会被浏览器 clamp，但总高度这里自己算更稳（两端留白不同）
  const maxTop = Math.max(0, box.scrollHeight - box.clientHeight);
  box.scrollTop = Math.max(0, Math.min(centered, maxTop));
  paintSidebar(); // 立刻按新位置画一帧，不等滚动事件那一趟
  return true;
}

/**
 * 评分分组：一分一组，从 10 往下排，未评分的单独放最后（用户 2026-12-01 定的口径）。
 * 不按「9~10 / 7~8」这种档位合并 —— 相邻两分之间的差别正是打分时想区分的东西。
 */
const AUTHOR_SCORE_BUCKETS = [
  ...Array.from({ length: 10 }, (_, index) => {
    const value = 10 - index;
    return { key: String(value), label: `${value} 分` };
  }),
  { key: '0', label: '未评分' },
];

/** 分数直接当组键；越界或非数字按未评分处理。 */
function scoreBucketOf(score) {
  const value = Math.round(Number(score) || 0);
  return String(Math.max(0, Math.min(10, value)));
}

function renderAuthors() {
  if (!sidePanelReady('authors')) return;
  const filter = state.sideQuery.trim().toLowerCase();
  const list = filter ? state.authors.filter((a) => a.name.toLowerCase().includes(filter)) : state.authors;
  const estimate = glassUI?.sideHeights.row ?? 46;
  const authorItem = (a) => ({ kind: 'author', key: `a:${a.author_id}`, estimate, data: a });

  if (settings.authorSort !== 'score') {
    setSidebarItems(list.map(authorItem), '没有匹配的作者');
    return;
  }

  // 按档分组，组内分数从高到低；同分的按收藏数、再按名字，保证刷新前后顺序稳定。
  const buckets = new Map(AUTHOR_SCORE_BUCKETS.map((bucket) => [bucket.key, []]));
  for (const a of list) buckets.get(scoreBucketOf(Number(a.score) || 0)).push(a);

  const items = [];
  for (const bucket of AUTHOR_SCORE_BUCKETS) {
    const rows = buckets.get(bucket.key).sort(
      (x, y) =>
        (Number(y.score) || 0) - (Number(x.score) || 0) ||
        y.count - x.count ||
        x.name.localeCompare(y.name),
    );
    if (rows.length === 0) continue;
    items.push({ kind: 'head', key: `h:${bucket.key}`, estimate: 28, data: { label: bucket.label, count: rows.length } });
    for (const a of rows) items.push(authorItem(a));
  }

  setSidebarItems(items, '没有匹配的作者');
}

/**
 * 从卡片上点作者名进来时用：左栏切到作者页，并定位到这位作者。
 *
 * 搜索框里正打着字的话会把他筛掉（列表里根本没有那一行），所以先清空；
 * 「只看关注」是另一回事 —— 没关注的人不在列表里，此时只切面板不滚动，
 * 不去动她的筛选开关。
 */
async function focusAuthorInSidebar(authorId) {
  const target = String(authorId);

  if (state.sideQuery) {
    state.sideQuery = '';
    els.sideQuery.value = '';
    glassUI?.refreshField(els.sideQuery);
  }

  if (state.sidePanel === 'authors') {
    renderAuthors(); // 面板已经开着：不重拉，只重画（顺带把 active 挪过去）
  } else {
    state.sidePanel = 'authors';
    // 左栏收起着就别拉了，展开时统一补刷一次
    if (sideOpen('left')) await loadSidePanel();
    // 等请求期间又点了别的作者，这次就不用管了
    if (state.sidePanel !== 'authors' || String(state.authorId) !== target) return;
  }

  scrollSidebarToAuthor(target);
}

/** 顶栏那个排序按钮：当前是否按评分分组。 */
/** 作者面板的排序下拉：把设置里的值同步到控件上（换账号、刷新后都要对得上）。 */
function renderAuthorSort() {
  if (!els.authorSort) return;
  els.authorSort.value = settings.authorSort === 'score' ? 'score' : 'count';
  glassUI?.refreshField(els.authorSort);
}

/* ── 标签面板的显示过滤 ──────────────────────────────────
 * 两类标签不再出现在列表里：
 *   · 评分标签（n/10）—— 改由筛选框下方那排数字按钮承担，列表里再列一遍只是占地方；
 *   · 流行度标签（100users入り 之类）—— 可选隐藏。它们记录的是「这张图在站上有多火」，
 *     不是作品内容，翻标签找人时基本没用。
 *
 * 组的去重计数（union）不跟着扣：它统计的是「组内所有成员的作品合集」，
 * 隐藏某个成员只影响列表行，不改组本身的数目。
 *
 * 流行度标签的实际写法是「<标签名><数量>users入り」，前面经常还挂着作品标签：
 *   500users入り / 1000users入り / 10000users入り / 原神5000users入り
 * 所以只锚尾，不锚头 —— 早先写成 `^\d+users入り$` 时一个都匹配不上。
 */
const POPULAR_TAG_RE = /\d+\s*users入り$/i;

/** 「请整理 users 标签」这类元标签：不带数量，但同样是噪音，跟着流行度开关一起藏。 */
const POPULAR_META_RE = /^usersタグ整理推奨$/i;

function isPopularTag(tag) {
  const text = String(tag ?? '').trim();
  return POPULAR_TAG_RE.test(text) || POPULAR_META_RE.test(text);
}

function isTagHidden(tag) {
  if (ratingValueOfTag(tag)) return true;
  return Boolean(settings.hidePopularTags) && isPopularTag(tag);
}

/** 评分按钮行：1~10 十个按钮，点一下切换选中，多选按 OR 处理。 */
function renderRatingFilter() {
  const chosen = new Set(
    (Array.isArray(settings.ratingFilter) ? settings.ratingFilter : []).map(Number),
  );
  const counts = state.special?.ratings ?? {};
  const loaded = Boolean(state.special?.loaded);

  let html = '';
  for (let value = 1; value <= 10; value += 1) {
    const on = chosen.has(value);
    // 计数要等 /api/tags 回来才有；没回来就别往 tooltip 里写一个假的 0
    const countText = loaded ? ` · ${Number(counts[value]) || 0} 个作品` : '';
    html +=
      `<button type="button" class="rating-chip${on ? ' on' : ''}" data-rating="${value}"` +
      ` aria-pressed="${on ? 'true' : 'false'}" style="--rc:${ratingColor(value)}"` +
      ` title="${value}/10${countText}">${value}</button>`;
  }

  els.ratingFilter.innerHTML = html;
  glassUI?.applyForm(els.ratingFilter);
}

/** 特殊筛选：未评分 / 未打标签。两个开关互不影响，可以同时开（AND）。 */
function renderSpecialFilter() {
  const chosen = new Set(
    Array.isArray(settings.specialFilter) ? settings.specialFilter : [],
  );

  const rows = [
    { key: 'unrated', label: '未评分', count: state.special?.unrated ?? 0, hint: '无评分标签' },
    {
      key: 'untagged',
      label: '未打标签',
      count: state.special?.untagged ?? 0,
      hint: '无收藏标签或仅有评分',
    },
  ];

  els.specialFilter.innerHTML = rows
    .map((row) => {
      const on = chosen.has(row.key);
      // 同上：计数没拿到时先不写，避免开关旁边挂一个 0
      const cnt = state.special?.loaded ? `<span class="cnt">${row.count}</span>` : '';
      return (
        `<button type="button" class="special-chip${on ? ' on' : ''}" data-special="${row.key}"` +
        ` aria-pressed="${on ? 'true' : 'false'}"` +
        ` title="${row.hint}">${row.label}${cnt}</button>`
      );
    })
    .join('');
  glassUI?.applyForm(els.specialFilter);
}

/** 随面板切换 / 设置项开关显隐的那几个控件，统一在这里算一遍，免得散落各处。 */
function applyTagPanelVisibility() {
  const isTags = state.sidePanel === 'tags';
  const open = Boolean(settings.tagSettingsOpen);

  els.tagSettingsToggle.hidden = !isTags;
  els.tagSettingsToggle.classList.toggle('on', open);
  els.tagSettingsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');

  els.ratingFilter.hidden = !isTags;
  els.specialFilter.hidden = !isTags;
  els.tagSettings.hidden = !isTags || !open;

  els.tagIncludeWrap.hidden = !isTags || !open;
  els.onlyGroupsWrap.hidden = !isTags || !open;
  els.hidePopularWrap.hidden = !isTags || !open;
  els.tagMinWorkWrap.hidden = !isTags || !open;
}

function renderTags() {
  if (!sidePanelReady('tags')) return;
  const filter = state.sideQuery.trim().toLowerCase();
  const filtering = filter.length > 0;
  const heights = glassUI?.sideHeights ?? { row: 31, group: 40, inset: 6, member: 28 };

  // 筛选时退回扁平列表：点到哪个标签一目了然，也免得卡片在搜索过程中忽开忽合
  if (filtering && !settings.onlyGroups) {
    const list = state.tags.filter((t) => !isTagHidden(t.tag) && t.tag.toLowerCase().includes(filter));
    setSidebarItems(
      list.map((t) => ({
        kind: 'tag',
        key: `t:${t.tag}`,
        estimate: heights.row,
        data: t,
        showBadge: Boolean(t.group),
      })),
      '没有匹配的标签',
    );
    return;
  }

  // 按显示出来的去重计数排序（和标签行的 count 是同一个口径），
  // 成员计数之和只在并列时作次级参考
  const groups = state.groupSummaries
    .filter(
      (group) =>
        !filtering ||
        group.representative.toLowerCase().includes(filter) ||
        group.tags.some((tag) => !isTagHidden(tag) && tag.toLowerCase().includes(filter)),
    )
    .sort(
      (a, b) =>
        b.union - a.union || b.total - a.total || a.representative.localeCompare(b.representative, 'zh'),
    );

  // 组里的标签不再单独出现在扁平列表里，全部收进组卡片
  const tags = settings.onlyGroups ? [] : state.tags.filter((tag) => !tag.groupId && !isTagHidden(tag.tag));

  const entries = [];

  for (const group of groups) {
    // 成员全被隐藏的组不入列表：虚拟列表按 estimate 估算高度，
    // 留一个渲染为空串的项会让滚动位置算错
    const visibleMembers = group.members.filter((member) => !isTagHidden(member.tag));
    if (visibleMembers.length === 0) continue;

    const expanded = filtering || state.expandedGroups.has(group.id);
    entries.push({
      kind: 'group',
      sort: group.union,
      key: `g:${group.id}:${expanded ? visibleMembers.length : 0}`,
      estimate: heights.group + (expanded ? heights.inset + visibleMembers.length * heights.member : 0),
      data: { group, expanded, filtering },
    });
  }

  if (!settings.onlyGroups) {
    for (const tag of tags) {
      entries.push({ kind: 'tag', sort: tag.count, key: `t:${tag.tag}`, estimate: heights.row, data: tag });
    }
  }

  entries.sort((a, b) => {
    if (a.sort !== b.sort) return b.sort - a.sort;
    if (a.kind !== b.kind) return a.kind === 'group' ? -1 : 1;
    const left = a.kind === 'group' ? a.data.group.representative : a.data.tag;
    const right = b.kind === 'group' ? b.data.group.representative : b.data.tag;
    return left.localeCompare(right, 'zh');
  });

  setSidebarItems(
    entries,
    settings.onlyGroups ? '还没有标签组，在标签的 ⋯ 菜单里新建' : '没有标签',
  );
}

function tagRowHtml(t, showGroupBadge) {
  const badge =
    showGroupBadge && t.group
      ? `<span class="tag-link" title="组内 ${t.group.size} 个成员">组</span>`
      : '';

  return `
    <div class="side-item" data-tag="${escapeHtml(t.tag)}" title="${escapeHtml(t.tag)}">
      ${sideName(t.tag)}
      ${badge}
      <span class="cnt">${t.count}</span>
      <button class="tag-more" type="button" data-more="${escapeHtml(t.tag)}"
              title="标签组操作" ${sideMenuAttrs(`标签菜单 · ${t.tag}`)}>⋯</button>
    </div>`;
}

/**
 * 组卡片：标题是「当前计数最多的成员」，只是显示名，不是独立的主标签。
 * 展开后 members 全部列出 —— 包括被拿来当标题的那一个。
 *
 * 标题和折叠按钮是两个独立控件：点标题 = 按整组筛选，点左侧三角 = 展开/折叠。
 */
function groupCardHtml(group, expanded, filtering) {
  // 被隐藏的成员（评分 / 流行度）不列出来；整组都藏光了就连卡片一起不显示，
  // 否则会留下一个展开后空空的壳
  const members = group.members
    .filter((member) => !isTagHidden(member.tag))
    .slice()
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh'));

  if (members.length === 0) return '';

  const body = expanded
    ? `<div class="tag-group-members">${members
        .map(
          (member) => `
          <div class="side-item" data-tag="${escapeHtml(member.tag)}" title="${escapeHtml(member.tag)}">
            ${sideName(member.tag)}
            <span class="cnt">${member.count}</span>
            <button class="tag-more" type="button" data-more="${escapeHtml(member.tag)}"
                    title="标签组操作" ${sideMenuAttrs(`标签菜单 · ${member.tag}`)}>⋯</button>
          </div>`,
        )
        .join('')}</div>`
    : '';

  return `
    <div class="tag-group${expanded ? ' open' : ''}${group.union > 0 ? '' : ' zero'}"
         data-group-card="${escapeHtml(group.id)}">
      <div class="tag-group-head" title="${escapeHtml(group.tags.join(' / '))}">
        <button class="tag-group-toggle" type="button" data-toggle-group="${escapeHtml(group.id)}"
                aria-expanded="${expanded ? 'true' : 'false'}"${filtering ? ' disabled' : ''}
                title="${filtering ? '筛选时自动展开' : '展开 / 折叠'}">
          <span class="tag-group-chevron">▸</span>
        </button>
        <button class="tag-group-title" type="button"
                data-group-search="${escapeHtml(group.representative)}"
                title="按整组筛选（${escapeHtml(group.representative)}）">
          ${escapeHtml(group.representative)}
        </button>
        <span class="tag-link" title="组内 ${group.tags.length} 个成员">${group.tags.length}</span>
        <span class="cnt" title="去重后 ${group.union} 件作品，标签计数合计 ${group.total}">${group.union}</span>
        <button class="tag-more" type="button" data-more-group="${escapeHtml(group.id)}"
                title="标签组操作" ${sideMenuAttrs(`标签组菜单 · ${group.representative}`)}>⋯</button>
      </div>
      ${body}
    </div>`;
}

// 高度修正由 paintSidebar 按第一条可见行处理，不能让原生滚动锚点再补偿一次。
els.sideList.style.overflowAnchor = 'none';
els.sideList.addEventListener('scroll', scheduleSidebarPaint, { passive: true });

// 面板折叠/展开、窗口缩放都会改变可用高度，重新画一遍
new ResizeObserver(() => {
  if (sidebarView.layout) sidebarView.layout.resize = true;
  scheduleSidebarPaint();
}).observe(els.sideList);

els.tagIncludeWork.addEventListener('change', () => {
  settings.tagIncludeWork = els.tagIncludeWork.checked;
  saveSettings();
  loadSidePanel();
});

// 冷门作品标签的门槛：改完要重新问服务端，过滤是在那边做的。
// 列表条数会明显变化（12 万 → 2 万多），所以和切来源一样回到顶部。
els.tagMinWork.addEventListener('change', () => {
  settings.tagMinWork = Math.max(0, Number(els.tagMinWork.value) || 0);
  saveSettings();
  loadSidePanel();
});

els.onlyGroups.addEventListener('change', () => {
  settings.onlyGroups = els.onlyGroups.checked;
  saveSettings();
  renderTags();
});

els.hidePopularTags.addEventListener('change', () => {
  settings.hidePopularTags = els.hidePopularTags.checked;
  saveSettings();
  renderTags();
});

els.tagSettingsToggle.addEventListener('click', () => {
  settings.tagSettingsOpen = !settings.tagSettingsOpen;
  saveSettings();
  applyTagPanelVisibility();
});

els.ratingFilter.addEventListener('click', (event) => {
  const chip = event.target.closest('.rating-chip');
  if (!chip) return;

  const value = Number(chip.dataset.rating);
  const chosen = new Set(
    (Array.isArray(settings.ratingFilter) ? settings.ratingFilter : []).map(Number),
  );
  if (chosen.has(value)) chosen.delete(value);
  else chosen.add(value);

  settings.ratingFilter = [...chosen].sort((a, b) => a - b);

  // 打了分就不可能是「未评分」：两者互斥，点这边就把那边的开关关掉。
  // 未打标签不受影响 —— 只挂着一个 7/10 的作品本来就该算未打标签。
  if (settings.ratingFilter.length > 0 && (settings.specialFilter ?? []).includes('unrated')) {
    settings.specialFilter = settings.specialFilter.filter((key) => key !== 'unrated');
    renderSpecialFilter();
  }

  saveSettings();
  renderRatingFilter();
  reloadAll();
});

els.specialFilter.addEventListener('click', (event) => {
  const chip = event.target.closest('.special-chip');
  if (!chip) return;

  const key = chip.dataset.special;
  const chosen = new Set(Array.isArray(settings.specialFilter) ? settings.specialFilter : []);

  if (chosen.has(key)) {
    chosen.delete(key);
  } else {
    chosen.add(key);
    // 打开「未评分」等于声明「这些作品没有分」，和评分按钮互斥，把那一排清空
    if (key === 'unrated' && (settings.ratingFilter ?? []).length > 0) {
      settings.ratingFilter = [];
      renderRatingFilter();
    }
  }

  settings.specialFilter = [...chosen];
  saveSettings();
  renderSpecialFilter();
  reloadAll();
});

els.sideTabs.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-panel]');
  if (!btn) return;
  state.sidePanel = btn.dataset.panel;
  state.sideQuery = '';
  els.sideQuery.value = '';
  glassUI?.refreshField(els.sideQuery);
  invalidateSideActions();
  loadSidePanel();
});

els.addAuthor.addEventListener('click', () => {
  els.addAuthorForm.reset();
  els.addAuthorError.hidden = true;
  els.addAuthorDialog.showModal();
});
els.addAuthorCancel.addEventListener('click', () => els.addAuthorDialog.close());
els.addAuthorForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (els.addAuthorSubmit.disabled) return;
  els.addAuthorError.hidden = true;
  els.addAuthorInput.readOnly = true;
  els.addAuthorSubmit.disabled = els.addAuthor.disabled = true;
  els.addAuthorSubmit.textContent = '添加中…';
  els.addAuthorCancel.textContent = '关闭';
  let result;
  try {
    result = await postJson('/api/artist/add', { input: els.addAuthorInput.value.trim() });
  } catch (err) {
    if (!els.addAuthorDialog.open) return toast(err.message, 'err');
    els.addAuthorError.textContent = err.message;
    els.addAuthorError.hidden = false;
    els.addAuthorInput.focus();
    els.addAuthorInput.select();
    return;
  } finally {
    els.addAuthorInput.readOnly = false;
    els.addAuthorSubmit.disabled = els.addAuthor.disabled = false;
    els.addAuthorSubmit.textContent = '添加';
    els.addAuthorCancel.textContent = '取消';
  }

  const locate = els.addAuthorDialog.open;
  els.addAuthorDialog.close();
  const message = result.added ? `已添加作者「${result.name}」` : `作者「${result.name}」已在列表中`;
  if (state.sidePanel === 'authors' && sideOpen('left')) {
    const loaded = await loadSidePanel({ silent: true });
    if (loaded === false) return toast(message + '，列表刷新失败', 'warn');
    // 手动关窗后只补刷，不打断用户在别处的浏览。
    if (loaded && locate && sideOpen('left')) {
      if (!state.authors.some((a) => a.author_id === result.artist_id)) {
        return toast(message + '，当前筛选条件下不可见', 'warn');
      }
      if (state.sideQuery) await focusAuthorInSidebar(result.artist_id);
      else scrollSidebarToAuthor(result.artist_id);
    }
  }
  toast(message);
});

// 同一作者的评分串行写入。立即显示最后一次点击，失败时退回最近确认的分数。
const artistRatingWrites = new Map();
let artistRatingVersion = 0;

async function rateArtist(artistId, value) {
  const id = String(artistId);
  const author = state.authors.find((item) => String(item.author_id) === id);
  if (!author || !sidePanelReady('authors')) return;
  artistRatingVersion += 1;
  // 点同一分值是清除。按用户点击时看到的分数计算，不能等前一次请求完成再决定。
  const next = Number(author.score) === value ? 0 : value;
  const pending = artistRatingWrites.get(id) ?? { score: author.score };
  async function save() {
    try {
      const data = await postJson('/api/artist-ratings', { artist_id: id, score: next, name: author.name ?? '' });
      pending.score = data.score;
      if (data.next_check_at !== undefined) pending.nextCheck = data.next_check_at;
    } catch (err) {
      // 请求失败也要让下一次写入继续，最后一次请求负责显示结果。
      return err;
    }
  }
  const request = pending.request ? pending.request.then(save) : save();
  pending.request = request;
  artistRatingWrites.set(id, pending);
  author.score = next;
  renderAuthors();

  const err = await request;
  if (pending.request !== request) return;
  artistRatingWrites.delete(id);
  author.score = pending.score;
  if (pending.nextCheck !== undefined) author.next_check_at = pending.nextCheck;
  // 同范围的静默刷新也会增加请求序号。只要这个对象仍属当前列表，失败
  // 就要撤销乐观显示。renderAuthors 会保护正在加载或已切换的面板。
  if (state.authors.includes(author)) renderAuthors();
  if (err) toast(`作者评分没存上：${err.message}`, 'err');
}

// 鼠标划过作者行的星星：按半颗星预览（和作品评分同一套取分规则），
// 离开预览区域恢复真实分数。预览改绘制值，真实分在 data-real。
els.sideList.addEventListener('mousemove', (event) => {
  const star = event.target.closest('.as-stars .star');
  if (!star) return;
  paintStars(star.closest('.stars'), starValueAt(event, star));
});

els.sideList.addEventListener('mouseout', (event) => {
  // 从星级移到同一行的名字或菜单时就要恢复，不能留下预览分。
  const item = event.target.closest(glassUI ? '.as-stars' : '.side-item');
  if (!item || item.contains(event.relatedTarget)) return;
  const box = item.querySelector('.stars');
  if (box) paintStars(box, Number(box.dataset.real) || 0);
});

const SIDE_ROWS = '.side-item[data-author],.side-item[data-tag],[data-group-card]';
const SIDE_MORE = '[data-author-more],[data-more],[data-more-group]';
const glassSideMenu = glassUI?.bindSideMenu(`${SIDE_ROWS},${SIDE_MORE}`, sideMenuFor);

els.sideList.addEventListener('keydown', (event) => {
  if (!event.target.matches('.as-stars[role=slider]') || event.altKey || event.ctrlKey || event.metaKey) return;
  const score = Number(event.target.getAttribute('aria-valuenow'));
  let next;
  switch (event.key) {
    case 'ArrowRight': case 'ArrowUp': next = Math.min(score + 1, 10); break;
    case 'ArrowLeft': case 'ArrowDown': next = Math.max(score - 1, 0); break;
    case 'Home': next = 0; break;
    case 'End': next = 10; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  // rateArtist 将相同的分数解释为再次点击清除，方向键到达边界后不能再触发。
  if (next !== score) rateArtist(event.target.closest('[data-author]').dataset.author, next);
});

els.sideList.addEventListener('click', (event) => {
  if (event.target.closest('[data-retry-side]')) {
    // 重试会替换消息和按钮，键盘焦点留在列表所在的面板。
    els.sideLeft.focus({ preventScroll: true });
    loadSidePanel();
    return;
  }
  // ⋯ 优先于父行的作者筛选和标签搜索。键盘激活时直接聚焦第一项。
  const more = event.target.closest(SIDE_MORE);
  if (more) {
    event.stopPropagation();
    if (glassSideMenu) glassSideMenu.open({ source: more, keyboard: event.detail === 0 });
    else {
      const rect = more.getBoundingClientRect();
      openSideMenuAt(sideMenuFor(more), rect.left, rect.bottom + 4);
    }
    return;
  }

  const star = event.target.closest('.as-stars .star');
  if (star) {
    event.stopPropagation();
    const row = star.closest('[data-author]');
    if (row) rateArtist(row.dataset.author, starValueAt(event, star));
    return;
  }
  if (event.target.closest('.as-stars[role=slider]')) return;

  const authorItem = event.target.closest('[data-author]');
  if (authorItem) {
    const id = authorItem.dataset.author;
    state.authorId = state.authorId === id ? '' : id;
    renderAuthors();
    reloadAll();
    return;
  }

  // 组标题 = 展开 / 折叠（筛选时自动展开，按钮置灰）
  const toggle = event.target.closest('[data-toggle-group]');
  if (toggle) {
    if (!toggle.disabled) {
      const id = toggle.dataset.toggleGroup;
      if (state.expandedGroups.has(id)) state.expandedGroups.delete(id);
      else state.expandedGroups.add(id);
      renderTags();
    }
    return;
  }

  // 组标题 = 按整组筛选（服务端会把代表标签展开成全部同义标签）
  const groupSearch = event.target.closest('[data-group-search]');
  if (groupSearch) {
    addTagToSearch(groupSearch.dataset.groupSearch);
    return;
  }

  const tagItem = event.target.closest('[data-tag]');
  if (tagItem) addTagToSearch(tagItem.dataset.tag);
});

// 玻璃菜单已经委托了右键、长按和 Shift+F10。
if (!glassSideMenu) els.sideList.addEventListener('contextmenu', (event) => {
  const model = sideMenuFor(event.target);
  if (!model) return;
  event.preventDefault();
  openSideMenuAt(model, event.clientX, event.clientY);
});

/**
 * 点标签不是立即筛选，而是把它拼进顶部搜索框。
 *
 * 用 `tag:` 而不是裸词：裸词会连标题、作者一起搜，点「白 タイツ」时
 * 标题里恰好有这几个字的作品也会被带进来。标签里有空格 / 括号 / 引号时
 * 用引号包住，解析器会把 `tag:"..."` 当成一个词项（见 query.mjs 的 tokenize）。
 */
function addTagToSearch(tag) {
  const text = String(tag ?? '').trim();
  if (!text) return;

  const quoted = /[\s()"]/.test(text) ? `"${text.replace(/"/g, '')}"` : text;
  const term = `tag:${quoted}`;
  const current = els.search.value.trim();
  const next = current ? `${current} AND ${term}` : term;
  els.search.value = next;
  glassUI?.refreshSearch();
  state.query = next;
  reloadAll();
}

// ---------- 标签组：行菜单、编辑器、批量迁移 ----------

const normTag = (tag) => String(tag ?? '').trim().toLowerCase();

function groupOfTag(tag) {
  const key = normTag(tag);
  if (!key) return null;
  return state.tagGroups.find((group) => group.tags.some((member) => normTag(member) === key)) ?? null;
}

function groupSummary(id) {
  return state.groupSummaries.find((group) => group.id === id) ?? null;
}

let sideActionId = 0;

// 组内标签和组标题各有自己的 ⋯。先找最近的行，不能从外层卡片猜目标。
// 静默刷新或虚拟行回收后，即便名字相同，旧命令也不能作用于新一行。
function sideMenuFor(source) {
  const row = source.closest(SIDE_ROWS);
  const button = row?.querySelector(SIDE_MORE);
  if (!button) return null;
  const author = row.hasAttribute('data-author');
  const tag = row.hasAttribute('data-tag');
  const key = author ? 'author' : tag ? 'tag' : 'groupCard';
  const buttonKey = author ? 'authorMore' : tag ? 'more' : 'moreGroup';
  const id = row.dataset[key];
  const actionId = ++sideActionId;
  const version = sidebarView.version;
  const top = els.sideList.scrollTop;
  const data = author ? 'authors' : 'tagGroups';
  const snapshot = state[data];
  const valid = () => actionId === sideActionId && version === sidebarView.version &&
    sideOpen('left') && state.sidePanel === (author ? 'authors' : 'tags') && state[data] === snapshot &&
    els.sideList.scrollTop === top && els.sideList.contains(row) && row.contains(source) && row.contains(button) &&
    row.dataset[key] === id && button.dataset[buttonKey] === id;
  if (!valid()) return null;
  const items = author ? authorMenuItems(id) : tag ? tagMenuItems(id, valid) : groupMenuItems(id);
  return items && { button, items, valid };
}

let classicSideButton;
// 滚回原位、收起再展开都可能保留同一个节点，之前发出的迁移统计仍要作废。
// 普通选中操作后关闭菜单时，统计请求应继续等待。
function invalidateSideActions() {
  ++sideActionId;
  closeSideMenu();
}

function closeSideMenu() {
  // 尚未弹出也要取消长按计时。空闲滚动时无需重置菜单的光效。
  glassSideMenu?.close({ immediate: glassSideMenu.visible, restore: false });
  if (els.sideMenu.hidden) return;
  classicSideButton?.setAttribute('aria-expanded', 'false');
  classicSideButton = null;
  els.sideMenu.hidden = true;
  els.sideMenu.onclick = null;
  els.sideMenu.innerHTML = '';
}

// 基础外观共用操作定义，保留定位和二级菜单。
function openSideMenuAt(model, x, y) {
  if (!model) return;
  const { button, items, valid } = model;
  closeSideMenu();
  classicSideButton = button;
  button.setAttribute('aria-controls', els.sideMenu.id);
  button.setAttribute('aria-expanded', 'true');
  els.sideMenu.innerHTML = items
    .map((item, index) => {
      if (item.header) return `<div class="sm-title">${escapeHtml(item.header)}</div>`;
      if (item.empty) return `<div class="sm-empty">${escapeHtml(item.empty)}</div>`;
      const sub = item.sub ? `<span class="sm-sub">${escapeHtml(item.sub)}</span>` : '';
      const cls = item.danger ? 'danger' : '';
      return `<button type="button" role="menuitem" data-i="${index}" class="${cls}"${item.disabled ? ' disabled' : ''}>${escapeHtml(item.label)}${sub}</button>`;
    })
    .join('');

  els.sideMenu.hidden = false;
  els.sideMenu.style.left = '0px';
  els.sideMenu.style.top = '0px';

  const rect = els.sideMenu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  els.sideMenu.style.left = `${left}px`;
  els.sideMenu.style.top = `${top}px`;

  els.sideMenu.onclick = (event) => {
    const btn = event.target.closest('button[data-i]');
    if (!btn) return;
    if (!valid()) return closeSideMenu();
    const item = items[Number(btn.dataset.i)];
    if (item?.submenu) return openSideMenuAt({ ...model, items: item.submenu() }, left, top);
    closeSideMenu();
    if (item?.action) item.action();
  };
}

function tagMenuItems(tag, valid) {
  const group = groupOfTag(tag);
  const items = [];

  if (group) {
    const summary = groupSummary(group.id);
    const source = singleSource();
    items.push({
      header: `${tag} · ${summary?.representative ?? group.tags[0]} 组（${group.tags.length} 个成员）`,
    });
    items.push({ label: '编辑成员…', icon: 'edit', action: () => openGroupEditor(group) });
    items.push({ label: '移到其它组…', icon: 'move', submenu: () => groupPickerItems(tag) });
    items.push({ label: '从组中移出', icon: 'remove', action: () => removeTagFromGroup(tag) });
    items.push({
      label: '将所有同组收藏标签迁移到此标签', icon: 'merge',
      sub: source ? `批量迁移到「${tag}」` : '请先选定一个收藏来源', disabled: !source,
      action: () => openConvertDialog(tag, group, source, valid),
    });
    items.push({ label: '解散组', icon: 'dissolve', danger: true, action: () => dissolveGroup(group.id) });
  } else {
    items.push({ header: tag });
    items.push({ label: '新建标签组', icon: 'add', action: () => openGroupEditor({ tags: [tag] }) });
    items.push({ label: '添加到组…', icon: 'move', submenu: () => groupPickerItems(tag) });
  }

  return items;
}

function groupMenuItems(groupId) {
  const group = state.tagGroups.find((item) => item.id === groupId);
  if (!group) return;
  const summary = groupSummary(groupId);

  return [
    { header: summary ? `${summary.representative} · ${group.tags.length} 个成员` : '标签组' },
    { label: '按整组筛选', icon: 'search', action: () => summary && addTagToSearch(summary.representative) },
    { label: '编辑成员…', icon: 'edit', action: () => openGroupEditor(group) },
    { label: '解散组', icon: 'dissolve', danger: true, action: () => dissolveGroup(groupId) },
  ];
}

/** 立即更新这一位作者：走批量抓取同一个任务/进度/内存池更新路径。 */
async function updateArtistNow(artistId) {
  const author = state.authors.find((item) => String(item.author_id) === String(artistId));
  const name = author?.name || `#${artistId}`;
  try {
    await api('/api/artist-fetch/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artist_id: String(artistId), mode: 'incremental', skipHours: 0 }),
    });
    toast(`开始更新 ${name} 的作品`);
    startArtistPolling();
  } catch (err) {
    toast(err.message || '启动失败', 'err', 4000);
  }
}

/** 作者行的三点 / 右键共用菜单。 */
function authorMenuItems(artistId) {
  const author = state.authors.find((item) => String(item.author_id) === String(artistId));
  if (!author) return;
  const name = author.name || `#${artistId}`;
  return [
    { header: name },
    { label: '立即更新此作者', icon: 'refresh', sub: '抓 TA 的全部作品', action: () => void updateArtistNow(artistId) },
    { label: '打开 pixiv 主页', icon: 'external', action: () => window.open(`https://www.pixiv.net/users/${encodeURIComponent(artistId)}`, '_blank', 'noopener') },
    { label: '复制作者 UID', icon: 'copy', action: () => void copyText(String(artistId)).then((ok) => toast(ok ? `已复制作者 UID：${artistId}` : '复制失败', ok ? 'ok' : 'warn')) },
  ];
}

function groupPickerItems(tag) {
  const current = groupOfTag(tag);
  const groups = state.groupSummaries.filter((group) => group.id !== current?.id);
  const items = [{ header: current ? `移到其它组 · ${tag}` : `添加到组 · ${tag}` }];

  if (groups.length === 0) items.push({ empty: '还没有其它标签组' });
  for (const group of groups) {
    items.push({
      label: group.representative,
      sub: `${group.tags.length} 个`,
      action: () => addTagToGroup(tag, group.id),
    });
  }
  items.push({ label: '新建标签组…', icon: 'add', action: () => openGroupEditor({ tags: [tag] }) });
  return items;
}

/** 保存整份组定义；服务端会再做一次归一化与校验。 */
async function saveTagGroups(nextGroups) {
  const data = await api('/api/tag-groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ groups: nextGroups }),
  });

  state.tagGroups = (data.groups ?? []).map((group) => ({ id: group.id, tags: [...group.tags] }));
  if (data.conflicts?.length) {
    toast(`有 ${data.conflicts.length} 个标签同时出现在两组，已保留在前一组`, 'err');
  }

  // 组变了，搜索展开的结果也变了。列表先发，面板并发跟上 —— 两路互不依赖。
  // 左栏收起时跳过面板请求，展开时补刷。
  reloadAll();
  if (sideOpen('left')) await loadSidePanel();
  return data;
}

async function addTagToGroup(tag, groupId) {
  // 面板可能是旧数据（另一个窗口改过组），目标组不见了就先别动手，
  // 否则这个标签会从原组被摘掉却没加到任何地方
  if (!state.tagGroups.some((group) => group.id === groupId)) {
    toast('这个标签组已经不存在，刷新面板后再试', 'err');
    return;
  }

  const key = normTag(tag);
  const next = state.tagGroups
    .map((group) => {
      const tags = group.tags.filter((member) => normTag(member) !== key);
      if (group.id === groupId) tags.push(tag);
      return { id: group.id, tags };
    })
    .filter((group) => group.tags.length >= 2);

  try {
    await saveTagGroups(next);
    const summary = groupSummary(groupId);
    toast(`已把「${tag}」加入${summary ? `「${summary.representative}」` : '标签组'}`);
  } catch (err) {
    toast(`保存失败：${err.message}`, 'err');
  }
}

async function removeTagFromGroup(tag) {
  const group = groupOfTag(tag);
  if (!group) return;
  const key = normTag(tag);
  const next = state.tagGroups
    .map((item) =>
      item.id === group.id ? { id: item.id, tags: item.tags.filter((t) => normTag(t) !== key) } : item,
    )
    .filter((item) => item.tags.length >= 2);

  try {
    await saveTagGroups(next);
    toast(`已从组中移出「${tag}」`);
  } catch (err) {
    toast(`保存失败：${err.message}`, 'err');
  }
}

async function dissolveGroup(groupId) {
  try {
    await saveTagGroups(state.tagGroups.filter((group) => group.id !== groupId));
    toast('已解散标签组');
  } catch (err) {
    toast(`保存失败：${err.message}`, 'err');
  }
}

/* ── 组编辑弹窗 ─────────────────────────────────────────── */

function openGroupEditor(group) {
  state.editingGroup = {
    id: group?.id ?? null,
    tags: Array.isArray(group?.tags) ? [...group.tags] : [],
  };
  els.tgTitle.textContent = group?.id ? '编辑标签组' : '新建标签组';
  const onlySource = singleSource();
  els.tgSub.textContent = onlySource ? `来源：${onlySource}` : '来源：多个（批量转换需要先筛到一个来源）';
  els.tgSearch.value = '';
  els.tgHint.hidden = true;
  els.tgDissolve.hidden = !group?.id;
  els.tgModal.hidden = false;
  document.body.classList.add('bm-open');
  renderGroupEditor();
  els.tgSearch.focus();
}

function closeGroupEditor() {
  els.tgModal.hidden = true;
  state.editingGroup = null;
  document.body.classList.remove('bm-open');
}

function renderGroupEditor() {
  const editing = state.editingGroup;
  if (!editing) return;

  const members = new Set(editing.tags.map(normTag));
  els.tgCount.textContent = `${editing.tags.length} 个`;

  els.tgMembers.innerHTML = editing.tags
    .map(
      (tag, index) =>
        `<span class="bm-chip"><span>${escapeHtml(tag)}</span>` +
        `<button type="button" data-remove="${index}" title="移出">✕</button></span>`,
    )
    .join('');

  // 候选取当前来源的标签；组里已有但当前来源没有的，也补进来，免得看不见
  const candidates = state.tags.slice();
  for (const tag of editing.tags) {
    if (!candidates.some((item) => normTag(item.tag) === normTag(tag))) {
      candidates.push({ tag, count: 0 });
    }
  }

  const filter = els.tgSearch.value.trim().toLowerCase();
  const list = filter ? candidates.filter((item) => item.tag.toLowerCase().includes(filter)) : candidates;

  els.tgCandidates.innerHTML = list
    .slice(0, 300)
    .map(
      (item) =>
        `<button type="button" class="bm-tag${members.has(normTag(item.tag)) ? ' on' : ''}" ` +
        `data-pick="${escapeHtml(item.tag)}">${escapeHtml(item.tag)}` +
        `<i class="bm-tag-count">${item.count}</i></button>`,
    )
    .join('');
}

async function saveGroupEditor() {
  const editing = state.editingGroup;
  if (!editing) return;

  if (editing.tags.length < 2) {
    els.tgHint.hidden = false;
    els.tgHint.textContent = '至少两个标签才能成组';
    return;
  }

  const keys = new Set(editing.tags.map(normTag));
  const next = state.tagGroups.map((group) => ({
    id: group.id,
    tags: group.id === editing.id ? editing.tags : group.tags.filter((tag) => !keys.has(normTag(tag))),
  }));

  if (!editing.id) next.push({ tags: editing.tags });

  // 被摘空的组顺手丢掉；正在编辑的这组已经检查过成员数
  const cleaned = next.filter((group) => group.id === editing.id || group.tags.length >= 2);

  els.tgSave.disabled = true;
  try {
    await saveTagGroups(cleaned);
    closeGroupEditor();
    toast('标签组已保存');
  } catch (err) {
    els.tgHint.hidden = false;
    els.tgHint.textContent = err.message;
  } finally {
    els.tgSave.disabled = false;
  }
}

/* ── 批量迁移 ────────────────────────────────────────────── */

async function openConvertDialog(tag, group, source, valid) {
  // 预览只属于发起时的菜单、来源和同义标签组。关闭旧菜单去点下一行
  // 之后，旧的统计回包不能再弹出批量写入确认。
  const current = () => valid() && source && source === singleSource() && group === groupOfTag(tag);
  if (!current()) return;

  let total = 0;
  try {
    const data = await api(
      `/api/tag-convert/plan?sources=${encodeURIComponent(source)}&target=${encodeURIComponent(tag)}`,
    );
    if (!current()) return;
    if (data.groupId !== group.id || data.target !== tag) {
      return toast('标签组已变更，请刷新列表后再试', 'warn');
    }
    total = data.total ?? 0;
  } catch (err) {
    if (current()) toast(`统计失败：${err.message}`, 'err');
    return;
  }

  state.pendingConvert = { tag, total, source, groupId: group.id, members: [...group.tags] };
  const sourceLabel = state.sources.find((item) => item.key === source)?.label ?? source;
  els.tcTitle.textContent = `迁移到「${tag}」`;
  els.tcLead.innerHTML = total
    ? `「${escapeHtml(sourceLabel)}」中有 <b>${total}</b> 个作品的收藏标签包含组内同义标签，会把它们统一迁移成「${escapeHtml(tag)}」；` +
      `只替换组内成员，作品原有的其它收藏标签保留。`
    : '当前来源下没有需要迁移的作品。';
  els.tcStart.disabled = total === 0;
  els.tcModal.hidden = false;
  document.body.classList.add('bm-open');
  els.tcCancel.focus({ preventScroll: true });
}

function closeConvertDialog() {
  els.tcModal.hidden = true;
  state.pendingConvert = null;
  document.body.classList.remove('bm-open');
}

function renderConvertBanner(job) {
  const prev = state.lastConvert;
  state.lastConvert = job ?? null;

  if (!job || !job.running) {
    els.convertBanner.hidden = true;
    els.convertFill.style.width = '0%';
    if (prev?.running) finishConvert(prev);
    return;
  }

  const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
  const label = state.sources.find((item) => item.key === job.source)?.label ?? job.source;

  els.convertBanner.hidden = false;
  els.convertText.innerHTML =
    `<b>正在迁移收藏标签</b> · ${job.done}/${job.total} · 成功 ${job.ok}` +
    `${job.failedCount ? ` · 失败 ${job.failedCount}` : ''}` +
    `<br><span class="muted">目标「${escapeHtml(job.target)}」· ${escapeHtml(label)}` +
    `${job.stopRequested ? ' · 正在停止' : ''}</span>`;
  els.convertFill.style.width = `${pct}%`;
  els.convertStop.disabled = Boolean(job.stopRequested);
  els.convertStop.textContent = job.stopRequested ? '正在停止…' : '停止';
}

function finishConvert(job) {
  if (state.finishedConverts.has(job.id)) return;
  state.finishedConverts.add(job.id);

  const parts = [`迁移结束：成功 ${job.ok} / ${job.total}`];
  if (job.failedCount) parts.push(`失败 ${job.failedCount}`);
  if (job.aborted === 'stopped') parts.push('已手动停止');
  if (job.aborted === 'auth') parts.push('连续鉴权 / 限流错误，已自动中止');
  if (job.aborted === 'error') parts.push('任务异常结束');

  toast(parts.join('，'), job.aborted ? 'err' : '');
  reloadAll();
  if (sideOpen('left')) loadSidePanel();
}

els.tgMembers.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-remove]');
  if (!btn || !state.editingGroup) return;
  state.editingGroup.tags.splice(Number(btn.dataset.remove), 1);
  renderGroupEditor();
});

els.tgCandidates.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-pick]');
  if (!btn || !state.editingGroup) return;
  const tag = btn.dataset.pick;
  const key = normTag(tag);
  const index = state.editingGroup.tags.findIndex((item) => normTag(item) === key);
  if (index >= 0) state.editingGroup.tags.splice(index, 1);
  else state.editingGroup.tags.push(tag);
  renderGroupEditor();
});

els.tgSearch.addEventListener('input', renderGroupEditor);
els.tgSave.addEventListener('click', saveGroupEditor);
els.tgCancel.addEventListener('click', closeGroupEditor);
els.tgClose.addEventListener('click', closeGroupEditor);
els.tgDissolve.addEventListener('click', () => {
  const id = state.editingGroup?.id;
  closeGroupEditor();
  if (id) dissolveGroup(id);
});

els.tcCancel.addEventListener('click', closeConvertDialog);
els.tcClose.addEventListener('click', closeConvertDialog);
els.tcStart.addEventListener('click', async () => {
  const pending = state.pendingConvert;
  if (!pending || els.tcStart.disabled) return;
  // 静默刷新可能重建同一个组。核对实际成员，确认范围没有变化时才提交。
  const group = groupOfTag(pending.tag);
  if (!group || pending.source !== singleSource() || pending.groupId !== group.id ||
      pending.members.length !== group.tags.length || pending.members.some((t, i) => t !== group.tags[i])) {
    closeConvertDialog();
    return toast('来源或标签组已变更，请重新确认', 'warn');
  }

  els.tcStart.disabled = true;
  try {
    const data = await api('/api/tag-convert/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: pending.source, target: pending.tag }),
    });
    if (state.pendingConvert === pending) closeConvertDialog();

    if (!data.started) {
      toast(data.reason ?? '没有需要迁移的作品');
      return;
    }

    toast(`开始迁移：共 ${data.total} 个作品`);
    startPolling();
    await pollQueue();
  } catch (err) {
    toast(`启动失败：${err.message}`, 'err');
    if (state.pendingConvert === pending) els.tcStart.disabled = false;
  }
});

els.convertStop.addEventListener('click', async () => {
  els.convertStop.disabled = true;
  try {
    await api('/api/tag-convert/stop', { method: 'POST' });
    toast('已请求停止，当前这条完成后收手');
    await pollQueue();
  } catch (err) {
    toast(`停止失败：${err.message}`, 'err');
    els.convertStop.disabled = false;
  }
});

document.addEventListener('mousedown', (event) => {
  if (els.sideMenu.hidden) return;
  if (els.sideMenu.contains(event.target)) return;
  if (event.target.closest('[data-more], [data-more-group], [data-author-more]')) return;
  closeSideMenu();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (!els.tgModal.hidden) closeGroupEditor();
  else if (!els.tcModal.hidden) closeConvertDialog();
  else if (!els.sideMenu.hidden) closeSideMenu();
  else if (openDrawer && !document.querySelector(
    'dialog[open],:popover-open,.bm-modal:not([hidden]),.search-suggest:not([hidden]),#reader:not([hidden]),#lightbox:not([hidden])'
  )) {
    event.preventDefault();
    closeDrawer();
  }
});

els.sideList.addEventListener('scroll', (event) => {
  // paintSidebar 测量高度时也发 scroll 通知自绘滚动条，不代表用户改变了位置。
  if (event.isTrusted) invalidateSideActions();
}, { passive: true });
window.addEventListener('resize', closeSideMenu);

let sideTimer = null;
els.sideQuery.addEventListener('input', () => {
  state.sideQuery = els.sideQuery.value;
  clearTimeout(sideTimer);
  sideTimer = setTimeout(() => {
    if (state.sidePanel === 'authors') renderAuthors();
    else renderTags();
  }, 150);
});

// ---------- 列表 ----------

function buildQuery(offset) {
  const params = listParams();
  params.set('offset', String(offset));
  params.set('limit', String(PAGE_SIZE));
  return `/api/records?${params}`;
}

// 切类别时可能有旧请求还在飞：用序号作废旧结果，重置也不能被旧请求吞掉
let gridLoadSeq = 0;

const GRID_MAX_PAGE = () => Math.max(0, Math.ceil(state.total / PAGE_SIZE) - 1);

/** 绝对下标取一条记录：所在页没加载就是 null（界面先摆占位卡）。 */
function recordAt(index) {
  if (index < 0 || index >= state.total) return null;
  const items = state.pages.get(Math.floor(index / PAGE_SIZE));
  return items ? items[index % PAGE_SIZE] ?? null : null;
}

/** 已经在手里的记录（状态轮询、失效标记这些只改看得见的部分）。 */
function* loadedRecords() {
  for (const items of state.pages.values()) yield* items;
}

function recordByPid(pid) {
  const key = String(pid);
  for (const items of state.pages.values()) {
    const hit = items.find((item) => String(item.pid) === key);
    if (hit) return hit;
  }
  return null;
}

async function loadGridPage(page) {
  if (page < 0 || page > GRID_MAX_PAGE()) return;
  if (state.pages.has(page) || state.pagesInflight.has(page)) return;
  state.pagesInflight.add(page);
  const seq = gridLoadSeq;

  try {
    const data = await api(buildQuery(page * PAGE_SIZE));
    if (seq !== gridLoadSeq) return; // 期间换了筛选，这一页作废
    state.total = data.total;
    // 网格响应里也带着池子进度：轮询万一没跑起来，顶栏那句「正在载入」也不会丢
    if (data.poolLoading !== undefined) {
      state.pool = {
        loading: Boolean(data.poolLoading),
        loaded: data.poolLoaded ?? state.pool?.loaded ?? 0,
        total: data.poolTotal ?? state.pool?.total ?? 0,
        error: state.pool?.error ?? '',
      };
    }
    for (const [k, item] of data.items.entries()) item._idx = page * PAGE_SIZE + k;
    state.pages.set(page, data.items);
    // 灯箱可能在等相邻页。仅更新当前列表中这件作品的箭头，
    // 不重新加载图片或重置缩放，系列目录和旧筛选的记录不受影响。
    if (!els.lightbox.hidden && lb.record && recordAt(lb.record._idx) === lb.record) {
      syncRecordArrows();
    }
    updateCounter();
    scheduleGridPaint(true);
  } catch {
    // 失败留一次自动重试：停在空白处时没有滚动事件，不重试就再也起不来了
    setTimeout(() => {
      if (seq === gridLoadSeq) scheduleGridPaint(true);
    }, 1500);
  } finally {
    if (seq === gridLoadSeq) state.pagesInflight.delete(page);
  }
}

/** 视口覆盖到哪几页就补哪几页，前后各多要一页当缓冲。 */
function ensureGridPages(first, last) {
  const from = Math.max(0, Math.floor(first / PAGE_SIZE) - 1);
  const to = Math.min(GRID_MAX_PAGE(), Math.floor(Math.max(first, last) / PAGE_SIZE) + 1);
  for (let page = from; page <= to; page += 1) void loadGridPage(page);
}

/** 重置整个网格：清掉缓存的页，回到第一页。 */
async function loadPage(reset) {
  if (reset) {
    gridLoadSeq += 1; // 让在飞的请求全部作废
    resetGridRender();
    state.pages.clear();
    state.pagesInflight.clear();
    state.total = 0;
    hoveredRecord = null; // 旧卡片已经没了，别让 L / C 指到不存在的作品
    document.querySelector('.grid-wrap').scrollTop = 0;
    scopeStats.seq += 1;
  }

  const seq = gridLoadSeq;
  await loadGridPage(0);
  // 首屏优先。旧筛选的响应不能发起新统计。
  if (reset && seq === gridLoadSeq) void refreshScopeStats(true);
}

/** 把条数写成「12.3 万」这种一眼能读的样子。 */
function fmtCount10k(value) {
  const n = Number(value) || 0;
  return n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : String(n);
}

function updateCounter() {
  // 池子在后台灌的时候，当前这个数只是「已载入的那部分」——
  // 必须说清楚，否则会让人以为作品丢了。
  const pool = state.pool;
  if (pool?.loading) {
    els.counter.textContent =
      pool.total > 0
        ? `正在载入 ${fmtCount10k(pool.loaded)} / ${fmtCount10k(pool.total)}`
        : `正在载入 ${fmtCount10k(pool.loaded)} 条`;
    return;
  }
  // 只留当前筛选下的总数。「已加载 / 总数」在滚动时一路往上跳，看着比信息本身更吵。
  els.counter.textContent = state.total > 0 ? `共 ${state.total} 项` : '—';
}

/**
 * 盯着「全部作品池」的后台载入。
 *
 * 窗口是先开出来的，池子那六十万条还在后面灌 —— 这段时间里界面只有收藏可看。
 * 每秒问一次 /api/state，载完就重拉一次网格并把筛选计数刷掉。
 */
let poolWatchTimer = null;

function watchPoolLoad(pool) {
  state.pool = pool ?? null;
  updateCounter();
  if (!pool?.loading) return;
  if (poolWatchTimer) return;

  poolWatchTimer = setInterval(async () => {
    try {
      const data = await api('/api/state');
      state.pool = data.pool ?? null;
      updateCounter();
      if (data.pool?.loading) return;

      clearInterval(poolWatchTimer);
      poolWatchTimer = null;
      if (data.pool?.error) {
        toast(`全部作品载入失败：${data.pool.error}`, 'err');
      } else {
        toast(`全部作品已载入（${fmtCount10k(data.pool?.loaded)} 条）`, 'ok');
        // 池子进来之后，网格和右栏那几个数都变了口径，重拉一次
        reloadAll();
        void refreshScopeStats(true);
      }
    } catch {
      // 本地服务重启中之类：下一轮再问
    }
  }, 1000);
}

function reloadAll() {
  loadPage(true);
}

/* ── 网格虚拟列表 ──────────────────────────────────────────
 * 只渲染视口附近的行，用绝对定位把行摆到算好的位置上；滚动条高度按
 * 「总行数 × 每行高度」一开始就撑满，不会随着滚动一截截变长。
 *
 * 数据是**按页稀疏缓存**的（state.pages）：视口滚到哪就直接请求那一页，
 * 不再要求从第 0 条连续加载。所以拖到列表深处的等待只取决于「那一页的往返」，
 * 而不是「把前面几万条全部搬完」。页还没到时先摆占位卡。
 *
 * 行高先估后测：固定比例时估得基本准，原图比例时用已测行的均值，随着滚动
 * 逐步修正 —— 原图模式下滚动条轻微跳动是预期行为。
 *
 * 卡片按行复用：滚出视口的行先从 DOM 摘下放进池子里，滚回来直接挂上，
 * 避免反复重建 DOM 和重新解码缩略图。
 */

// 稀疏树状数组，只记录实测过的行。每段分别累计高度和行数，
// 未加载行的估值变了也不用重建索引，滚动帧不再遍历整个列表。
function createGridHeights(count, previous) {
  const measured = new Map();
  const sums = new Map();
  function measure(row, height) {
    if (row < 0 || row >= count) return;
    // 网格只量一次，侧栏在宽度变化后还会修正同一行的高度差。
    const before = measured.get(row);
    if (height === before) return;
    measured.set(row, height);
    for (let i = row + 1; i <= count; i += i & -i) {
      if (!sums.has(i)) sums.set(i, { pixels: 0, rows: 0 });
      const part = sums.get(i);
      part.pixels += height - (before ?? 0);
      if (before === undefined) part.rows += 1;
    }
  }
  function offset(row, estimate, gap) {
    let pixels = row * gap;
    let unknown = row;
    for (let i = row; i > 0; i -= i & -i) {
      const part = sums.get(i);
      if (!part) continue;
      pixels += part.pixels;
      unknown -= part.rows;
    }
    return pixels + unknown * estimate;
  }
  // 同一筛选在后台继续载入时，后续页返回的总行数可能改变。
  if (previous) for (const [row, height] of previous.measured) measure(row, height);
  return { count, measured, measure, offset };
}

const gridView = {
  rows: new Map(), // 行号 -> 行元素（含已摘下的池）
  heights: null,
  anchor: null, // 切换封面信息布局时保留的首行及其屏幕位置
  sample: 0, // 已测行高的滑动均值，用来估未加载的行
  layout: null,
  lastRange: '',
  frame: 0,
  forceNext: false, // rAF 期间又来了一次「必须重画」（例如某页刚回来）
  // 换布局时记下的滚动百分比；只在新布局的第一次重画里换算成位置
  heldRatio: null,
  ratioApplied: false,
  ratioLastTotal: 0, // 上一次校正时的总高度，用来判断行高是否还在变
  ratioStable: 0,
  heldRatioUntil: 0, // 锁定的最晚时间，避免行高一直不稳定时把用户卡住
  skipAnchor: 0, // 重排后的前几轮不做锚点补偿（由 heldRatio 接管）
};

function gridLayout() {
  const wrap = document.querySelector('.grid-wrap');
  const width = Math.max(0, wrap.clientWidth - 28); // 两侧各 14px
  const gap = 12;
  const cols = Math.max(1, Math.floor((width + gap) / (settings.cardWidth + gap)));
  return { cols, gap, width, pad: 14 };
}

function gridRowEstimate() {
  if (gridView.sample) return gridView.sample;

  const { cols, gap, width } = gridView.layout;
  const colW = (width - gap * (cols - 1)) / cols;
  const ratio =
    settings.ratio === 'auto'
      ? 1.33
      : (() => {
          const [a, b] = settings.ratio.split(':').map(Number);
          return b / a;
        })();

  // 信息区：上下 padding 16 + 标题行 16 + 作者/星星行 15，再留一点余量
  const info = settings.showOwnTags || settings.showTags ? 69 : 49;
  return colW * ratio + 2 + (settings.overlayInfo ? 0 : info);
}

const gridImages = createGridImageLoader();

function forgetCard(card) {
  gridImages.cancel(card);
  const pid = String(card.dataset.pid);
  if (state.cardMap.get(pid) === card) state.cardMap.delete(pid);
  state.observer?.unobserve(card);
}

/** 清掉所有行元素，但保留记录和布局。 */
function clearGridRows() {
  gridImages.clear();
  for (const el of gridView.rows.values()) el.remove();
  gridView.rows.clear();
  for (const card of state.cardMap.values()) state.observer?.unobserve(card);
  state.cardMap.clear();
  els.grid.innerHTML = '';
  gridView.lastRange = '';
}

/**
 * 布局或卡片外观变化：行高缓存也一起作废。
 *
 * 注意这里故意**不把 .grid 的高度清零**。高度一旦变成 0，浏览器的滚动范围跟着消失，
 * 会把 scrollTop 夹到 0 —— 开关侧栏之后网格跳回顶部就是这么来的。
 * 保留旧高度，浏览器就会自己把 scrollTop 原样留住，下一次 paintGrid 再把高度改成新值。
 */
function resetGridRender() {
  clearGridRows();
  gridView.heights = null;
  gridView.anchor = null;
  gridView.sample = 0;
  gridView.layout = null;
}

// 切换封面叠加时保留卡片和已解码的图片，只让行高失效。
// 在 CSS 切换前记下顶栏下方第一行的位置，重排后让同一行留在原处。
function remeasureGrid() {
  if (!gridView.layout) return;
  const origin = els.grid.getBoundingClientRect().top + gridWrap.scrollTop;
  let anchor = null;
  for (const [index, row] of gridView.rows) {
    if (!row.isConnected || (anchor && index >= anchor.index)) continue;
    const rect = row.getBoundingClientRect();
    if (rect.bottom > origin) anchor = { index, y: rect.top - origin };
  }
  gridView.anchor = anchor;
  gridView.heights = null;
  gridView.sample = 0;
  gridView.heldRatio = null;
  gridView.skipAnchor = 0;
  scheduleGridPaint(true);
}

function makeGridRow(index) {
  const { cols } = gridView.layout;
  const el = document.createElement('div');
  el.className = 'grid-row';
  el.dataset.row = String(index);
  el.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;

  const start = index * cols;
  for (let k = 0; k < cols; k += 1) {
    const at = start + k;
    if (at >= state.total) break;
    const record = recordAt(at);
    el.appendChild(record ? createCard(record, { eager: true }) : makeSkeletonCard());
  }

  return el;
}

/** 还没拿到的记录先摆一张灰卡占位，数据到了由 syncGridRow 换成真卡。 */
function makeSkeletonCard() {
  const box = document.createElement('div');
  box.className = 'card card-skel';
  const [a, b] = settings.ratio === 'auto' ? [3, 4] : settings.ratio.split(':').map(Number);
  const info = settings.overlayInfo
    ? ''
    : '<div class="info"><div class="bar"></div><div class="bar sub"></div></div>';
  box.innerHTML = `<div class="frame" style="padding-top:${((b / a) * 100).toFixed(2)}%"></div>${info}`;
  return box;
}

/** 复用的行里，记录对象可能已经因为编辑被替换过，逐张对一下。 */
function syncGridRow(el, index) {
  const { cols } = gridView.layout;
  const cards = [...el.children];

  for (let k = 0; k < cols; k += 1) {
    const at = index * cols + k;
    if (at >= state.total) break;
    const record = recordAt(at);
    const card = cards[k];

    if (!record) {
      // 页还没到：占位卡顶住位置
      if (!card) el.appendChild(makeSkeletonCard());
      else if (!card.classList.contains('card-skel')) {
        forgetCard(card);
        el.replaceChild(makeSkeletonCard(), card);
      }
      continue;
    }
    if (!card) {
      el.appendChild(createCard(record, { eager: true }));
    } else if (card.classList.contains('card-skel')) {
      el.replaceChild(createCard(record, { eager: true }), card);
    } else if (card._sig !== cardSignature(record)) {
      refreshCard(card, record);
    }
  }
}

function scheduleGridPaint(force = false) {
  if (force) gridView.forceNext = true;
  if (gridView.frame) return;
  gridView.frame = requestAnimationFrame(() => {
    gridView.frame = 0;
    const runForce = gridView.forceNext;
    gridView.forceNext = false;
    paintGrid(runForce);
  });
}

function paintGrid(force = false) {
  const wrap = document.querySelector('.grid-wrap');

  // 先定布局。宽度或列数变了，行高也不再成立
  const layout = gridLayout();
  if (
    !gridView.layout ||
    Math.abs(layout.width - gridView.layout.width) > 0.5 ||
    layout.cols !== gridView.layout.cols
  ) {
    // 布局要变了，先记下「现在滚了百分之几」。清行之前量，高度还在，比值才有效。
    // 虚拟列表没法靠浏览器自己保住位置：列数一变，偏移量对应的内容就全换了。
    const range = wrap.scrollHeight - wrap.clientHeight;
    gridView.heldRatio =
      range > 0 ? Math.min(1, Math.max(0, wrap.scrollTop / range)) : null;
    gridView.ratioApplied = false;
    gridView.ratioLastTotal = 0;
    gridView.ratioStable = 0;
    gridView.heldRatioUntil = Date.now() + 800; // 兜底：行高一直没稳定也别锁太久

    clearGridRows();
    gridView.heights = null;
    gridView.anchor = null;
    gridView.sample = 0;
    gridView.layout = layout;
    gridView.skipAnchor = 3; // 含视口上方两行的实测轮次，一起跳过
  }

  if (state.total === 0) {
    els.grid.innerHTML = '<div class="empty">这个筛选条件下没有作品。</div>';
    els.grid.style.height = 'auto';
    return;
  }

  const { cols, gap, pad } = gridView.layout;
  const rowCount = Math.max(1, Math.ceil(state.total / cols));

  // 上一次可能是空结果，占位提示要清掉
  els.grid.querySelector('.empty')?.remove();
  if (gridView.heights?.count !== rowCount) {
    gridView.heights = createGridHeights(rowCount, gridView.heights);
  }
  const heights = gridView.heights;
  let estimate = gridRowEstimate();
  const offset = (i) => heights.offset(i, estimate, gap);
  // 新版网格直达窗口下边缘，初始占位和量完行高后的末行必须落在同一处。
  const totalHeight = () => pad + offset(rowCount) - gap + (glassUI ? 0 : pad);
  const anchor = gridView.anchor?.index < rowCount ? gridView.anchor : null;
  gridView.anchor = null;

  // 按记下的百分比还原滚动位置：先把新总高度撑起来，否则 scrollTop 会被夹在旧范围里。
  // 这一次用的是估算行高，只是先把位置放个大概，避免画到第一行去。
  if (gridView.heldRatio !== null && !gridView.ratioApplied) {
    els.grid.style.height = `${totalHeight()}px`;
    const range = wrap.scrollHeight - wrap.clientHeight;
    wrap.scrollTop = range > 0 ? gridView.heldRatio * range : 0;
    gridView.ratioApplied = true;
  }

  const scrollTop = anchor ? Math.max(0, pad + offset(anchor.index) - anchor.y) : wrap.scrollTop;
  const inset = glassUI ? els.grid.offsetTop : 0;
  const viewTop = Math.max(0, scrollTop - pad - inset);
  const viewBottom = scrollTop + wrap.clientHeight - inset;
  const first = findSlot(rowCount, offset, viewTop);
  const last = findSlot(rowCount, offset, viewBottom);
  const start = Math.max(0, first - 2);
  const end = Math.min(rowCount, last + 3);

  const sig = `${start}:${end}:${rowCount}`;

  if (!force && sig === gridView.lastRange) return;
  const firstTop = offset(first);
  gridView.lastRange = sig;

  // 视口覆盖到的页就地拉，前后各一页缓冲；不用等前面的页全部搬完
  ensureGridPages(start * cols, Math.min(state.total, end * cols) - 1);

  // ① 建行 / 同步内容。这里先不定位：新建行的高度还没量，按估值写的位置是猜的，
  //    以前就是「按估值排一遍 → 量完 → 再排一遍」，同一帧里行要动两次。
  //    统一放到 ③ 里只写一次。
  for (let i = start; i < end; i += 1) {
    let el = gridView.rows.get(i);
    if (!el) {
      el = makeGridRow(i);
      gridView.rows.set(i, el);
    } else {
      syncGridRow(el, i);
    }
    if (el.parentNode !== els.grid) els.grid.appendChild(el);
  }
  gridImages.resume();

  // 视口外的行先摘下；离得太远的直接回收，避免整个列表都留在内存里
  for (const [i, el] of gridView.rows) {
    if (i >= start && i < end) continue;
    el.remove();
    if (i < start - 10 || i >= end + 10) {
      for (const card of el.querySelectorAll('.card:not(.card-skel)')) forgetCard(card);
      gridView.rows.delete(i);
    }
  }

  // ② 量高度。到这里为止本帧只做过 append，还没有任何新的写入，
  //    所以这一轮读 offsetHeight 总共只会触发一次强制布局（以前是每行一次）。
  //    还挂着占位卡的行先不量，免得把估值带歪。
  let measured = false;
  for (let i = start; i < end; i += 1) {
    if (heights.measured.has(i)) continue;
    const el = gridView.rows.get(i);
    if (!el || el.querySelector('.card-skel')) continue;
    const height = el.offsetHeight;
    if (height > 0) {
      heights.measure(i, height);
      gridView.sample = gridView.sample ? gridView.sample * 0.7 + height * 0.3 : height;
      measured = true;
    }
  }

  // ③ 位置和总高度使用相同的估值。先统一写入，再补偿视口上方行高的变化。
  if (measured) estimate = gridRowEstimate();
  for (let i = start; i < end; i += 1) {
    const el = gridView.rows.get(i);
    if (el) el.style.transform = `translateY(${pad + offset(i)}px)`;
  }
  els.grid.style.height = `${totalHeight()}px`;

  if (anchor) {
    wrap.scrollTop = pad + offset(anchor.index) - anchor.y;
    gridView.lastRange = '';
    scheduleGridPaint();
  } else if (measured) {
    if (gridView.skipAnchor > 0) {
      gridView.skipAnchor -= 1;
    } else {
      const delta = offset(first) - firstTop;
      if (first > 0 && Math.abs(delta) > 0.5) {
        wrap.scrollTop = scrollTop + delta;
        gridView.lastRange = '';
        scheduleGridPaint();
      }
    }
  }


  if (hoveredRecord) {
    const card = state.cardMap.get(String(hoveredRecord.pid));
    if (!card || !card.isConnected) hoveredRecord = null;
  }

  settleHeldRatio(wrap);
}

/**
 * 换布局后，行高要过几轮才会从估算变成实测，总高度跟着变 —— 百分比的分母一直在动。
 * 所以只要总高度还在变，就按同一个百分比把位置再落一次；连续两次算出来一样才算稳定，
 * 之后交还给用户（wheel / 触摸会立刻解除锁定）。
 */
function settleHeldRatio(wrap) {
  if (gridView.heldRatio === null) return;

  if (Date.now() > gridView.heldRatioUntil) {
    gridView.heldRatio = null;
    gridView.ratioApplied = false;
    return;
  }

  const totalH = wrap.scrollHeight;
  if (Math.abs(totalH - gridView.ratioLastTotal) > 1) {
    gridView.ratioLastTotal = totalH;
    gridView.ratioStable = 0;

    const range = totalH - wrap.clientHeight;
    if (range <= 0) return;

    const target = gridView.heldRatio * range;
    if (Math.abs(target - wrap.scrollTop) > 0.5) {
      wrap.scrollTop = target;
      gridView.lastRange = '';
      scheduleGridPaint();
    }
    return;
  }

  gridView.ratioStable += 1;
  if (gridView.ratioStable >= 2) {
    gridView.heldRatio = null;
    gridView.ratioApplied = false;
  }
}

// ---------- 卡片 ----------

function ratioPadding(record) {
  if (settings.ratio === 'auto') {
    const w = Number(record.width);
    const h = Number(record.height);
    if (w > 0 && h > 0) {
      // 与缩略图的极端比例裁切保持一致：长边最多是短边的 2 倍，
      // 否则 2:1 的缩略图放进 5:1 的卡片里会上下留边。
      return Math.min(2, Math.max(0.5, h / w)) * 100;
    }
    return 133.33;
  }
  const [a, b] = settings.ratio.split(':').map(Number);
  return (b / a) * 100;
}

/** 图片长宽比大于容器长宽比时，只有「高度撑满」才能铺满整个框。
 *  方图放进 3:4 的框就属于这种（只看 width>height 会漏掉它）。 */
function needsFitHeight(record) {
  const w = Number(record.width), h = Number(record.height);
  if (!(w > 0 && h > 0)) return false;
  const frameAspect = 100 / ratioPadding(record); // padding-top 的逆运算，得到容器 w/h
  return w / h > frameAspect;
}

/** 缩略图只有一档（短边 512 AVIF）。前端仍按实际显示宽度 × DPR 带 w，
 *  但服务端只回这一档；原图短边不足 640 时直接回退大图。
 *  ?v= 只用来绕开浏览器缓存：服务端按配置的质量给版本号，重压后另加时间戳。 */
let thumbUrlVersion = '512s';

/** 启动 / 保存配置后取一次：缩略图文件名带质量，质量变了 URL 也要跟着换。 */
async function loadThumbVersion() {
  try {
    const data = await api('/api/thumb-config');
    if (data?.version) thumbUrlVersion = String(data.version);
  } catch {
    /* 服务没起来时沿用旧版本号，别把首屏卡住 */
  }
}

function thumbUrl(record, page) {
  const target = Math.round(settings.cardWidth * (window.devicePixelRatio || 1));
  return `/api/thumb/${record.pid}/${page}?w=${target}&v=${record._thumbV ?? thumbUrlVersion}`;
}

/** 小说封面同样只有短边 512 一档，短边不足时服务端回退完整封面。 */
function coverThumbUrl(record) {
  const target = Math.round(settings.cardWidth * (window.devicePixelRatio || 1));
  return `/api/cover/${record.pid}?w=${target}&v=${record._coverV ?? thumbUrlVersion}`;
}

/** 把卡片里的缩略图从 data-src 切到真实 src。虚拟列表里卡片都在视口附近，直接加载。 */
function loadCardImage(card) {
  const img = card.querySelector('img[data-src]');
  if (!img) return;

  img.addEventListener(
    'load',
    () => {
      // 拿不到列表宽高时，用图片实际比例和容器比例比一次，决定要不要高度撑满
      const frame = img.closest('.frame');
      if (frame && frame.clientHeight > 0) {
        if (img.naturalWidth / img.naturalHeight > frame.clientWidth / frame.clientHeight) {
          img.classList.add('fit-h');
        }
      }
      img.classList.add('loaded');
    },
    { once: true },
  );
  img.addEventListener(
    'error',
    () => {
      // 小说封面没取到：换回占位块，别在格子里留一个破图标
      if (card._record?.type === 'novel') {
        const placeholder = document.createElement('div');
        placeholder.className = 'placeholder';
        placeholder.innerHTML = '<span class="icon">📖</span>';
        img.replaceWith(placeholder);
        return;
      }
      img.classList.add('loaded');
      img.style.opacity = '0.2';
    },
    { once: true },
  );
  gridImages.enqueue(card, img, img.dataset.src);
  delete img.dataset.src;
}

/** 卡片上会变的那些字段，拼成一个签名；行被回收后靠它判断要不要重画。 */
function cardSignature(record) {
  return JSON.stringify([
    record.title,
    record.author,
    record.hasImage,
    record.hasCover,
    record.localNovel,
    record.readingPercent,
    record.localUgoira,
    record.downloading,
    record.error ?? '',
    record.removed ?? '',
    record.status ?? '',
    record.pages,
    record.bookmark_tags ?? [],
    (record.tags ?? []).length,
    ratingValueOf(record),
  ]);
}

/**
 * 动图封面的悬停预览：鼠标进卡片就把静态封面换成 <video> 直接播。
 *
 * 只对「已经编出视频」的动图生效 —— 没有视频时封面保持不动，
 * 免得鼠标扫过一排卡片时到处建解码器。
 */
function startCardPreview(card, record) {
  if (!record || record.type !== 'ugoira' || !record.localUgoiraVideo) return;
  const frame = card.querySelector('.frame');
  if (!frame || frame.querySelector('video.preview')) return;

  const video = document.createElement('video');
  video.className = 'preview';
  video.src = `/api/video/${record.pid}`;
  video.muted = true;
  video.loop = true;
  video.autoplay = true;
  video.playsInline = true;
  video.preload = 'auto';
  // 等第一帧真的出来了再藏封面，中间不会闪一块黑
  video.addEventListener('playing', () => frame.classList.add('previewing'), { once: true });
  video.addEventListener('error', () => stopCardPreview(card), { once: true });
  frame.appendChild(video);
  void video.play().catch(() => stopCardPreview(card));
}

function stopCardPreview(card) {
  const frame = card?.querySelector('.frame');
  if (!frame) return;
  frame.classList.remove('previewing');
  const video = frame.querySelector('video.preview');
  if (!video) return;
  video.pause();
  video.removeAttribute('src');
  video.load(); // 释放解码器，别让几十张卡片各自占着一个
  video.remove();
}

function createCard(record, { eager = false } = {}) {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.pid = record.pid;
  card._record = record;
  card._sig = cardSignature(record);
  renderCardInner(card, record);

  // 用 _record 而不是闭包里的 record：卡片可能被回收复用，记录对象会换新的
  card.addEventListener('click', () => {
    if (card._record) openLightbox(card._record, card, true);
  });
  card.addEventListener('mouseenter', () => {
    hoveredRecord = card._record;
    startCardPreview(card, card._record);
  });
  card.addEventListener('mouseleave', () => {
    if (hoveredRecord === card._record) hoveredRecord = null;
    stopCardPreview(card);
  });
  state.cardMap.set(String(record.pid), card);

  if (!state.observer) {
    state.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          state.observer.unobserve(entry.target);

          loadCardImage(entry.target);

          const target = entry.target._record;
          if (target) queueForDownload(target);
        }
      },
      { root: document.querySelector('.grid-wrap'), rootMargin: '400px' },
    );
  }
  state.observer.observe(card);

  if (eager) loadCardImage(card);

  return card;
}

/** 叠纸图标：多图作品的页数角标用，跟 pixiv 网页端一个意思 */
const PAGES_ICON =
  '<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">' +
  '<rect x="2.5" y="1.5" width="8" height="10" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3" opacity=".8"/>' +
  '<rect x="5.5" y="4.5" width="8" height="10" rx="1.2" fill="#000" fill-opacity=".6" stroke="currentColor" stroke-width="1.3"/>' +
  '</svg>';

// ---------- 评分 ----------

function isRatingTag(tag) {
  return ratingValueOfTag(tag) > 0;
}

/** 从记录里取评分；没有就是 0。 */
function ratingValueOf(record) {
  for (const tag of record?.bookmark_tags ?? []) {
    const value = ratingValueOfTag(tag);
    if (value) return value;
  }
  return 0;
}

/**
 * 评分色阶 —— **全站唯一的一份**：作品卡片 / 详情面板 / 评分标签 / 作者名都从这里取色，
 * 别在 CSS 或别处再抄一套十六进制。
 *
 * 十个档位各自一个色相：1 红 → 4 橙 → 5~7 黄（相邻档差别小，本来就都在「黄区」），
 * 8 绿、9 青、10 亮青 —— 高分段是最常用的，色相间隔拉大了好一眼区分。
 *
 * 10 除了颜色，还有额外的高光（`.stars.max` 的辉光和呼吸动画）。
 */
const RATING_COLORS = {
  1: '#ff4d5a',
  2: '#ff6b45',
  3: '#ff8a3d',
  4: '#ffab3d',
  5: '#ffd23f',
  6: '#f0e63a',
  7: '#dbe63d',
  8: '#57d97c',
  9: '#2fd6cf',
  10: '#9ff6ff',
};

function ratingHex(value) {
  const key = Math.round(Number(value) || 0);
  return RATING_COLORS[key] ?? RATING_COLORS[5];
}

/** #rrggbb → rgba(...)，用来给标签做半透明底色。 */
function withAlpha(hex, alpha) {
  const text = String(hex).replace('#', '');
  const full =
    text.length === 3
      ? text
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : text;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function ratingColor(value, kind = 'text') {
  const hex = ratingHex(value);
  return kind === 'bg' ? withAlpha(hex, 0.16) : (glassUI?.ratingInk(hex, kind) ?? hex);
}

/**
 * 10 分的额外辉光。标签文字和作者名都要这一层，写在一处保证两边一样亮。
 * 返回的是可以直接拼进 style 的片段（含前导分号），不是 10 分就是空串。
 */
function ratingGlow(value) {
  return Number(value) === 10 ? `;text-shadow:0 0 7px ${withAlpha(ratingHex(10), 0.55)}` : '';
}

/** 评分标签的内联样式：卡片、详情面板、阅读器、编辑弹窗统一用它。 */
function ratingTagInline(value) {
  if (!value) return '';
  // 10 分额外加一点光，和 9 分拉开距离
  return `color:${ratingColor(value, 'text')};background:${ratingColor(value, 'bg')}${ratingGlow(value)}`;
}

/**
 * 把一排星星画成 value 分（0~10）。预览、落定、悬停结束后的回退都走这一个函数，
 * 作品评分和作者评分共用 —— 两边各自维护一份「第几颗填多少」迟早会画歪。
 */
function paintStars(container, value) {
  container.dataset.rating = String(value);
  container.classList.toggle('rated', value > 0);
  // 10 分多一层辉光，预览到 10 分时也要能提前看到
  container.classList.toggle('max', Number(value) === 10);
  container.style.setProperty('--rc', value ? ratingColor(value) : 'transparent');
  for (const star of container.querySelectorAll('.star')) {
    const index = Number(star.dataset.star);
    const fill = Math.max(0, Math.min(2, value - (index - 1) * 2)) * 50;
    star.style.setProperty('--fill', `${fill}%`);
  }
  const clear = container.querySelector('.star-clear');
  if (clear) clear.hidden = !value;
}

/** 点在星星的哪一半：左半给奇数分、右半给偶数分。 */
function starValueAt(event, star) {
  const rect = star.getBoundingClientRect();
  const half = event.clientX - rect.left < rect.width / 2 ? 1 : 2;
  return (Number(star.dataset.star) - 1) * 2 + half;
}

/**
 * 5 颗星 = 10 分，每颗星 2 分。奇数分靠半颗星表示：
 * 7 分 = 三颗满星 + 第四颗半星。
 *
 * 用同一个字符叠两层（底色 + 裁剪后的彩色层）而不是 SVG，是为了两层像素级对齐。
 *
 * `attrs` 用来挂额外属性（作者行要记真实分数，供鼠标移出时回退）。
 */
function starsHtml(rating, { pid = '', small = false, clear = true, attrs = '', decoration = false } = {}) {
  const value = Number(rating) || 0;
  const stars = [1, 2, 3, 4, 5]
    .map((index) => {
      const fill = Math.max(0, Math.min(2, value - (index - 1) * 2)) * 50;
      const star = decoration ? 'span' : 'button';
      return (
        `<${star} class="star" data-star="${index}" style="--fill:${fill}%"` +
        (decoration ? ' aria-hidden="true"' : ` type="button" aria-label="${index * 2 - 1} 或 ${index * 2} 分"`) +
        ` title="左半 ${index * 2 - 1} 分 · 右半 ${index * 2} 分">` +
        `<i class="star-base">★</i><i class="star-fill">★</i></${star}>`
      );
    })
    .join('');

  const clearButton = clear
    ? `<button type="button" class="star-clear" title="清除评分" aria-label="清除评分"${
        value ? '' : ' hidden'
      }>×</button>`
    : '';

  return (
    `<div class="stars${small ? ' small' : ''}${value ? ' rated' : ''}${
      value === 10 ? ' max' : ''
    }" data-rating="${value}"` +
    ` data-pid="${escapeHtml(pid)}"${attrs} style="--rc:${value ? ratingColor(value) : 'transparent'}"` +
    (decoration ? ' aria-hidden="true">' : ` role="group" aria-label="${value ? `评分 ${value} 分，满分 10 分` : '未评分'}">`) +
    `${stars}${clearButton}</div>`
  );
}

/**
 * 让一排星星可点击。点左半边给奇数分、右半边给偶数分，悬停实时预览。
 *
 * 只负责画，不改数据 —— 真正写 pixiv 的是 setRating，成功返回后才重画。
 */
function bindStars(container, getValue, onPick) {
  if (!container) return;

  const paint = (value) => paintStars(container, value);
  const valueAt = starValueAt;

  container.addEventListener('mousemove', (event) => {
    const star = event.target.closest('.star');
    if (!star) {
      paint(getValue());
      return;
    }
    paint(valueAt(event, star));
  });

  // 失败时要把悬停预览抹掉，恢复成记录里真实的分数
  container._paint = paint;

  container.addEventListener('mouseleave', () => paint(getValue()));

  container.addEventListener('click', (event) => {
    event.stopPropagation(); // 卡片上的星星不能顺带打开大图

    const clear = event.target.closest('.star-clear');
    if (clear) {
      onPick(0, clear);
      return;
    }
    const star = event.target.closest('.star');
    if (!star) return;
    onPick(valueAt(event, star), star);
  });
}

/** 一次只改一个作品，避免连点星星把请求叠起来。 */
const ratingBusy = new Set();

function ratingRows(pid) {
  return document.querySelectorAll(`.stars[data-pid="${CSS.escape(String(pid))}"]`);
}

function markRatingBusy(pid, busy) {
  for (const row of ratingRows(pid)) {
    row.classList.toggle('busy', busy);
    row.setAttribute('aria-busy', busy ? 'true' : 'false');
  }
}

/** 把同一作品的所有星星重画成真实分数（清掉悬停预览 / 乐观假象）。 */
function repaintRatingRows(pid, value) {
  for (const row of ratingRows(pid)) row._paint?.(value);
}

/** 把接口返回的结果写进内存记录（只有服务端确认成功后才调用）。 */
function applyBookmarkResult(record, data) {
  if (Array.isArray(data.tags)) record.bookmark_tags = data.tags;
  if (data.source) record.source = data.source;
  if (data.id !== undefined) record.id = data.id;
  record.bookmarked = Boolean(record.source);
  record.private_bookmark = /Private$/.test(record.source ?? '') ? 'yes' : 'no';
}

/** 取消收藏之后：这条作品回到「未收藏」，红心变空心、收藏标签清空。 */
function applyUnbookmarkResult(record) {
  delete record.source;
  delete record.bookmark_tags;
  record.bookmarked = false;
  record.private_bookmark = 'no';
}

// 统计刷新期间可能已打开下一件作品的选择器，不能再改变弹窗状态。
async function refreshAfterRating(record, moved) {
  try {
    await afterBookmarkSaved(record, moved);
  } catch (err) {
    toast(`评分已更新，刷新列表失败：${err.message}`, 'warn');
  }
}

// 评分可以并发写不同作品，只有最后一次点击能继续询问删哪个标签。
// 网格会回收卡片，大图切走再返回也可能仍是同一个 record。
let ratingSequence = 0;

async function setRating(record, value, button) {
  const pid = String(record.pid);
  if (pickState || ratingBusy.has(pid)) return;

  const current = ratingValueOf(record);
  if (value === current) return; // 点当前分数不算改动，别白发请求

  const sequence = ++ratingSequence;
  const source = record.source;
  const viewer = !els.lightbox.hidden;
  const media = lb.mediaSeq;
  const grid = gridLoadSeq;
  const card = viewer ? null : state.cardMap.get(pid);
  const inScope = () => {
    if (sequence !== ratingSequence || media !== lb.mediaSeq || accountConflict ||
        String(record.pid) !== pid || record.source !== source || record.removed === 'yes' ||
        record.status === 'unavailable' || !els.reader.hidden || !els.bmModal.hidden ||
        !els.shareModal.hidden || els.addAuthorDialog.open) return false;
    if (viewer) return !els.lightbox.hidden && lb.record === record;
    return els.lightbox.hidden && grid === gridLoadSeq && card?.isConnected &&
      state.cardMap.get(pid) === card && card._record === record;
  };

  ratingBusy.add(pid);
  markRatingBusy(pid, true);
  try {
    const data = await api('/api/bookmark/rating', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid, source, rating: value }),
    });

    applyBookmarkResult(record, data);
    if (!data.moved) toast(value ? `评分已设为 ${value}/10` : '已清除评分');
    await refreshAfterRating(record, data.moved);
  } catch (err) {
    // 没成功就别让画面停在「已打分」的预览上
    repaintRatingRows(pid, ratingValueOf(record));

    if (err.data?.code === 'TAGS_FULL') {
      // 10 个标签已满，且原来没有评分 —— 让用户挑一个删掉
      openRatingTagPicker({ record, pid, source, rating: value, button, inScope }, err.data.tags ?? []);
    } else {
      toast(`评分没改成：${err.message}`, 'warn');
    }
  } finally {
    ratingBusy.delete(pid);
    markRatingBusy(pid, false);
  }
}

/* ── 标签已满：挑一个删，同时写入评分 ──────────────────── */

let pickState = null;

function setPickStatus(text, tone = 'ok') {
  els.bmPickStatus.textContent = text;
  els.bmPickStatus.className = `bm-status ${tone}`;
  els.bmPickStatus.hidden = !text;
}

function renderPickList(tags) {
  els.bmPickList.innerHTML = tags
    .map((tag) => {
      const style = ratingTagInline(ratingValueOfTag(tag));
      return (
        `<button type="button" class="bm-pick-tag" data-tag="${escapeHtml(tag)}"${
          style ? ` style="${style}"` : ''
        }>${escapeHtml(tag)}<span class="bm-pick-del">删除</span></button>`
      );
    })
    .join('');
}

function openRatingTagPicker(request, tags) {
  const label = `「${displayTitle(request.record)}」（PID ${request.pid}）`;
  if (pickState || !request.inScope() || document.body.classList.contains('bm-open')) {
    toast(`${label}的收藏标签已满，请回到该作品重新评分`, 'warn');
    return;
  }
  pickState = { ...request, tags: [...tags], busy: false };
  els.bmPickLead.textContent = `${label}已有 10 个收藏标签。要打 ${request.rating}/10，请先选择一个标签删除。`;
  setPickStatus('');
  renderPickList(tags);
  els.bmPick.hidden = false;
  document.body.classList.add('bm-open');
  // 同步聚焦取消，避免回车直接删除，也不留下关闭后还会抢回焦点的下一帧回调。
  els.bmPickClose.focus({ preventScroll: true });
}

function closeRatingTagPicker() {
  const choice = pickState;
  if (!choice || choice.busy) return;
  pickState = null;
  els.bmPick.hidden = true;
  if (els.bmModal.hidden && els.shareModal.hidden) document.body.classList.remove('bm-open');
  if (choice.inScope() && choice.button?.isConnected) choice.button.focus({ preventScroll: true });
}

async function pickDropTag(tag) {
  const choice = pickState;
  if (!choice || choice.busy || !choice.tags.includes(tag)) return;
  if (!choice.inScope()) {
    closeRatingTagPicker();
    toast(`作品或收藏已变更，未删除标签。请重新为 PID ${choice.pid} 评分`, 'warn');
    return;
  }

  choice.busy = true;
  els.bmPickClose.focus({ preventScroll: true });
  for (const button of els.bmPickList.querySelectorAll('button')) button.disabled = true;
  setPickStatus(`正在写入 pixiv：删掉「${tag}」并打 ${choice.rating}/10…`, 'busy');

  let data;
  try {
    data = await api('/api/bookmark/rating', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: choice.pid, source: choice.source, rating: choice.rating, drop: tag }),
    });
  } catch (err) {
    choice.busy = false;
    if (pickState !== choice) return;
    if (!choice.inScope()) {
      closeRatingTagPicker();
      toast(`PID ${choice.pid} 评分失败：${err.message}`, 'warn');
      return;
    }
    if (err.data?.code === 'TAGS_FULL') {
      // 期间网站在别处又加了标签，刷新列表再来一次
      choice.tags = err.data.tags ?? choice.tags;
      renderPickList(choice.tags);
      setPickStatus('标签还是满的，再挑一个', 'err');
    } else {
      setPickStatus(`失败：${err.message}`, 'err');
    }
    for (const button of els.bmPickList.querySelectorAll('button')) button.disabled = false;
    return;
  }

  choice.busy = false;
  if (pickState === choice) closeRatingTagPicker();
  applyBookmarkResult(choice.record, data);
  toast(`已评分 ${data.rating}/10，删掉了「${tag}」`);
  await refreshAfterRating(choice.record, data.moved);
}

/**
 * 收藏标签的全局使用次数（服务端算好，键是转小写后的标签）。
 *
 * 卡片上只有 4 个标签位，顺序按「这个标签在我的收藏里出现过多少次」排，
 * 让最常用的分类优先露出来；同次数时保持记录里的原始顺序（sort 是稳定的）。
 */
const tagUsage = new Map();

async function loadTagUsage() {
  try {
    const data = await api('/api/tag-usage');
    tagUsage.clear();
    for (const [tag, count] of Object.entries(data.usage ?? {})) tagUsage.set(tag, count);
  } catch {
    /* 拿不到就按原顺序排，不影响浏览 */
  }
}

/** 红心路径，取自 pixiv 官网收藏按钮的 SVG（32×32）。 */
const HEART_OUTER = 'M21,5.5 C24.8659932,5.5 28,8.63400675 28,12.5 C28,18.2694439 24.2975093,23.1517313 17.2206059,27.1100183 C16.4622493,27.5342993 15.5379984,27.5343235 14.779626,27.110148 C7.70250208,23.1517462 4,18.2694529 4,12.5 C4,8.63400691 7.13400681,5.5 11,5.5 C12.829814,5.5 14.6210123,6.4144028 16,7.8282366 C17.3789877,6.4144028 19.170186,5.5 21,5.5 Z';
const HEART_INNER = 'M16,11.3317089 C15.0857201,9.28334665 13.0491506,7.5 11,7.5 C8.23857625,7.5 6,9.73857647 6,12.5 C6,17.4386065 9.2519779,21.7268174 15.7559337,25.3646328 C15.9076021,25.4494645 16.092439,25.4494644 16.2441073,25.3646326 C22.7480325,21.7268037 26,17.4385986 26,12.5 C26,9.73857625 23.7614237,7.5 21,7.5 C18.9508494,7.5 16.9142799,9.28334665 16,11.3317089 Z';

/**
 * 封面右下角的红心，形状就是 pixiv 官网那一个，去掉圆形背景。
 *
 * 官网用「外层实心心 + 内层背景色心」两块叠出描边；我们的封面是图片、没有固定的
 * 背景色可填，所以未收藏时把两条路径合进一个 path、用 evenodd 真正挖空 ——
 * 中间是透明的，透出下面的封面。收藏时只画外轮廓，填成实心红。
 */
function heartIcon(filled) {
  return `<svg class="bm-heart" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
    <path d="${filled ? HEART_OUTER : `${HEART_OUTER} ${HEART_INNER}`}"
      fill-rule="${filled ? 'nonzero' : 'evenodd'}" fill="currentColor"/>
  </svg>`;
}

/** 悄悄收藏（私密）在红心右下角压一把锁。几何照抄 pixiv 官网：
    白色外轮廓打底，黑色内层再用非零环绕挖出锁身和弓孔 —— 弓孔挖穿后透出白底，
    边缘就是一圈白描边。锁贴在 32×32 视框右下角，和官网位置一致。 */
const LOCK_ICON = `<svg class="lock" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
  <path fill="#fff" d="M29.9796 20.5234C31.1865 21.2121 32 22.511 32 24V28C32 30.2091 30.2091 32 28 32H21C18.7909 32 17 30.2091 17 28V24C17 22.511 17.8135 21.2121 19.0204 20.5234C19.2619 17.709 21.623 15.5 24.5 15.5C27.377 15.5 29.7381 17.709 29.9796 20.5234Z"/>
  <path fill="#000" fill-rule="evenodd" d="M28 22C29.1046 22 30 22.8954 30 24V28C30 29.1046 29.1046 30 28 30H21C19.8954 30 19 29.1046 19 28V24C19 22.8954 19.8954 22 21 22V21C21 19.067 22.567 17.5 24.5 17.5C26.433 17.5 28 19.067 28 21V22ZM23 21C23 20.1716 23.6716 19.5 24.5 19.5C25.3284 19.5 26 20.1716 26 21V22H23V21Z"/>
</svg>`;

function renderCardInner(card, record) {
  const firstPage = record.localPages?.[0] ?? 0;
  const isNovel = record.type === 'novel';
  const downloadable = !isNovel;

  let badge = '';
  if (record.removed === 'yes') badge = '<span class="badge danger">已取消</span>';
  else if (record.status === 'unavailable') {
    const level = deadLevelOf(record);
    badge = `<span class="badge warn" title="作品在 pixiv 上已失效">${DEAD_LABEL[level] ?? '已失效'}</span>`;
  }
  else if (record.localUgoira) badge = '<span class="badge">动图</span>';
  else if (isNovel) {
    const progress = Number(record.readingPercent) || 0;
    badge = '<span class="badge">小说' + (progress > 0 ? ' · 已读 ' + progress + '%' : '') + '</span>';
  }

  // 多图作品在右上角标页数（和 pixiv 网页端一样）。动图的 pages 是帧数，
  // 小说的是 1，都不该显示这个角标。
  const totalPages = Number(record.pages) || 1;
  const pageBadge =
    !isNovel && record.type !== 'ugoira' && totalPages > 1
      ? `<span class="badge pages" title="共 ${totalPages} 页">${PAGES_ICON}<b>${totalPages}</b></span>`
      : '';  let frame;
  if (record.type === 'ugoira' && record.localUgoiraVideo) {
    // 编码好的动图用首帧当封面，比一块「动图已下载」的占位好认
    frame = `<div class="clip"><img data-src="/api/ugoira/poster/${record.pid}" alt=""></div>`;
  } else if (record.type === 'ugoira' && record.localUgoira) {
    frame = '<div class="placeholder"><span class="icon">🎞</span>动图待编码</div>';
  } else if (record.hasImage && downloadable) {
    // 比容器更「宽」的图（含方图）改走高度撑满；列表数据没带宽高时由 loadCardImage 兜底
    const fitH = needsFitHeight(record) ? ' class="fit-h"' : '';
    frame = `<div class="clip"><img${fitH} data-src="${thumbUrl(record, firstPage)}" alt=""></div>`;
  } else if (isNovel && record.hasCover) {
    frame = `<img class="novel-cover" data-src="${coverThumbUrl(record)}" alt="">`;
  } else if (isNovel) {
    // 还没下载到封面（可见即下载 / 补齐封面会补上）；只留书本图标，不写「点击阅读」
    frame = '<div class="placeholder"><span class="icon">📖</span></div>';
  } else if (record.localNovel) {
    frame = '<div class="placeholder"><span class="icon">📖</span>正文已下载</div>';
  } else if (record.localUgoira) {
    frame = '<div class="placeholder"><span class="icon">🎞</span>动图已下载</div>';
  } else {
    const failed = Boolean(record.error);
    frame = `
      <div class="placeholder">
        <span class="icon">${failed ? '⚠' : downloadable ? '⬇' : '📄'}</span>
        <span>${failed ? '下载失败' : downloadable ? '点击下载' : '点击打开'}</span>
      </div>`;
  }

  const spinner = record.downloading ? '<div class="spinner">下载中</div>' : '';

  const rating = ratingValueOf(record);
  // 开了评分指示器就把评分标签让出标签位：星星已经表达了同一件事，
  // 没必要再占卡片上有限的 4 个格子
  const ownAll = settings.showOwnTags
    ? (record.bookmark_tags ?? []).filter((tag) => !(settings.showRating && isRatingTag(tag)))
    : [];
  const worksAll = settings.showTags ? record.tags ?? [] : [];

  // 同一个标签可能既是收藏标签又是作品标签。两处都显示时只保留收藏标签那一份，
  // 否则卡片上会出现两个一模一样的胶囊（颜色还不同，看着像 bug）。
  const key = (tag) => String(tag ?? '').trim().toLowerCase();
  const ownKeys = new Set(ownAll.map(key));
  const worksUnique = worksAll.filter((tag) => !ownKeys.has(key(tag)));

  // 标签位优先给用得最多的收藏标签
  const own = [...ownAll]
    .sort((a, b) => (tagUsage.get(key(b)) ?? 0) - (tagUsage.get(key(a)) ?? 0))
    .slice(0, 4);
  const works = worksUnique.slice(0, 3);
  const tagHtml =
    own.length || works.length
      ? `<div class="card-tags">${own
          .map((t) => {
            const style = ratingTagInline(ratingValueOfTag(t));
            return `<span class="card-tag own"${style ? ` style="${style}"` : ''}>${escapeHtml(t)}</span>`;
          })
          .join('')}${works
          .map((t) => `<span class="card-tag">${escapeHtml(t)}</span>`)
          .join('')}</div>`
      : '';

  // 星星和标题 / 作者同一个容器：没开「信息叠在图上」时它就落在封面外面，
  // 开了之后跟着整块信息区一起压到图底，不会再和文字打架
  // 评分就是 `n/10` 这个收藏标签，所以它只属于收藏；作品层里那些没收藏的
  // 不画星星（画出来也点不了，点了还会在 pixiv 上凭空建一条收藏）
  const rated = Boolean(record.source);
  const ratingBadge = settings.showRating && rated
    ? `<div class="card-rating${rating ? ' rated' : ''}">${starsHtml(rating, {
        pid: record.pid,
        small: true,
        clear: false, // 卡片上不给 ×，清除去详情面板
      })}</div>`
    : '';

  // 收藏状态决定红心的样子：空心 = 没收藏，实心 = 公开收藏，实心带锁 = 私密收藏
  const isPrivateBm = /Private$/.test(record.source ?? '');
  const bmClass = record.source ? (isPrivateBm ? ' on private' : ' on') : '';
  const bmTitle = record.source
    ? `编辑收藏（当前${isPrivateBm ? '私密' : '公开'}）`
    : '收藏这件作品';

  card.innerHTML = `
    <div class="frame" style="padding-top:${ratioPadding(record).toFixed(2)}%">${frame}${badge}${pageBadge}${spinner}<button class="card-copy" type="button" title="复制作品链接 (L)" aria-label="复制作品链接">${COPY_ICON}</button><button class="card-bm${bmClass}" type="button" title="${bmTitle}" aria-label="${bmTitle}">${heartIcon(Boolean(record.source))}${isPrivateBm ? LOCK_ICON : ''}</button></div>
    <div class="info">
      <div class="title">${escapeHtml(displayTitle(record))}</div>
      <div class="sub"><span class="author-name">${escapeHtml(displayAuthor(record))}</span></div>
      ${ratingBadge}
      ${tagHtml}
    </div>
  `;

  // 星星要单独绑：每次重渲染都会重建 DOM
  bindStars(
    card.querySelector('.card-rating .stars'),
    () => ratingValueOf(record),
    (value, button) => setRating(record, value, button),
  );

  const bmBtn = card.querySelector('.card-bm');
  if (bmBtn) {
    bmBtn.addEventListener('click', (event) => {
      event.stopPropagation(); // 别顺带打开大图
      openBookmarkEditor(record);
    });
  }

  const copyBtn = card.querySelector('.card-copy');
  if (copyBtn) {
    copyBtn.addEventListener('click', (event) => {
      event.stopPropagation(); // 别顺带打开大图
      copyLink(record);
    });
  }

  const authorEl = card.querySelector('.author-name');
  if (authorEl && record.author_id) {
    authorEl.addEventListener('click', (event) => {
      event.stopPropagation(); // 别顺带打开大图
      state.authorId = record.author_id;
      // 左栏跟着切到作者页，并把这一位滚到可视区中间（用户 2026-12-04 要求）
      void focusAuthorInSidebar(record.author_id);
      reloadAll();
    });
  }
}

/**
 * 占位元数据：作品失效后 pixiv 会把标题/简介/作者一律换成 `-----`，
 * 作者 id 换成 "0"，日期换成 1970-01-01。规则与服务端 src/placeholder.mjs 一致
 * （浏览器里 import 不到那边的模块，只能各存一份，改的时候两边一起改）。
 */
const PLACEHOLDER_TEXT_RE = /^[-—–ー~_\s]*$/;

function isPlaceholderText(value) {
  const text = String(value ?? '').trim();
  return text === '' || PLACEHOLDER_TEXT_RE.test(text);
}

function hasUsableMeta(record) {
  if (!record) return false;
  if (!isPlaceholderText(record.title)) return true;
  if (!isPlaceholderText(record.description)) return true;
  if (!isPlaceholderText(record.author)) return true;
  if ((record.tags?.length ?? 0) > 0) return true;
  if ((record.bookmark_tags?.length ?? 0) > 0) return true;
  return false;
}

/** 标题：占位值一律显示成「(无标题)」，别把一排横杠摆到界面上。 */
function displayTitle(record) {
  return isPlaceholderText(record.title) ? '(无标题)' : record.title;
}

function displayAuthor(record) {
  return isPlaceholderText(record.author) ? '未知' : record.author;
}

/**
 * 失效作品的细分档位。
 *
 * 只影响显示与筛选，不改数据：真身永远是 `status: 'unavailable'`，
 * 细分是从「有没有图」「有没有真正能看的元数据」推出来的 —— 不往 JSON 里塞派生字段，
 * 免得某天图片补下来了、状态却还停在「无图」。
 */
function deadLevelOf(record) {
  if (record.status !== 'unavailable') return 'alive';
  if (record.hasImage) return 'dead-image';
  return hasUsableMeta(record) ? 'dead-meta' : 'dead-bare';
}

const DEAD_LABEL = {
  'dead-image': '失效·有图',
  'dead-meta': '失效·无图',
  'dead-bare': '失效·仅记录',
};

function refreshCard(card, record) {
  gridImages.cancel(card);
  card._record = record;
  card._sig = cardSignature(record);
  renderCardInner(card, record);
  state.observer?.observe(card);
}

// ---------- 自动下载队列 ----------

let enqueueBuffer = new Set();
let enqueueTimer = null;

function queueForDownload(record) {
  if (!settings.autoDownload) return;
  // 小说要的是「正文 + 封面」两样：只要缺一样就还值得排
  if (record.type === 'novel') {
    if (record.status === 'unavailable' || record.removed === 'yes') return;
    if (record.localNovel && record.hasCover) return;
  } else if (record.hasImage || record.localNovel || record.localUgoira || record.hasCover) {
    return;
  }
  if (record.status === 'unavailable') return;
  if (record.error) return;

  const pid = String(record.pid);
  if (state.submitted.has(pid)) return;

  state.submitted.add(pid);
  enqueueBuffer.add(pid);

  clearTimeout(enqueueTimer);
  enqueueTimer = setTimeout(flushEnqueue, 120);
}

async function flushEnqueue() {
  if (enqueueBuffer.size === 0) return;
  const pids = [...enqueueBuffer];
  enqueueBuffer.clear();

  try {
    const data = await api('/api/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pids }),
    });
    if (data.added > 0) startPolling();
  } catch {
    // 网络抖一下不打断浏览，下次滚动会重新提交这几个 pid
  }
}

let pollTimer = null;
// 快轮询：只拉 /api/queue 轻量快照（纯内存对象），队列行的进度 100ms 一跳
let fastTimer = null;
let fastBusy = false;
let idleTicks = 0;
// 上一次轮询看到的在飞任务数。页数账靠「从有到无」这一次跳变触发重算，
// 不再跟着 1 秒轮询每秒扫一遍全库。
let queueInFlightLast = 0;
// 后端重启期间轮询会失败，这里退避重试，服务回来后自动接上（不用重开窗口）
let pollRetry = 0;
let pollRetryTimer = null;

function schedulePollRetry() {
  if (pollRetry >= 150) return; // 约 5 分钟后放弃，服务大概是真的关了
  pollRetry += 1;
  clearTimeout(pollRetryTimer);
  pollRetryTimer = setTimeout(() => void pollQueue(), 1000 + Math.min(pollRetry * 400, 4000));
}

function startPolling() {
  if (pollTimer) return;
  clearTimeout(pollRetryTimer);
  pollRetry = 0;
  idleTicks = 0;
  pollTimer = setInterval(pollQueue, 1000);
  fastTimer = setInterval(() => void fastPoll(), 100);
  pollQueue();
}

function stopPolling() {
  if (!pollTimer) return;
  clearInterval(pollTimer);
  clearInterval(fastTimer);
  pollTimer = null;
  fastTimer = null;
}

/**
 * 100ms 快轮询：/api/queue 只回内存快照，服务端开销可以忽略。
 * 只更新队列行区、编码队列、维护与动图计数；卡片和来源统计仍由 1.3s 的慢轮询管。
 * 页面切到后台时干脆不发请求，回来后慢轮询会把界面拉齐。
 */
async function fastPoll() {
  if (fastBusy || document.hidden) return;
  fastBusy = true;
  try {
    const snapshot = await api('/api/queue');
    renderQueueRows(snapshot);
    // 限流暂停的倒计时与进度条也在快轮询里走，休息时一秒能跳十下而不是一下
    renderPacerBanner(snapshot.pacer);
    renderEncodePanel(snapshot.encode);
    renderMaintPanel(snapshot.mediaJob);
    renderUgoiraPanel(snapshot.ugoira);
    handleEncodeDone(snapshot.encode?.doneList);
  } catch {
    /* 网络抖动交给慢轮询的退避逻辑 */
  } finally {
    fastBusy = false;
  }
}

/** 服务端刚标成失效的作品：就地改状态，卡片和信息面板跟着更新，不用整页重载。 */
function applyUnavailable(pids) {
  if (!Array.isArray(pids) || pids.length === 0) return;

  for (const pid of pids) {
    const record = recordByPid(pid);
    if (!record || record.status === 'unavailable') continue;

    record.status = 'unavailable';
    const card = state.cardMap.get(String(record.pid));
    if (card) refreshCard(card, record);
    if (lb.record === record) renderInfoPanel(record);
  }
}

/** 静态图 / 动图的整体占用（存储空间里那几行）。统计要 stat 上万个文件，服务端有 30 秒缓存。 */
let mediaStatsAt = 0;
let lastMediaStats = null;

/** 行尾那枚清除图标：垃圾桶，和详情页删媒体的图标一致。 */
const TRASH_ICON =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M6.2 1.5h3.6l.6 1.3H13v1.4H3V2.8h2.6l.6-1.3zM4.2 4.8h7.6l-.5 8.3a1.2 1.2 0 0 1-1.2 1.1H5.9a1.2 1.2 0 0 1-1.2-1.1l-.5-8.3zM6.4 6.3v6.2h1V6.3h-1zm2.2 0v6.2h1V6.3h-1z"/></svg>';

const renderMediaPanel = createMediaPanel(TRASH_ICON);

async function refreshMediaStats(force = false) {
  if (!force && Date.now() - mediaStatsAt < 30000) return;
  mediaStatsAt = Date.now();

  try {
    const stats = await api('/api/media/stats');
    lastMediaStats = stats;
    els.dlMedia.hidden = false;

    const { title, html } = renderMediaPanel(stats);
    els.dlMediaTotal.textContent = title;
    els.dlMedia.innerHTML = html;

    const still = stats.static ?? {};
    const quality = stats.quality ?? {};

    // 缺口数字跟着「补齐」按钮走：它们才是那颗按钮要处理的对象
    const upgradeCompress =
      (quality.upgradeMain?.withOriginal ?? 0) + (quality.upgradeCover?.pages ?? 0);
    const upgradeThumbs = quality.upgradeThumbs?.keys ?? 0;
    els.dlBackfill.textContent = `补齐原图 ${still.missingOriginals ?? 0}`;
    els.dlCompressAll.textContent = `补齐压缩 ${upgradeCompress}`;
    els.dlCompressAll.title =
      `将有原图的页面和封面升级至 q${quality.target ?? 50}。` +
      `${quality.upgradeMain?.needsOriginal ?? 0} 页需先补原图`;
    if (els.dlThumbs) els.dlThumbs.textContent = `补齐缩略图 ${upgradeThumbs}`;
    if (els.dlAvatars) {
      const avatars = stats.avatars ?? {};
      els.dlAvatars.textContent = `补齐作者头像 ${avatars.missing ?? 0}`;
      els.dlAvatars.title =
        `已缓存 ${avatars.cached ?? 0}/${avatars.authors ?? 0} 位作者的头像` +
        (avatars.failed
          ? `\n已跳过 ${avatars.failed} 位获取失败的作者`
          : '');
    }
    updateOrigSizesTitle();
  } catch {
    // 统计失败不影响下载面板本身
  }
}

/** 右栏的动图区块：一件都没有时按钮藏掉，剩下多少待编码写在 tooltip 里。 */
let lastUgoiraJob = null;

function renderUgoiraPanel(info) {
  if (!info) return;
  const job = info.job ?? {};
  lastUgoiraJob = job;

  // 一件动图都没有时这颗按钮也没意义，跟着藏掉（grid 会自动把后面的往前顶）
  els.dlUgoiraAll.hidden = info.total === 0;
  els.dlUgoiraAll.disabled = Boolean(job.running) || info.pending === 0;
  els.dlUgoiraAll.title =
    info.pending > 0
      ? `将 ${info.pending} 个动图包转为 AV1/MP4`
      : '动图已全部编码';
}

// 上一轮轮询看到的校验状态：点按钮时用它区分「刚开始」和「本来就在跑」
let verifyRunning = false;

/**
 * 媒体维护里的「校验文件」（原在下载按钮那排）。
 *
 * 一轮要跑半个多小时，所以按钮一直锁着、进度写在下方的状态行里；
 * 跑完保留一行结果，坏文件数不清零，看一眼就知道上一轮有没有揪出东西。
 */
function renderVerifyState(v) {
  const running = Boolean(v?.running);
  const checked = Number(v?.checked) || 0;
  const total = Number(v?.total) || 0;
  const broken = Array.isArray(v?.broken) ? v.broken.length : 0;

  verifyRunning = running;
  els.dlVerify.disabled = running;

  let text = '';
  if (running) {
    const percent = total > 0 ? Math.round((checked / total) * 100) : 0;
    text = `校验中 ${checked}/${total}（${percent}%）` + (broken > 0 ? ` · 已发现 ${broken} 个坏文件` : '');
  } else if (v?.finishedAt) {
    text = `上次校验：检查 ${checked} 个文件，坏 ${broken} 个`;
  }

  els.dlVerifyStatus.hidden = !text;
  els.dlVerifyStatus.textContent = text;
  els.dlVerifyStatus.classList.toggle('bad', !running && broken > 0);
}

/** 右栏的媒体维护区块：补原图 / 补压缩 / 补封面 / 补缩略图 / 补作者头像 / 清原图 / 清动图包 / 清未收藏共用一条进度。 */
const MAINT_LABELS = {
  backfill: '补齐原图',
  compress: '补齐压缩',
  covers: '补齐封面',
  thumbs: '补齐缩略图',
  avatars: '补齐作者头像',
  cleanup: '清理原图',
  'cleanup-low-quality': '清理低质量版本',
  'cleanup-ugoira': '清理动图包',
  'cleanup-unbookmarked': '清理未收藏',
  'backfill-orig-sizes': '补原图大小',
  'rebuild-index': '重建媒体索引',
};

/**
 * 「补原图大小」按钮的 tooltip：进度写在这里，因为按钮跑着的时候是锁住的，
 * 而 disabled 的按钮在 Chrome 里不弹鼠标事件、自带 title 也不会显示 ——
 * 所以 title 挂在外面那层 wrapper 上，锁着也能看到进度。
 */
let lastOrigSizesJob = null;

function updateOrigSizesTitle() {
  const base = '只查询大小，不下载原图。可中断续查';
  const lines = [];
  const job = lastOrigSizesJob;
  if (job && (job.running || Number(job.total) > 0)) {
    const done = Number(job.done) || 0;
    const failed = Number(job.failed) || 0;
    const total = Number(job.total) || 0;
    if (job.running) {
      const percent = total > 0 ? Math.round(((done + failed) / total) * 100) : 0;
      lines.push(`进行中 ${done + failed}/${total}（${percent}%）`);
    } else {
      lines.push(`上次：完成 ${done}，失败 ${failed}`);
    }
    if (job.current) lines.push(job.current);
  }
  // 还差多少页没量过 —— 服务端按「有文件、库里没大小」现算，和按钮的目标一致
  const missing = Number(lastMediaStats?.static?.missingSizes);
  if (Number.isFinite(missing) && missing > 0) {
    lines.push(`待查询 ${missing.toLocaleString('zh-CN')} 页`);
  }
  els.dlOrigSizesWrap.title = lines.length > 0 ? `${lines.join('\n')}\n${base}` : base;
}

function renderMaintPanel(job) {
  if (!job) return;
  const label = MAINT_LABELS[job.kind] ?? '媒体维护';
  const busy = Boolean(job.running);

  els.dlBackfill.disabled = busy;
  els.dlCompressAll.disabled = busy;
  els.dlCovers.disabled = busy;
  els.dlThumbs.disabled = busy;
  if (els.dlAvatars) els.dlAvatars.disabled = busy;
  els.dlOrigSizes.disabled = busy;
  if (els.dlRebuildIndex) els.dlRebuildIndex.disabled = busy;
  // 别的维护任务在跑时也保留这一颗的上次进度，不要被它们的进度覆盖掉
  if (job.kind === 'backfill-orig-sizes') lastOrigSizesJob = job;
  updateOrigSizesTitle();
  // 存储空间里那几枚清除按钮也归这条任务管：跑着的时候整块压暗、点不动。
  // 用类名而不是逐个 disabled —— 行是 refreshMediaStats 重画的，逐个数会把状态记住
  els.dlMedia.classList.toggle('busy', busy);
  els.dlMaintActions.hidden = !busy;
  els.dlMaintStatus.hidden = !busy && !Number(job.total);
  if (els.dlMaintStatus.hidden) return;

  // 字节数的含义按任务不同：补原图是下载、补压缩是产出、补大小是量到、清理是省出来的空间
  const bytesLabel =
    job.kind === 'backfill'
      ? '下载 '
      : job.kind === 'covers' || job.kind === 'thumbs' || job.kind === 'avatars'
        ? '写入 '
        : job.kind === 'compress'
          ? '输出 '
          : job.kind === 'backfill-orig-sizes'
            ? '量到 '
            : '省出 ';
  const bytes = job.bytes ? ` · ${bytesLabel}${formatBytes(job.bytes)}` : '';

  if (busy) {
    const percent = job.total > 0 ? Math.round(((job.done + job.failed) / job.total) * 100) : 0;
    els.dlMaintStatus.textContent =
      `${label} ${job.done + job.failed}/${job.total}（${percent}%）` +
      (job.current ? ` · ${job.current}` : '') +
      bytes;
  } else {
    els.dlMaintStatus.textContent =
      `上次${label}：完成 ${job.done}，失败 ${job.failed}` +
      bytes +
      (job.lastError ? ` · ${job.lastError}` : '');
  }
}

/**
 * 编码队列：AVIF 压缩（手动触发 + 批量下载借道）与动图编码共用一条，同一时间只跑一个。
 *
 * 一直显示（空闲也留着），行样式与下载队列一致：正在做的 ● 加进度条，
 * 排队中的 ○ 一行一个，最多 10 行，再多折成「以及另外 x 个」；
 * 完成 / 失败挪到标题右边，行里只留任务本身。
 * 压缩和编码在她眼里是一回事，不按类型分开说。
 */
function renderEncodePanel(job) {
  if (!job) return;

  els.dlEncodeActions.hidden = !job.running;

  const done = Number(job.done) || 0;
  const failed = Number(job.failed) || 0;
  els.dlEncodeStats.textContent = done || failed ? `完成 ${done} · 失败 ${failed}` : '';

  const rows = [];

  if (job.running) {
    const label = job.kind === 'ugoira' ? `${job.current} · 动图` : job.current;
    rows.push({
      key: `enc:${job.kind}:${job.currentPid}`,
      cls: job.currentFast ? 'dl-worker fast' : 'dl-worker',
      bar: job.progress,
      text: `${job.currentFast ? '⚡' : '●'} ${label}`,
    });

    const queued = job.queuedList ?? [];
    const room = Math.max(0, MAX_QUEUE_ROWS - 1);
    for (const task of queued.slice(0, room)) {
      const what =
        task.kind === 'ugoira'
          ? `${task.pid} · 动图`
          : task.kind === 'cover-avif'
            ? `${task.pid} · 封面`
            : `${task.pid} · 第 ${Number(task.page) + 1} 页`;
      rows.push({
        key: `encq:${task.kind}:${task.pid}:${task.page ?? ''}`,
        cls: task.fast ? 'dl-next fast' : 'dl-next',
        text: `${task.fast ? '⚡' : '○'} ${what}`,
      });
    }

    const hidden = (Number(job.queued) || 0) - Math.min(room, queued.length);
    if (hidden > 0) rows.push({ key: 'more', cls: 'more', text: `以及另外 ${hidden} 个` });
  } else {
    // 空闲：完成 / 失败在标题右边，这里只在出过错时留一行原因
    rows.push({ key: 'enc-idle', cls: job.lastError ? '' : 'idle', text: job.lastError ? `上次失败：${job.lastError}` : '空闲' });
  }

  paintRows(els.dlEncodeRows, rows);
}

let maintWasRunning = false;

/**
 * 编码完成的任务：就地热刷新对应卡片的封面，不整页重载网格。
 *
 * 动图：本地标记直接置真，卡片从「动图待编码」占位换成海报图，悬停即预览视频。
 * AVIF：缩略图按压缩版重新生成过，给 URL 加版本号绕开浏览器缓存再换图。
 * 大图里正在看的那个作品由 pollUgoiraVideo / 媒体等待逻辑自己接管，这里不碰。
 * seen 表按 60 秒过期：同一目标短时间内重复编码不再重复刷，隔久了（删了重编）还能再触发。
 */
const encodeDoneSeen = new Map();

function handleEncodeDone(list) {
  if (!Array.isArray(list) || list.length === 0) return;
  const now = Date.now();
  for (const [key, ts] of encodeDoneSeen) {
    if (now - ts > 60000) encodeDoneSeen.delete(key);
  }
  for (const item of list) {
    const key = `${item.kind}:${item.pid}`;
    if (encodeDoneSeen.has(key)) continue;
    encodeDoneSeen.set(key, now);
    hotUpdateEncodedCard(item);
  }
}

function hotUpdateEncodedCard({ kind, pid }) {
  const record = recordByPid(pid);
  if (!record) return;

  // 封面压完由 coverDone 那一路翻 hasCover；这里重画只会先闪一下占位
  if (kind === 'cover-avif') return;

  if (kind === 'ugoira') {
    record.localUgoira = true;
    record.localUgoiraVideo = true;
  } else {
    record._thumbV = Date.now();
  }

  const card = state.cardMap.get(String(pid));
  if (card) {
    refreshCard(card, record);
    loadCardImage(card);
  }
}

let pendingPoll = null;
function pollQueue() {
  // 慢请求期间，定时器和手动刷新共用同一个结果。
  pendingPoll ??= readQueueSnapshot().finally(() => { pendingPoll = null; });
  return pendingPoll;
}

async function readQueueSnapshot() {
  try {
    const snapshot = await api('/api/stats');
    // 刚从「服务没起来」里恢复：把状态与列表重新拉一遍，别停在旧数据上
    if (pollRetry > 0) {
      console.debug(`[poll] 服务已恢复，之前重试了 ${pollRetry} 次`);
      pollRetry = 0;
      clearTimeout(pollRetryTimer);
      loadState()
        .then(() => {
          reloadAll();
          if (sideOpen('left')) loadSidePanel();
        })
        .catch(() => {});
    }

    applyQueueState(snapshot.queue);
    renderDownloadPanel(snapshot);
    /* 页数账（/api/pagescope）不跟轮询走。
     * 它只在「下载从忙转闲」这一刻重算一次：数字本来也只在有页落盘时才会变，
     * 每秒扫一遍 22 万条换来的只是提前一秒跳动，代价是整条事件循环被占住。
     * 其余时机的刷新都在事件里：筛选取变化走 loadPage(true)，同步/重载走 reloadAll，
     * 轮询停下之前在 idleTicks 那段里再补一次。
     */
    const inFlight = inFlightCount(snapshot.queue);
    if (queueInFlightLast > 0 && inFlight === 0) void refreshScopeStats(true);
    queueInFlightLast = inFlight;
    renderUgoiraPanel(snapshot.ugoira);
    renderMaintPanel(snapshot.mediaJob);
    renderEncodePanel(snapshot.encode);
    void refreshMediaStats();
    renderSync(snapshot.sync, snapshot.queue?.pacer);
    renderDescriptionJob(snapshot.desc);
    renderProfileJob(snapshot.profile);
    renderFollowsSync(snapshot.follows);
    applyUnavailable(snapshot.unavailable);
    reportSaveState(snapshot.save);

    // 休息中也要继续轮询，否则横幅上的倒计时会停在原地不动
    const paused = Boolean(snapshot.queue.pacer?.paused);
    // 批量转换在跑时同样不能停轮询，否则顶部进度条会僵住
    const converting = Boolean(snapshot.convert?.running);
    const syncing = Boolean(snapshot.sync?.running);

    // 动图编码、批量补压缩、媒体维护都是后台任务，跑着就得继续轮询。
    // 编码队列只有一条，ugoira.job 与 encode 其实同源：前者还要驱动「编完刷新卡片」，两个都留
    const ugoiraBusy = Boolean(snapshot.ugoira?.job?.running);
    const encodeBusy = Boolean(snapshot.encode?.running);
    const maintBusy = Boolean(snapshot.mediaJob?.running);
    // 校验一轮半小时，也得让轮询陪着走，否则进度和按钮状态都停在开始那一刻
    const verifyBusy = Boolean(snapshot.verify?.running);
    // 批量抓简介同样要陪跑，否则「停止抓取」和进度都会停在开始那一刻
    const descBusy = Boolean(snapshot.desc?.running);
    const profileBusy = Boolean(snapshot.profile?.running);
    // 关注列表翻页一两分钟，也要让轮询陪着走，进度条和「再点停止」才跟得上
    const followsBusy = Boolean(snapshot.follows?.running);
    // 刷新页面时任务可能已经在跑或处于随机休息中。首次快照也要接上轮询，
    // 仅在停止条件里检查 paused 会让刷新后的倒计时停在初始读数。
    const busy = snapshot.queue.running || inFlight > 0 || paused || converting || syncing ||
      ugoiraBusy || encodeBusy || maintBusy || verifyBusy || descBusy || profileBusy || followsBusy;
    if (busy) startPolling();

    // 编码完成的卡片就地热刷新（快轮询里也调，这里兜一道）
    handleEncodeDone(snapshot.encode?.doneList);
    // 批量维护改了磁盘，统计缓存要强制刷一次
    if (maintWasRunning && !maintBusy) {
      void refreshMediaStats(true);
      // 清理未收藏是整件作品删掉的：网格里那些封面已经没有文件了，
      // 重拉一遍让它们回到「未下载」的占位，别留一堆破图
      if (snapshot.mediaJob?.kind === 'cleanup-unbookmarked') reloadAll();
      // 补齐作者头像跑完：还画着灰色占位的头像重新探一遍，不用整页刷新
      if (snapshot.mediaJob?.kind === 'avatars') reprobeAvatars();
    }
    maintWasRunning = maintBusy;

    // 同步刚结束：服务端已经把记录重载过，前端跟着拉一遍，别让界面停在旧数据上
    if (syncWasRunning && !syncing) {
      if (!snapshot.sync?.error && !snapshot.sync?.dryRun) {
        loadState().then(() => {
          reloadAll();
          if (sideOpen('left')) loadSidePanel();
        });
      }
    }
    syncWasRunning = syncing;

    // 还有行在淡出：再多轮询几拍到它淡完，否则那半透明的一行会留在原地
    if (!busy && !snapshot.queue.ghosts?.length) {
      idleTicks += 1;
      if (idleTicks >= 3) {
        stopPolling();
        // 停下来之前把最后一点变化（刚下完的那几页）算进口径，别停在旧数字上
        void refreshScopeStats(true);
      }
    } else {
      idleTicks = 0;
    }
  } catch {
    stopPolling();
    schedulePollRetry();
  }
}

/**
 * 在飞任务数：作品任务和单页任务都在同一条队列里，服务端直接给一个数。
 * 顶栏和右栏都用它，口径一致。
 */
function inFlightCount(q) {
  return q.pending + (q.activeCount ?? (q.active ? 1 : 0));
}

function applyQueueState(snapshot) {
  // 先把「哪一页真的落盘了」记进去，下面判断封面要不要转圈才准
  applyDonePages(snapshot.donePages);

  const done = new Set(snapshot.doneList ?? []);
  const coverDone = new Set(snapshot.coverDone ?? []);
  const novelDone = new Set(snapshot.novelDone ?? []);
  const failed = new Map(snapshot.failedList ?? []);
  const activeSet = new Set((snapshot.activeList ?? (snapshot.active ? [snapshot.active] : [])).map(String));

  for (const record of loadedRecords()) {
    const pid = String(record.pid);
    const card = state.cardMap.get(pid);
    let changed = false;

    // 小说：封面和正文分开翻状态，别套用插画那套「落页 = 有图」
    if (record.type === 'novel') {
      if (coverDone.has(pid) && !record.hasCover) {
        record.hasCover = true;
        record._coverV = Date.now();
        changed = true;
      }
      if (novelDone.has(pid) && !record.localNovel) {
        record.localNovel = true;
        changed = true;
      }
      if (failed.has(pid) && !record.error) {
        record.error = failed.get(pid);
        changed = true;
      }
      const busy = activeSet.has(pid) && !(record.hasCover && record.localNovel);
      if (busy !== record.downloading) {
        record.downloading = busy;
        changed = true;
      }
      if (changed && card) {
        refreshCard(card, record);
        // 封面刚到位：img 还停在 data-src，立刻换成真图
        if (record.hasCover) loadCardImage(card);
      }
      continue;
    }

    // 服务端说这一件有页落盘了：至少让它从「没封面」变成有封面
    if (done.has(pid) && !record.hasImage && !record.hasCover && !deletedImagePages.has(record)) {
      record.hasImage = true;
      record.localPages = [0];
      changed = true;
    }

    if (failed.has(pid) && !record.error) {
      record.error = failed.get(pid);
      changed = true;
    }

    // 第一页只要在本地，封面就有东西可看：补后面几页、或者图片还在编码队列里排着，
    // 都不该在封面上写「下载中」。每轮按事实重算，不沿用上一轮的值 ——
    // 以前跑完一件之后那个 continue 会把 downloading 永远留在 true 上。
    const firstReady = (record.localPages ?? []).includes(0);
    const downloading = !firstReady && activeSet.has(pid);

    if (downloading !== record.downloading) {
      record.downloading = downloading;
      changed = true;
    }

    if (changed && card) refreshCard(card, record);
  }
}

/** 刚落盘的页（已压好、文件在）：补进 localPages，页条和大图跟着更新。 */
const donePageSeen = new Set();
// 队列给的是滚动历史，删图前的完成消息会反复出现，不能当成重新下载的凭据。
const deletedImagePages = new WeakMap();

function rememberImagePage(record, page) {
  const removed = deletedImagePages.get(record);
  if (removed?.delete(page) && !removed.size) deletedImagePages.delete(record);
  if (record.hasImage && record.localPages?.includes(page)) return false;

  // 网格封面取第一项，补回较早的一页时要恢复自然顺序。
  record.localPages = [...new Set([...(record.localPages ?? []), page])].sort((a, b) => a - b);
  record.hasImage = true;
  const card = state.cardMap.get(String(record.pid));
  if (card?._record === record) refreshCard(card, record);
  if (lb.record === record) stripPid = null;
  return true;
}

function applyDonePages(list) {
  if (!Array.isArray(list) || list.length === 0) return;

  for (const item of list) {
    const pid = String(item.pid ?? '');
    const page = Number(item.page);
    if (!pid || !Number.isInteger(page)) continue;

    const key = `${pid}:${page}`;
    if (donePageSeen.has(key)) continue;
    if (donePageSeen.size > 2000) donePageSeen.clear();

    const record = recordByPid(pid);
    if (!record) continue;
    donePageSeen.add(key);
    if (deletedImagePages.get(record)?.has(page) || !rememberImagePage(record, page)) continue;

    if (lb.record === record) {
      const total = Math.max(1, Number(record.pages) || 1);
      // 用户主动补图时由对应请求切版本；队列先到也不能取消在途请求。
      const missing = els.lbImage.hidden || (els.lbImage.complete && !els.lbImage.naturalWidth);
      if (lb.index === page && !els.lightbox.hidden && !mediaWait.pid && missing) {
        showLightboxPage({ keepAction: true });
      } else renderPageStrip(record, total, lb.index);
    }
  }
}

// ---------- 右栏：下载管理 ----------

/** 队列行最多显示几条任务（在跑的 + 接下来要跑的），再多就折成「以及另外 x 个」。 */
const MAX_QUEUE_ROWS = 10;

/**
 * 队列行区按 key 复用元素地重画。
 *
 * 早先是每次轮询重写 innerHTML —— 正在淡出的那一行会被整个重造，
 * 过渡动画每次都被打断重来，永远淡不下去。所以这里按 key 留住元素、只改内容，
 * 元素什么时候该消失由「这一轮的行里没有它了」决定。
 *
 * 行：{ key, cls, bar?, text, fadeMs? }
 *   bar    进度条占比 0~1，不给就不画
 *   fadeMs 这一行要在多少毫秒内淡到透明（只启动一次，之后不再碰它）
 */
const rowPools = new WeakMap(); // 容器 -> Map(key -> 元素)

function paintRows(container, rows) {
  let pool = rowPools.get(container);
  if (!pool) {
    pool = new Map();
    rowPools.set(container, pool);
    // 第一次画之前，容器里只有 index.html 里那句「空闲」纯文本，清掉它
    container.textContent = '';
  }

  const seen = new Set();
  let cursor = container.firstElementChild;

  for (const row of rows) {
    seen.add(row.key);

    let el = pool.get(row.key);
    if (!el) {
      el = document.createElement('div');
      el.innerHTML = '<i class="row-bar"></i><span class="row-text"></span>';
      pool.set(row.key, el);
    }

    // 顺序：插到「下一个该在它前面的元素」之前就能保持列表顺序
    if (el !== cursor) container.insertBefore(el, cursor);
    else cursor = cursor.nextElementSibling;

    const cls = row.cls ? `dl-line ${row.cls}` : 'dl-line';
    if (el.className !== cls) el.className = cls;

    const bar = el.firstElementChild;
    const width = row.bar ? `${Math.min(100, Math.max(2, Math.round(row.bar * 100)))}%` : '0%';
    if (bar.style.width !== width) bar.style.width = width;

    const text = el.lastElementChild;
    if (text.textContent !== row.text) text.textContent = row.text;

    // 淡出只启动一次：反复重设 opacity / duration 会让动画一直从头再来
    if (row.fadeMs && !el.dataset.fading) {
      el.dataset.fading = '1';
      el.style.transition = `opacity ${row.fadeMs}ms linear`;
      el.style.opacity = '1';
      void el.offsetWidth; // 逼一次回流，1 → 0 才真的走过渡
      el.style.opacity = '0';
    } else if (!row.fadeMs && el.dataset.fading) {
      // 这一行被下一个任务接手了：撤掉淡出，快速亮回来（别用刚才那段很长的时长）
      delete el.dataset.fading;
      el.style.transition = 'opacity .18s ease';
      el.style.opacity = '1';
    }
  }

  for (const [key, el] of pool) {
    if (seen.has(key)) continue;
    el.remove();
    pool.delete(key);
  }
}

/**
 * 下载队列的行区：休息行、现取的单页、刚跑完正在淡出的行、正在跑的行、接下来要跑的几个。
 *
 * 100ms 快轮询也只调这一个函数 —— 只碰 dlQueueRows / dlQueueStats / queueState，
 * 不碰卡片、不碰来源统计，也不碰顶上那条进度（那条的宽度由口径统计算）。
 *
 * 任务之间要等限速：跑完的那一行占着位置淡出去，淡完了同一个位置才换上下一个任务；
 * 下一个任务如果还没收到字节，就写明「等待」，而不是挂一根不动的空进度条。
 */
function renderQueueRows(q) {
  // 两条车道（普通 / 快速）在界面上合成一条列表：快速车道的条目一律排在前面，
  // 但内部顺序（谁在跑、谁在排队）照旧
  const fastRows = [];
  const normalRows = [];

  // 一个 worker 一个槽位、一个槽位一行：跑完的那一行先淡着（ghost），
  // 淡完 / 或者下一个任务真的收到字节之后，同一行换上新任务亮回来。
  // 用槽位当 key 是刻意的 —— 换 key 就等于换元素，整块列表会往上一跳。
  // 顺序上 ghost 优先：淡出还没走完时，这一行显示的仍是刚跑完的那个任务。
  const slots = new Map();
  for (const ghost of q.ghosts ?? []) {
    slots.set(ghost.slot ?? ghost.key, { running: false, task: ghost });
  }
  for (const worker of q.workers ?? []) {
    const slot = worker.slot ?? worker.key;
    if (!slots.has(slot)) slots.set(slot, { running: true, task: worker });
  }

  const slotRows = [...slots.entries()].sort((a, b) => Number(a[0]) - Number(b[0]));

  for (const [slot, entry] of slotRows) {
    const task = entry.task;
    const fast = task.fast ? ' fast' : '';
    const target = task.fast ? fastRows : normalRows;

    if (entry.running) {
      target.push({
        key: `slot:${slot}`,
        // 还在等限速闸门：别画一根不动的空条，说明白它在等
        cls: `dl-worker${fast}${task.waiting ? ' waiting' : ''}`,
        bar: task.waiting ? null : task.ratio,
        text: `${task.fast ? '⚡' : '●'} ${queueTaskText(task)}${task.waiting ? ' · 等待' : ''}`,
      });
      continue;
    }
    target.push({
      key: `slot:${slot}`,
      cls: `dl-worker ghost${fast}`,
      bar: 1,
      text: `${task.fast ? '⚡' : '●'} ${queueTaskText(task)}`,
      // 用「到下一个请求还要等多久」当过渡时长：空档走完，这一行正好淡到透明
      fadeMs: Math.max(120, Math.round(Number(task.gapLeftMs) || 0)),
    });
  }

  // 接下来要跑的几个：快速车道先占位，挤不下就收成一行「以及另外 x 个」
  const head = q.pacer?.paused ? 1 : 0;
  const room = Math.max(0, MAX_QUEUE_ROWS - head - fastRows.length - normalRows.length);
  const nextFast = [];
  const nextNormal = [];
  for (const task of q.next ?? []) {
    if (task.fast) {
      if (nextFast.length < room) nextFast.push(task);
    } else if (nextFast.length + nextNormal.length < room) {
      nextNormal.push(task);
    }
  }

  const rows = [];
  // 休息中先说这件事，否则「没有进度」看着像卡住了
  if (q.pacer?.paused) {
    rows.push({ key: 'pacer', cls: 'now', text: `☾ 休息 ${formatCountdown(q.pacer.remainingMs)}` });
  }
  rows.push(...fastRows);
  for (const task of nextFast) {
    rows.push({
      key: task.key,
      cls: 'dl-next fast',
      text: `⚡ ${queueTaskText(task)}`,
    });
  }
  rows.push(...normalRows);
  for (const task of nextNormal) {
    rows.push({
      key: task.key,
      cls: 'dl-next',
      text: `○ ${queueTaskText(task)}`,
    });
  }

  const hidden = (Number(q.pending) || 0) - nextFast.length - nextNormal.length;
  if (hidden > 0) rows.push({ key: 'more', cls: 'more', text: `以及另外 ${hidden} 个` });

  if (rows.length === 0) rows.push({ key: 'idle', cls: 'idle', text: '空闲' });
  paintRows(els.dlQueueRows, rows);

  // 完成 / 失败挪到标题右边，行里只留任务
  const done = Number(q.pagesDone) || 0;
  const failed = Number(q.failedCount) || 0;
  els.dlQueueStats.textContent = done || failed ? `完成 ${done} · 失败 ${failed}` : '';

  const inFlight = inFlightCount(q);
  els.queueState.classList.toggle('busy', Boolean(inFlight));
  if (inFlight) {
    const pageCount = Number(q.pendingPages) || 0;
    const workCount = Number(q.pendingWorks) || 0;
    const parts = [];
    if (pageCount > 0) parts.push(`${pageCount} 页`);
    if (workCount > 0) parts.push(`${workCount} 件`);
    els.queueState.textContent = `队列 ${parts.length > 0 ? parts.join(' + ') : `${inFlight} 项`}`;
  } else {
    els.queueState.textContent = '';
  }
}

/** 一行任务的字：动图说动图，小说说小说/封面，页面任务说第几页（翻页任务标出「原图」）。 */
function queueTaskText(task) {
  if (task.kind === 'ugoira') return `${task.pid} · 动图`;
  if (task.kind === 'novel') return `${task.pid} · 小说`;
  if (task.kind === 'cover') return `${task.pid} · 封面`;
  const page =
    task.page === null || task.page === undefined
      ? '取页…'
      : `第 ${Number(task.page) + 1}${task.total ? `/${task.total}` : ''} 页`;
  return task.version === 'orig' ? `${task.pid} · 原图 · ${page}` : `${task.pid} · ${page}`;
}

/**
 * 右栏顶上那 4 个数和底下那条进度。
 *
 * 口径是「**当前筛选下**的所有作品页」—— 没加筛选时连作者抓回来、还没收藏的作品一起算，
 * 所以那里写「全部已知作品」，不是「全部收藏」。
 * 失效 / 取消按作品记，而且是 0 页可算的，所以不掺进这条：
 * 两种单位混在一根条上，长度就不再代表任何东西了。
 */
function renderSummary(data, filtered) {
  const pages = data?.pages ?? { total: 0, done: 0, missing: 0 };
  const total = Number(pages.total) || 0;
  const done = Number(pages.done) || 0;
  const missing = Number(pages.missing) || 0;

  if (glassUI) glassUI.showDownloadProgress(done, total, missing, Number(data?.dead) || 0);
  else els.dlSummary.innerHTML = `
    <div class="cell"><div class="v">${total}</div><div class="k">总页数</div></div>
    <div class="cell"><div class="v done">${done}</div><div class="k">已下载</div></div>
    <div class="cell"><div class="v miss">${missing}</div><div class="k">待下载</div></div>
    <div class="cell"><div class="v">${Number(data?.dead) || 0}</div><div class="k">失效/取消</div></div>
  `;

  // 两段按页数占满整条：左边已下载、右边待下载
  els.dlBarDone.style.width = `${total > 0 ? (done / total) * 100 : 0}%`;
  els.dlBarMiss.style.width = `${total > 0 ? (missing / total) * 100 : 0}%`;

  const works = Number(data?.works) || 0;
  // 不带额外筛选时口径是「库里所有作品」—— 来源都不选时池子里就有没收藏的那些
  const label = filtered ? '当前筛选' : '全部已知作品';
  els.dlScope.textContent = `${label} · ${works} 个作品`;

  // 「只下第一页」能不能点跟着这批作品走：当前筛选下都已有首张就没什么可补的
  scopeFirstMissing = Number(data?.firstMissing) || 0;
  updateBatchButtons();
}

/**
 * 右栏数字的口径刷新。
 *
 * 网格是分页取的，前端手里只有看过的那几页，算不出全集，所以这个数问服务端；
 * 筛选一变立刻重算，下载 / 编码在跑时跟着 1 秒的慢轮询往下走。
 * 同一套参数 400ms 内不重复算，快慢两路轮询撞在一起时不会打两份。
 */
const scopeStats = { key: '', at: 0, seq: 0 };

async function refreshScopeStats(force = false) {
  const params = listParams();
  const key = params.toString();
  if (!force && key === scopeStats.key && Date.now() - scopeStats.at < 400) return;

  const seq = ++scopeStats.seq;
  scopeStats.key = key;
  scopeStats.at = Date.now();

  try {
    const data = await api(`/api/pagescope?${key}`);
    if (seq !== scopeStats.seq) return; // 期间又换了筛选，这份已经是旧口径
    renderSummary(data, isFiltered());
  } catch {
    // 统计失败不影响下载面板本身
  }
}

/**
 * 「全部下载 / 只下第一页 / 清空」三个按钮的状态由两路数据共同决定：
 * 一路是筛选口径（/api/pagescope 的 firstMissing），一路是队列实况（慢轮询的 queue）。
 * 两路回来得先后不一，所以都写进变量再统一刷，避免互相把对方算的数盖掉。
 */
let scopeFirstMissing = 0;
let lastQueueSnapshot = null;

function updateBatchButtons() {
  const q = lastQueueSnapshot;
  const inFlight = q ? inFlightCount(q) : 0;

  els.dlAll.disabled = inFlight > 0;
  els.dlFirst.disabled = inFlight > 0 || scopeFirstMissing === 0;
  els.dlFirst.title = scopeFirstMissing > 0
    ? `补齐当前筛选中 ${scopeFirstMissing} 件作品的第一页`
    : '第一页已全部下载';
  els.dlClear.disabled = !q || (q.pending === 0 && !q.active);
}

function renderDownloadPanel(data) {
  renderGuardBanner(data.guard);
  renderPacerBanner(data.queue?.pacer);
  renderConvertBanner(data.convert);

  // 顶上那 4 个数字走 /api/pagescope（当前筛选的口径），这里只管队列和按钮
  const q = data.queue;
  renderQueueRows(q);

  lastQueueSnapshot = q;
  updateBatchButtons();
  renderVerifyState(data.verify);

  els.dlSources.innerHTML = data.sources
    .map((s) => {
      // 按来源也按页显示，鼠标悬停给出作品数
      const missingPages = s.pages?.missing ?? s.missing;
      const title = `${s.label}：${s.pages?.done ?? 0}/${s.pages?.total ?? 0} 页 · ${s.done}/${s.total} 个作品`;
      const empty = missingPages === 0;
      // 首张缺口：一个作品都没有首图时，右边那个「第一页」按钮就没必要点亮
      const noFirst = s.firstMissing ?? 0;
      return `
      <div class="dl-source-row">
        <button data-source="${s.key}" ${empty ? 'disabled' : ''} title="${escapeHtml(title)}">
          <span>${escapeHtml(s.label)}</span>
          <span class="n">${empty ? '✓' : missingPages}</span>
        </button>
        <button class="dl-source-first" data-source-first="${s.key}" ${noFirst === 0 ? 'disabled' : ''} title="补齐「${escapeHtml(s.label)}」中 ${noFirst} 件作品的第一页">第一页<span class="n">${noFirst}</span></button>
      </div>`;
    })
    .join('');

  glassUI?.applyForm(els.dlSources);
  const fails = (q.failedList ?? []).slice(-6).reverse();
  els.dlFails.innerHTML = fails.length
    ? `<div class="side-sub">最近失败</div><ul class="dl-fails">${fails
        .map(([pid, msg]) => `<li>${escapeHtml(pid)} · ${escapeHtml(msg)}</li>`)
        .join('')}</ul>`
    : '';
}

els.dlAll.addEventListener('click', async () => {
  els.dlAll.disabled = true;
  try {
    // 范围 = 当前筛选（来源 × 类型 × 作者 × 搜索），不再是「这一个分类」
    const data = await api(`/api/enqueue-all?${listParams().toString()}`, { method: 'POST' });
    // 被守卫拦下时队列不会动，直接刷新一次状态好把横幅显示出来
    if (data.blocked) { els.dlAll.disabled = false; await pollQueue(); return; }
    startPolling();
  } catch (err) {
    els.dlAll.disabled = false;
  }
});

/**
 * 批量「只下第一页」：source 为空表示所有来源。
 *
 * 服务端按 mode=first 只给「一张图都还没有」的作品排队，已经下过首张的直接跳过，
 * 所以重复点也不会白跑。
 */
async function enqueueFirstPages(source, btn) {
  btn?.setAttribute('disabled', '');
  try {
    // 指定了来源就是那一行的来源；没指定（顶端按钮）跟着当前筛选走
    const qs = source ? new URLSearchParams({ mode: 'first', source }) : listParams();
    qs.set('mode', 'first');
    const data = await api(`/api/enqueue-all?${qs.toString()}`, { method: 'POST' });
    // 被守卫拦下时队列不会动，直接刷新一次状态把横幅显示出来
    if (data.blocked) {
      await pollQueue();
      return;
    }
    startPolling();
  } catch {
    btn?.removeAttribute('disabled');
  }
}

els.dlFirst.addEventListener('click', () => enqueueFirstPages(null, els.dlFirst));

/**
 * 批量抓简介：范围与「全部下载」同一套当前筛选。
 *
 * 插画的简介列表接口里是空的，只能逐件走详情接口，所以事先把件数说清楚再开始；
 * 跑起来后按钮就地变「停止抓取」，进度条在下面 —— 上万件要按两秒一件慢慢走。
 * 小说不在此列：它的简介随收藏列表 / 作者作品列表一起入库。
 */
let descRunning = false;

function renderDescriptionJob(job) {
  if (!job) return;

  const running = Boolean(job.running);
  descRunning = running;
  els.dlDesc.disabled = false;
  els.dlDesc.textContent = running ? '停止抓取' : '抓取简介';
  els.dlDesc.classList.toggle('stop', running);
  els.dlDesc.title = running
    ? '当前请求完成后停止，保留已抓取的简介'
    : '补齐当前筛选中插画、漫画和动图的简介';

  els.dlDescMeta.hidden = !running && !job.finishedAt;
  els.dlDescBar.hidden = !running;
  if (els.dlDescMeta.hidden) return;

  if (running) {
    const percent = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
    els.dlDescFill.style.width = `${percent}%`;
    const failTail = job.failed ? ` · 失败 ${job.failed}` : '';
    els.dlDescMeta.textContent =
      `抓取简介 ${job.done}/${job.total}（已得 ${job.got}${failTail}）` +
      (job.current ? ` · ${job.current}` : '');
    els.dlDescMeta.title = job.lastError ? `最近一次失败：${job.lastError}` : '';
    return;
  }

  els.dlDescFill.style.width = '0%';
  els.dlDescMeta.textContent = job.error
    ? `抓取简介中断：${job.error}（已完成 ${job.done}，新增 ${job.got}）`
    : `上次抓取简介：完成 ${job.done}，新增 ${job.got}，失败 ${job.failed}`;
  const title = [];
  if (job.lastError) title.push(`最近一次失败：${job.lastError}`);
  if (job.finishedAt) title.push(new Date(job.finishedAt).toLocaleString('zh-CN'));
  els.dlDescMeta.title = title.join('\n');
}

els.dlDesc.addEventListener('click', async () => {
  if (descRunning) {
    await api('/api/descriptions/stop', { method: 'POST' }).catch(() => {});
    return;
  }

  const qs = listParams();
  let total = 0;
  try {
    ({ total } = await api(`/api/descriptions/preview?${qs.toString()}`));
  } catch {
    return;
  }

  if (total === 0) {
    window.alert('当前筛选下的插画、动图都已有简介（小说简介随列表入库，不算在内）。');
    return;
  }

  // 按 limiter 默认 2 秒 + 抖动粗估，只用来让人对「要不要现在点」有个数
  const minutes = Math.max(1, Math.round((total * 2.5) / 60));
  const ok = window.confirm(
    `当前筛选下有 ${total} 件作品缺简介，逐件从 pixiv 抓取：每件 1 次请求，约 ${minutes} 分钟。\n` +
      '随时可以停止，已经抓到的会保留。确定开始？',
  );
  if (!ok) return;

  els.dlDesc.disabled = true;
  try {
    await api(`/api/descriptions/start?${qs.toString()}`, { method: 'POST' });
    startPolling();
  } catch (err) {
    window.alert(`开始失败：${err?.message ?? err}`);
    els.dlDesc.disabled = false;
  }
});

/**
 * 媒体维护任务：补齐原图 / 补齐压缩 / 补齐封面 / 补齐缩略图（按钮在「媒体维护」），
 * 清理原图 / 清理动图包 / 清理未收藏（按钮是「存储空间」每行行尾那枚图标）。
 *
 * 同一时间只跑一个，跑着的时候按钮全锁住，停止走「媒体维护」下面的「停止维护」——
 * 批量任务可能几千页，没有停止入口等于绑架。
 */
const MAINT_ENDPOINTS = {
  backfill: '/api/media/backfill',
  compress: '/api/media/compress-all',
  covers: '/api/media/covers',
  thumbs: '/api/media/thumbs',
  avatars: '/api/media/avatars',
  cleanup: '/api/media/cleanup',
  'cleanup-low-quality': '/api/media/cleanup-low-quality',
  'cleanup-ugoira': '/api/media/cleanup-ugoira',
  'cleanup-unbookmarked': '/api/media/cleanup-unbookmarked',
  'backfill-orig-sizes': '/api/media/backfill-orig-sizes',
  'rebuild-index': '/api/media/rebuild-index',
};

const MAINT_CONFIRMS = {
  cleanup: '将删除所有「已有压缩版」的页的原图（压缩版保留），无法撤销。确定继续？',
  'cleanup-low-quality':
    '每个页面/封面只保留最高质量的主图与缩略图，删除更低质量的旧档；不会删除唯一一份。\n这些低档目前不会被显示，清理后要恢复只能重新压缩。确定继续？',
  compress: '把所有「有原图、没压缩」的页按配置画质压成 AVIF？压缩要占一段 CPU。',
  covers:
    '先向 pixiv 核对缺少封面文件的小说的封面地址，再按当前下载设置补齐（保留原图 / 压 AVIF）。\n会按图片限速慢慢跑，随时可以停。确定继续？',
  thumbs:
    '给所有已有本地文件的插画页和小说封面生成短边 512 的 AVIF 缩略图。\n' +
    '原图短边 ≤640 的会跳过、直接看大图；生成成功会顺手删掉同页旧 JPEG 缩略图。\n' +
    '会占一段 CPU，随时可以停。确定继续？',
  'cleanup-ugoira': '将删除所有「已经有视频」的动图 zip（视频保留，作品照样能看），无法撤销。确定继续？',
  'backfill-orig-sizes':
    '去 pixiv 逐页问「这张原图多大」？只发 HEAD 请求、不下载正文，按图片限速的节奏走，两万多页要跑很久。\n随时可以停，量到的会写进库，下次再点接着量剩下的。',
  'rebuild-index':
    '扫一遍 images/ 和 images/orig/，以磁盘为准校正媒体索引：\n' +
    '· 文件被手动删掉的条目会被清掉；\n' +
    '· 手动放进来的图片会被登记（压缩版按文件名认质量）；\n' +
    '· 动图的编码参数（crf / 帧数 / 时长）和其他磁盘上看不出来的信息会原样保留。\n' +
    '不会删除任何图片文件。启动时已经不再自动扫，所以只在需要时点。确定继续？',
};

/** 清理未收藏是唯一一个「按作品整个删」的动作，确认框里得把件数和体积说清楚。 */
function unbookmarkedConfirm() {
  const orphan = lastMediaStats?.unbookmarked;
  if (!orphan || !orphan.works) return '没有可清理的未收藏作品。';
  return (
    `将删除 ${orphan.works} 件未收藏作品的本地文件：` +
    `${orphan.pages} 页原图与压缩版、缩略图、动图包与视频、小说文本与封面，共 ${formatBytes(orphan.bytes)}。\n` +
    '只清理所有账号都没有收藏记录的可用作品。文件可能无法重新下载，删除无法撤销，确定继续？'
  );
}

/** 补作者头像要跑一两个小时，确认框里把位数和大概时长说清楚（每位约 3 秒）。 */
function avatarsConfirm() {
  const info = lastMediaStats?.avatars ?? {};
  const missing = Number(info.missing) || 0;
  const hours = Math.max(1, Math.round((missing * 3) / 3600));
  return (
    `给 ${missing} 位还没有头像的作者逐位抓一张小头像（每位一次接口 + 一张小图）。\n` +
    `按普通请求节奏大约要 ${hours} 小时，随时可以停，停下的下次接着补。` +
    (info.failed ? `\n已经跳过 ${info.failed} 位抓不到的（注销 / 没有头像地址）。` : '')
  );
}

async function startMaintenance(kind) {
  const confirmText =
    kind === 'cleanup-unbookmarked'
      ? unbookmarkedConfirm()
      : kind === 'avatars'
        ? avatarsConfirm()
        : MAINT_CONFIRMS[kind];
  if (confirmText && !window.confirm(confirmText)) return;

  try {
    const body = kind === 'cleanup-unbookmarked' ? { preview: lastMediaStats?.unbookmarked?.preview } : {};
    const res = await postJson(MAINT_ENDPOINTS[kind] ?? `/api/media/${kind}`, body);
    const queued = Number(res?.queued);
    if (Number.isFinite(queued) && queued === 0) {
      toast('没有需要处理的条目');
      return;
    }
    toast(Number.isFinite(queued) ? `${MAINT_LABELS[kind] ?? '维护'}：${queued} 项` : `开始${MAINT_LABELS[kind] ?? '维护'}`);
    startPolling();
  } catch (err) {
    toast(err.message, 'warn');
  }
}

els.dlBackfill.addEventListener('click', () => void startMaintenance('backfill'));
els.dlCompressAll.addEventListener('click', () => void startMaintenance('compress'));
els.dlCovers.addEventListener('click', () => void startMaintenance('covers'));
els.dlThumbs.addEventListener('click', () => void startMaintenance('thumbs'));
els.dlAvatars?.addEventListener('click', () => void startMaintenance('avatars'));
els.dlOrigSizes.addEventListener('click', () => void startMaintenance('backfill-orig-sizes'));
els.dlRebuildIndex?.addEventListener('click', () => void startMaintenance('rebuild-index'));

// 存储空间每行那枚清除按钮：动作写在按钮自己的 data-clean 上，
// 行会随统计重画，所以用委托而不是逐颗绑
els.dlMedia.addEventListener('click', (event) => {
  if (event.target.closest('.dl-media-vacuum')) {
    const btn = event.target.closest('.dl-media-vacuum');
    if (btn.disabled) return;
    void runVacuum();
    return;
  }
  const btn = event.target.closest('.dl-media-clean');
  if (!btn || btn.disabled) return;
  void startMaintenance(btn.dataset.clean);
});

/**
 * 整理数据库：VACUUM 把整个库重写一遍，回收删东西留下的空闲页。
 *
 * 服务端这一步是**同步**的（node:sqlite 只有同步 API），190 MB 的库实测 2.5 秒，
 * 这期间连轮询请求都排不上队。所以：
 *   - 先把全屏遮挡铺上再发请求，别让人对着一个假死的界面乱点；
 *   - 轮询停掉（startPolling 之前的状态要记住，结束后原样恢复），
 *     否则每秒一发的 pollQueue 会堆一堆注定超时的请求；
 *   - 请求回来无论成败都撤遮挡，不把用户困在里面。
 */
async function runVacuum() {
  const mask = els.vacuumMask;
  if (!mask || !mask.hidden) return; // 已经在跑

  const wasPolling = Boolean(pollTimer);
  stopPolling();

  // 遮罩上的副标题：把「预计省多少」提前说出来，等待才不显得莫名其妙
  const est = Number(lastMediaStats?.database?.estimatedReclaim) || 0;
  els.vacuumSub.textContent = est > 0
    ? `重写整个库以回收空闲页，预计省出约 ${formatBytes(est)}；期间界面会停住几秒`
    : '重写整个库以回收空闲页，期间界面会停住几秒';
  mask.hidden = false;

  try {
    const res = await postJson('/api/media/vacuum', {});
    const saved = Number(res?.reclaimed) || 0;
    const secs = ((Number(res?.ms) || 0) / 1000).toFixed(1);
    toast(
      saved > 0
        ? `数据库已整理：${formatBytes(res.beforeBytes)} → ${formatBytes(res.afterBytes)}，` +
            `省出 ${formatBytes(saved)}（${secs} 秒）`
        : `数据库已整理，没有可回收的空间（${secs} 秒）`,
    );
    // WAL 没截断说明有别的东西压着读事务，磁盘要等下次重启才真的变小
    if (res?.walTruncated === false) {
      toast('WAL 被占用，磁盘空间下次启动时才会真正释放', 'warn');
    }
    mediaStatsAt = 0;
    await refreshMediaStats(true);
  } catch (err) {
    toast(err.message, 'warn');
  } finally {
    mask.hidden = true;
    if (wasPolling) startPolling();
  }
}

els.dlMaintStop.addEventListener('click', async () => {
  // 补齐原图跑在下载队列里，其余三种在媒体任务里；两个都发，谁在跑谁停
  try {
    await Promise.all([
      postJson('/api/media/job/stop', {}).catch(() => {}),
      postJson('/api/media/backfill/stop', {}).catch(() => {}),
    ]);
    toast('已请求停止，当前这一条走完就停');
    startPolling();
  } catch (err) {
    toast(err.message, 'warn');
  }
});

els.dlUgoiraAll.addEventListener('click', async () => {
  if (lastUgoiraJob?.running) {
    try {
      await postJson('/api/ugoira/batch/stop', {});
      toast('已请求停止，当前这个编完就停');
    } catch (err) {
      toast(err.message, 'warn');
    }
    return;
  }

  if (!window.confirm('把所有还没编码的动图转成视频？编码很吃 CPU，可能要跑很久。')) return;
  try {
    await postJson('/api/ugoira/batch', {});
    toast('开始编码动图');
    startPolling();
  } catch (err) {
    toast(err.message, 'warn');
  }
});

els.dlEncodeStop.addEventListener('click', async () => {
  try {
    await postJson('/api/encode/stop', {});
    toast('已请求停止，当前这个走完就停');
  } catch (err) {
    toast(err.message, 'warn');
  }
});

els.dlClear.addEventListener('click', async () => {
  try {
    const data = await api('/api/queue/clear', { method: 'POST' });
    startPolling();
  } catch (err) {
  }
});

els.dlVerify.addEventListener('click', async () => {
  const already = verifyRunning;
  // 锁按钮只是防连点，真正的进度与解锁由 renderVerifyState 按轮询结果写
  els.dlVerify.disabled = true;
  try {
    await api('/api/verify', { method: 'POST' });
    toast(already ? '校验正在进行中' : '开始校验文件，这一轮可能要跑半小时');
    startPolling();
  } catch (err) {
    els.dlVerify.disabled = false;
  }
});

els.dlSources.addEventListener('click', async (event) => {
  // 每行右边那个「第一页」小按钮：只补这个来源的首张
  const firstBtn = event.target.closest('button[data-source-first]');
  if (firstBtn) {
    await enqueueFirstPages(firstBtn.dataset.sourceFirst, firstBtn);
    return;
  }

  const btn = event.target.closest('button[data-source]');
  if (!btn) return;
  btn.disabled = true;
  try {
    const data = await api(`/api/enqueue-all?source=${encodeURIComponent(btn.dataset.source)}`, {
      method: 'POST',
    });
    if (data.blocked) { btn.disabled = false; await pollQueue(); return; }
    startPolling();
  } catch (err) {
    btn.disabled = false;
  }
});

// ---------- 大图 ----------

const lb = {
  record: null,
  card: null,
  opening: null,
  details: null,
  index: 0,
  scale: 1,
  tx: 0,
  ty: 0,
  fitted: true, // 当前是否处于「适应可用区域」状态（双击时据此判断往哪切）
  version: 'auto', // auto = 原图优先；'orig' / 'compressed' 是用户临时切到的版本
  pendingVersion: '',
  mediaSeq: 0,
  mediaBoxSeq: 0,
  dragging: false,
  moved: false,
  startX: 0,
  startY: 0,
  originX: 0,
  originY: 0,
};

let stripPid = null;
let mangaSeries;

function mountSeries(record, options) {
  const series = createSeriesPanel({
    ...options, record, api, toast, openExternal,
    async open(next) {
      if (record.type !== 'novel') closeLightbox(false);
      const card = state.cardMap.get(String(next.pid));
      await openLightbox(card?._record ?? next, card);
    },
  });
  if (!glassUI) return series;
  const tabs = glassUI.mountSeriesTabs(options.listButton, options.seriesButton);
  return { destroy() { tabs.destroy(); series.destroy(); } };
}

// 网格里鼠标停在哪张卡片上 —— L / C 在非大图状态下操作这张
let hoveredRecord = null;

/**
 * 点开作品就记一次「最后查看时间」。
 *
 * 只发不等：失败不该挡住大图打开；本地的 last_viewed 先改掉，
 * 下次切到「最近浏览」重新拉列表时服务端已经落库。
 */
function markViewed(record) {
  if (!record?.pid) return;
  const pid = String(record.pid);
  const at = Date.now();
  record.last_viewed = at;
  api(`/api/view/${pid}`, { method: 'POST' }).catch(() => {});
}

async function openLightbox(record, card, origin = false, direction = 0) {
  let seq = nextMediaAction();
  lb.opening = null;
  if (!direction) glassUI?.viewer.stop();
  markViewed(record);
  if (record.type === 'novel') {
    await openReader(record, card);
    return;
  }

  lb.record = record;
  lb.card = card;
  lb.version = 'auto'; // 每次打开都回到「原图优先」，切换只在本次有效
  stripPid = null;
  lb.moved = false;
  lb.index = 0;
  // 箭头跟随当前作品，不能等首图加载。即使是本地图片，await 后再启用
  // 反向按钮也会丢掉从列表边界连续切换、马上折返的点击。
  syncRecordArrows();

  // 打开作品与翻页有不同寿命。等首图时允许在本作品内换页和选版本。
  const opening = { loading: true };
  lb.opening = opening;
  const ready = ensureDownloaded(record, card);
  // 缺图可能等数秒。保持查看器和翻页入口可用，旧图不能继续代表新作品。
  if (direction && record.downloading && !record.hasImage) {
    showLightboxPage({ horizontal: true, direction });
    seq = lb.mediaSeq;
  }
  await ready;
  if (lb.opening !== opening || lb.record !== record) return;
  lb.opening = null;

  // 没图也照样打开：失效作品还留着标题、作者、简介、标签，
  // 直接 return 会把「点一下看看是什么」这件事彻底堵死。
  const hasImage = Boolean(record.hasImage);

  // 队列快照可能比首图查询更早挂上实际图片。只接管还没离开加载态的舞台。
  if (opening.loading) {
    if (seq === lb.mediaSeq) showLightboxPage({ horizontal: true, direction });
    else showLightboxPage({ keepAction: true });
  }
  if (els.lightbox.hidden) {
    // 连续切作品仍是同一次查看。入口只记一次，不能把焦点从翻页按钮抢走。
    lb.returnFocus = document.activeElement;
    if (lb.returnFocus === document.body && card?.isConnected) {
      card.tabIndex = -1;
      lb.returnFocus = card;
    }
    els.lightbox.hidden = false;
    els.lightbox.focus({ preventScroll: true });
  }
  if (glassUI?.compactViewer.matches) els.lbPanel.scrollTop = 0;
  document.body.style.overflow = 'hidden';
  if (origin && glassUI) glassUI.viewer.open(record, card, origin, availRect());

  if (hasImage) fetchDescription(record);

  // 打开作品就把还缺的页整批排进快速队列：一页一条任务、排在队头。
  // 刚才没图的那些已经在 ensureDownloaded 里排过了，这里会因去重而新增 0 条。
  void enqueueMissingPages(record);
}

/**
 * 列表接口的简介大多是空的，打开时按需向详情接口要一次。
 *
 * 服务端不在请求里等 pixiv：没缓存就先回 pending，后台去抓。所以这里要自己
 * 隔一会儿再来问 —— 最多 4 次（约 5 秒）。好处是一口气翻多件没抓过简介的作品
 * 时，浏览器同源那 6 个连接不会被一个个「等详情」的请求占住。
 *
 * 后端现在回 `state`（have / empty / pending / error）。**只有 empty 才显示
 * 「这个作品没有简介」**，重试用完还停在 pending / error 就老实说「还没获取简介」，
 * 旁边那个刷新按钮可以手动再要一次。
 *
 * 注意 `descFetched` 只挡「同一件作品反复打开时重复发起」；重试走 attempt，
 * 不能被它挡掉 —— 以前把 descFetched 写成了「问过就不问」，重试其实一次都没跑过。
 */
function fetchDescription(record, attempt = 0) {
  if (record.description) return;
  if (record.type === 'novel' || record.status === 'unavailable') return;
  // 本次会话已经问过就不重复问；上次是 error 的允许重开时再试一次
  if (attempt === 0 && record.descFetched && record.descState !== 'error') return;

  if (attempt === 0) {
    record.descFetched = true;
    record.descState = 'pending';
  }

  api(`/api/description/${record.pid}`)
    .then((data) => {
      // 旧后端没有 state，按老字段推一个，别让升级期间整段空掉
      const state = data.state ?? (data.description ? 'have' : data.pending ? 'pending' : 'empty');

      if (state === 'have' && data.description) {
        record.description = data.description;
        record.descState = 'have';
        record.descError = '';
        if (lb.record === record) renderInfoPanel(record);
        return;
      }

      if (state === 'pending') {
        if (attempt < 4) {
          setTimeout(() => fetchDescription(record, attempt + 1), 1200);
        } else {
          record.descState = 'pending';
          if (lb.record === record) renderInfoPanel(record);
        }
        return;
      }

      if (state === 'error') {
        record.descState = 'error';
        record.descError = data.message ?? '抓取失败';
      } else {
        record.descState = 'empty';
        record.descError = '';
      }
      if (lb.record === record) renderInfoPanel(record);
    })
    .catch(() => {
      // 本地服务重启中之类：留成「还没获取」，绝不写成「没有简介」
      record.descState = 'error';
      record.descError = '本地服务没有响应';
      if (lb.record === record) renderInfoPanel(record);
    });
}

/**
 * 手动刷新简介。
 *
 * 后端保证：只有拿到有效的非空文本才写库；站点上确实空了且本地有旧文本时保留旧的、
 * 回一句 note。报错、无效数据一律不动本地，前端照实弹出来。
 */
async function refreshDescription(record) {
  if (!record) return;
  const pid = String(record.pid);
  try {
    const data = await api(`/api/description/${pid}/refresh`, { method: 'POST' });
    if (data.state === 'have' && data.description) {
      record.description = data.description;
      record.descState = 'have';
      record.descError = '';
      record.descFetched = true;
      if (data.note) toast(data.note, 'warn');
    } else if (data.state === 'empty') {
      record.description = '';
      record.descState = 'empty';
      record.descError = '';
      record.descFetched = true;
    } else {
      record.descState = 'error';
      record.descError = data.message ?? '刷新失败';
      toast(`刷新简介失败：${record.descError}`, 'err');
    }
  } catch (err) {
    record.descState = 'error';
    record.descError = err?.message || '本地服务没有响应';
    toast(`刷新简介失败：${record.descError}`, 'err');
  }
  if (lb.record === record) renderInfoPanel(record);
}

/**
 * 点开作品：把还没下载的页**整批**排进快速车道队头。
 *
 * 缺哪些页由服务端按磁盘实况算，一页一条任务；以前是在前端写个循环一张一张地
 * 借着 /api/full 去下（一次只管一页、还占着一条请求等结果），队列里永远只有一两条。
 * 哪一页落了盘由快照的 donePages 回来补页条，不用在这里等。
 */
async function enqueueMissingPages(record) {
  if (record.type === 'ugoira' || record.type === 'novel') return 0;
  try {
    const data = await api('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: record.pid }),
    });
    startPolling();
    state.submitted.add(String(record.pid));
    return Number(data.added) || 0;
  } catch (err) {
    if (err.status !== 400) record.error = err.message;
    return 0;
  }
}

function setPageThumbActive(item, active) {
  item.classList.toggle('active', active);
  item.tabIndex = active ? 0 : -1;
  if (active) item.setAttribute('aria-current', 'page');
  else item.removeAttribute('aria-current');
}

function renderPageStrip(record, totalPages, currentPage) {
  // 换作品和补下载都会重建页条。只跟随原本就在页条上的焦点。
  const follow = els.lbPages.contains(document.activeElement) && document.activeElement?.classList.contains('lb-page-thumb');
  const reveal = (directory) => {
    if (directory.hidden) return;
    const active = directory.querySelector('.lb-page-thumb.active');
    if (follow && active !== document.activeElement) active?.focus({ preventScroll: true });
    active?.scrollIntoView({ block: 'nearest' });
  };
  const manga = record.type === 'manga';
  if (mangaSeries && mangaSeries.record !== record) {
    mangaSeries.panel.destroy();
    mangaSeries = null;
  }
  if (!manga && totalPages <= 1) {
    els.lbPages.innerHTML = '';
    stripPid = null;
    if (follow) els.lightbox.focus({ preventScroll: true });
    return;
  }

  if (stripPid === String(record.pid)) {
    for (const el of els.lbPages.querySelectorAll('.lb-page-thumb')) {
      const active = Number(el.dataset.page) === currentPage;
      if (active !== el.classList.contains('active')) setPageThumbActive(el, active);
    }
    reveal(mangaSeries?.directory ?? els.lbPages);
    return;
  }

  stripPid = String(record.pid);
  const local = new Set(record.localPages ?? []);
  const frag = document.createDocumentFragment();
  // 分页条内容宽 172（200 - 左右 padding 14×2），按实际尺寸 × DPR 请求
  const target = Math.round(172 * (window.devicePixelRatio || 1));

  for (let i = 0; i < totalPages; i += 1) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'lb-page-thumb';
    item.dataset.page = String(i);
    item.setAttribute('aria-label', `第 ${i + 1} 页`);
    setPageThumbActive(item, i === currentPage);

    item.innerHTML = local.has(i)
      ? `<img loading="lazy" src="/api/thumb/${record.pid}/${i}?w=${target}&v=${record._thumbV ?? thumbUrlVersion}" alt=""><span class="num">${i + 1}</span>`
      : `${i + 1}`;

    item.addEventListener('click', () => stepPage(i - lb.index));
    frag.appendChild(item);
  }

  if (manga && !mangaSeries) {
    const tabs = document.createElement('div');
    tabs.className = 'lb-tabs';
    const listButton = document.createElement('button');
    const seriesButton = document.createElement('button');
    listButton.textContent = '目录';
    seriesButton.textContent = '系列';
    tabs.append(listButton, seriesButton);
    const directory = document.createElement('div');
    directory.className = 'lb-sheet-list';
    const container = document.createElement('section');
    container.className = 'series-list';
    els.lbPages.replaceChildren(tabs, directory, container);
    const panel = mountSeries(record, { directory, container, listButton, seriesButton,
      owner: accountUi.current, current: () => lb.record === record });
    mangaSeries = { record, panel, directory };
  }
  const directory = mangaSeries?.directory ?? els.lbPages;
  directory.replaceChildren(frag);
  reveal(directory);
}

// 简介行右侧的两个小图标：铅笔（追加提示词）与垃圾桶（删除译文）
const ICON_EDIT =
  '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path fill="currentColor" d="M11.06 1.94a1.5 1.5 0 0 1 2.12 0l.88.88a1.5 1.5 0 0 1 0 2.12l-8.2 8.2-3.4.7.7-3.4 7.9-8.5zm1.06 1.06-1.1 1.1 1.94 1.94 1.1-1.1a.5.5 0 0 0 0-.7l-.94-.94a.5.5 0 0 0-.7 0zM3.9 11.1l-.3 1.3 1.3-.3 6.5-7-1-1-6.5 7z"/></svg>';

const ICON_TRASH =
  '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path fill="currentColor" d="M6.2 1.5h3.6l.6 1.3H13v1.4H3V2.8h2.6l.6-1.3zM4.2 4.8h7.6l-.5 8.3a1.2 1.2 0 0 1-1.2 1.1H5.9a1.2 1.2 0 0 1-1.2-1.1l-.5-8.3zM6.4 6.3v6.2h1V6.3h-1zm2.2 0v6.2h1V6.3h-1z"/></svg>';

// 简介行右侧：手动重新向 pixiv 要一次简介（只对「还没获取」有意义，但不拦着）
const ICON_REFRESH =
  '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path fill="currentColor" d="M8 1.6a6.4 6.4 0 1 1-6.24 7.8h1.94A4.5 4.5 0 1 0 4.9 5.4L7 7.5H2.2V2.7l1.5 1.5A6.38 6.38 0 0 1 8 1.6z"/></svg>';

/**
 * 简介切段：空行优先，整篇没有空行时按单换行切。
 *
 * 必须与 src/ai.mjs 的 splitParagraphs 完全一致 —— 那边按这个切法把段落发给模型，
 * 这边按同一规则切原文与译文，段号才对得上。改一处就要改两处。
 */
function splitParagraphs(text) {
  const MAX_PARAGRAPHS = 60;
  const raw = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];

  let parts = raw
    .split(/\n\s*\n/)
    .map((piece) => piece.trim())
    .filter(Boolean);
  if (parts.length === 1 && raw.includes('\n')) {
    parts = raw
      .split('\n')
      .map((piece) => piece.trim())
      .filter(Boolean);
  }
  if (parts.length > MAX_PARAGRAPHS) {
    const merged = parts.slice(0, MAX_PARAGRAPHS - 1);
    merged.push(parts.slice(MAX_PARAGRAPHS - 1).join('\n'));
    parts = merged;
  }
  return parts;
}

/**
 * 简介卡片。
 *
 * 对照模式按段穿插：原文一段、它的译文紧跟在后（蓝色 + 左侧竖线）。
 * 段数一致才穿插，对不上就退成「原文整块 + 译文整块」——
 * 硬按位置拼会把完全无关的两段凑到一起，比不穿插更糟。
 */
function transCardHtml({ descParas, transParas, mode }) {
  const orig = (piece) => `<p class="tc-orig">${escapeHtml(piece)}</p>`;
  const trans = (piece) => `<p class="tc-trans">${escapeHtml(piece)}</p>`;

  // 只有译文、原文为空（简介被清掉或抓取失败）：无论哪档都只能显示译文
  if (!descParas.length) {
    return transParas.length ? `<div class="trans-card">${transParas.map(trans).join('')}</div>` : '';
  }

  if (mode === 'trans' && transParas.length) {
    return `<div class="trans-card">${transParas.map(trans).join('')}</div>`;
  }

  if (mode === 'both' && transParas.length) {
    const body =
      transParas.length === descParas.length
        ? descParas.map((piece, index) => orig(piece) + trans(transParas[index])).join('')
        : descParas.map(orig).join('') + transParas.map(trans).join('');
    return `<div class="trans-card">${body}</div>`;
  }

  return `<div class="trans-card">${descParas.map(orig).join('')}</div>`;
}

function mediaPressed(box) {
  return box?.querySelector('button:active, [data-lg-lifted="held"]');
}

function renderInfoPanel(record, { refreshMedia = false } = {}) {
  // 精简：分级 / AI / 类型做成胶囊，去掉来源和裸链接行
  const chips = [];
  if (Number(record.x_restrict) === 1) chips.push('<span class="chip-tag r18">R-18</span>');
  if (Number(record.x_restrict) === 2) chips.push('<span class="chip-tag r18">R-18G</span>');
  // aiType：0 未标注、1 作者声明非 AI、2 是 AI —— 只有 2 才配这个标签
  if (Number(record.ai_type) === 2) chips.push('<span class="chip-tag ai">AI 生成</span>');
  if (record.type === 'manga') chips.push('<span class="chip-tag type">漫画</span>');
  if (record.type === 'ugoira') chips.push('<span class="chip-tag type">动图</span>');
  if (record.removed === 'yes') chips.push('<span class="chip-tag">已取消收藏</span>');
  else if (record.status === 'unavailable') {
    const level = deadLevelOf(record);
    const note =
      level === 'dead-image'
        ? '作品已失效，但图片还在本地，可以照常看'
        : level === 'dead-meta'
          ? '作品已失效，图片没下载过，只剩标题与简介'
          : '作品已失效，本地只剩一条记录';
    chips.push(`<span class="chip-tag" title="${note}">${DEAD_LABEL[level] ?? '作品已失效'}</span>`);
  }
  // 公开 / 私密是收藏本身的属性，放在这里比藏在来源标签页里直观
  if (/Private$/.test(record.source ?? '')) chips.push('<span class="chip-tag private">私密收藏</span>');

  const dims = record.width && record.height ? `${record.width} × ${record.height}` : '';
  const pagesText = Number(record.pages) > 1 ? `${record.pages} 页` : '';
  const pub = record.published ? String(record.published).slice(0, 10) : '';
  const metaLine = [dims, pagesText, pub].filter(Boolean).join(' · ');

  const owned = record.bookmark_tags ?? [];
  const tags = record.tags ?? [];

  // 译文：标题短，不用切 —— 有译文就永远显示「原文 + 译文」两行（对照样式）。
  // 原文 / 译文 / 对照 三档只作用于简介，所以这里不看 transMode。
  const hasTranslation = Boolean(record.title_trans || record.desc_trans);
  const transMode = settings.transMode === 'trans' || settings.transMode === 'both' ? settings.transMode : 'orig';
  const titleText = displayTitle(record);
  const titleTrans = record.title_trans || '';

  let html = `<h3 data-open="${escapeHtml(record.url ?? '')}" title="在 pixiv 打开">${escapeHtml(titleText)}</h3>`;

  if (titleTrans) {
    html += `<div class="title-trans">${escapeHtml(titleTrans)}</div>`;
  }

  if (record.author) {
    html += `<div class="author-row">${
      record.author_id
        ? `<img class="author-avatar" src="${avatarUrl(record.author_id)}" loading="lazy" alt="">`
        : ''
    }<span class="author" data-author-page="${
      record.author_id ? `https://www.pixiv.net/users/${record.author_id}` : ''
    }">${escapeHtml(record.author)}</span></div>`;
  }

  if (chips.length) html += `<div class="chips">${chips.join('')}</div>`;
  if (metaLine) html += `<div style="color:var(--muted);margin-bottom:10px">${escapeHtml(metaLine)}</div>`;

  // 收藏标签是唯一能改的东西，所以标题右边直接挂入口；不能编辑的记录就不给按钮
  const editable = record.removed !== 'yes' && record.status !== 'unavailable';

  // 评分：星星可以直接点着改。左右半边分别对应奇数 / 偶数分
  const rating = ratingValueOf(record);
  const scoreStyle = rating
    ? `color:${ratingColor(rating)}${
        rating === 10 ? `;text-shadow:0 0 8px ${withAlpha(ratingHex(10), 0.6)}` : ''
      }`
    : '';
  html += `<div class="section section-row"><span>评分</span><span class="rating-score"${
    scoreStyle ? ` style="${scoreStyle}"` : ''
  }>${rating ? `${rating}/10` : '未评分'}</span></div>`;
  html += `<div class="panel-rating${editable ? '' : ' readonly'}">${starsHtml(rating, {
    pid: record.pid,
  })}</div>`;

  html += `<div class="section section-row"><span>我的收藏标签 <span class="sec-count">${owned.length}</span></span>${
    editable
      ? `<button type="button" class="section-btn" data-edit-bookmark="${escapeHtml(
          record.pid,
        )}" title="编辑收藏标签与公开状态 (E)">编辑</button>`
      : ''
  }</div>`;

  html += owned.length
    ? `<div class="taglist">${owned
        .map((t) => {
          const style = ratingTagInline(ratingValueOfTag(t));
          return `<span class="tag owned"${style ? ` style="${style}"` : ''}>${escapeHtml(t)}</span>`;
        })
        .join('')}</div>`
    : '<div class="empty-note">还没有打收藏标签</div>';

  if (tags.length) {
    html += `<div class="section">作品标签 <span class="sec-count">${tags.length}</span></div><div class="taglist">${tags
      .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
      .join('')}</div>`;
  }

  if (record.url) {
    html += `<a class="pid-link" href="${escapeHtml(record.url)}" target="_blank" rel="noopener">pid ${escapeHtml(
      record.pid,
    )} →</a>`;
  }

  // 简介：翻译相关的控件全部收在「作品简介」这一行右侧 ——
  // 三档切换（只作用于简介）、刷新、翻译 / 重翻、追加提示词、删除译文。
  const descText = isPlaceholderText(record.description) ? '' : String(record.description ?? '');
  const descTrans = record.desc_trans || '';
  const canTranslate = record.status !== 'unavailable' && record.removed !== 'yes';
  const stale = hasTranslation && record.trans_fresh === false;

  // 简介三态（2026-12-07）：后端说的才算数。
  // 只有后端明确回过 empty 才说「这个作品没有简介」；文本空但没拿到结论的
  // —— 正在抓、抓失败了、还没问过 —— 一律是「还没获取简介」。
  // 小说和失效作品没有可抓的简介，空就是空。
  const descState = descText
    ? 'have'
    : record.type === 'novel' || record.status === 'unavailable'
      ? 'empty'
      : record.descState === 'empty' || record.descState === 'have'
        ? 'empty' // 后端说「有」但取到的只剩占位符，当站点上已经删掉了
        : record.descState === 'error'
          ? 'error'
          : 'pending';

  // 没有简介的作品也要有这一行 —— 标题还能翻，翻完也要有地方删
  if (descText || descTrans || canTranslate) {
    const tools = [];

    // 刷新简介：手动再向 pixiv 要一次。放在最前面，因为它说的是「这段简介本身」
    if (canTranslate) {
      tools.push(
        `<button type="button" class="trans-icon" data-desc-refresh="${escapeHtml(
          record.pid,
        )}" title="刷新简介，失败时保留原内容">${ICON_REFRESH}</button>`,
      );
    }

    if (hasTranslation && descTrans) {
      tools.push(
        '<div class="seg trans-seg">' +
          `<button type="button" data-trans-mode="orig" class="${transMode === 'orig' ? 'on' : ''}">原文</button>` +
          `<button type="button" data-trans-mode="trans" class="${transMode === 'trans' ? 'on' : ''}">译文</button>` +
          `<button type="button" data-trans-mode="both" class="${transMode === 'both' ? 'on' : ''}">对照</button>` +
          '</div>',
      );
    }

    if (canTranslate) {
      tools.push(
        `<button type="button" class="section-btn" data-translate="${escapeHtml(record.pid)}">${
          hasTranslation ? '重翻' : '翻译'
        }</button>`,
      );
    }

    // 「编辑」= 追加一段提示词再翻一次；「删除」只清译文，原文与图片都不动
    if (hasTranslation && canTranslate) {
      tools.push(
        `<button type="button" class="trans-icon" data-trans-edit="${escapeHtml(
          record.pid,
        )}" title="追加提示词后重新翻译">${ICON_EDIT}</button>`,
      );
    }
    if (hasTranslation) {
      tools.push(
        `<button type="button" class="trans-icon danger" data-trans-delete="${escapeHtml(
          record.pid,
        )}" title="仅删除译文">${ICON_TRASH}</button>`,
      );
    }

    html += `<div class="section section-row trans-row"><span class="trans-label">作品简介${
      stale ? '<span class="trans-stale-dot" title="原文已更新，建议重翻">!</span>' : ''
    }</span><span class="trans-tools">${tools.join('')}</span></div>`;

    html += descText || descTrans
      ? transCardHtml({
          descParas: splitParagraphs(descText),
          transParas: splitParagraphs(descTrans),
          mode: hasTranslation ? transMode : 'orig',
        })
      : descState === 'empty'
        ? '<div class="empty-note">这个作品没有简介</div>'
        : descState === 'error'
          ? `<div class="empty-note">还没获取简介（${escapeHtml(record.descError || '抓取失败')}）</div>`
          : '<div class="empty-note">还没获取简介…</div>';
  }

  // 纵向翻页通常不改详情。保留滚动、选区和绑定，仍允许同一作品的
  // 评分、标签和简介异步更新。事件闭包捕获了记录对象，不能只比 pid。
  if (lb.details?.record !== record || lb.details.html !== html) {
    els.lbPanelBody.innerHTML = html;
    glassUI?.mountDetails(els.lbPanelBody);
    lb.details = { record, html };
    if (editable) {
      bindStars(
        els.lbPanel.querySelector('.panel-rating .stars'),
        () => ratingValueOf(record),
        (value, button) => setRating(record, value, button),
      );
    }
  }

  // 媒体条在详情滚动区之外：块常驻，换作品只换内容，
  // 这样两块各自滚动，媒体条不会被简介盖住
  let mediaBox = els.lbPanel.querySelector('[data-media-box]');
  if (record.type === 'novel' || (record.status === 'unavailable' && !record.hasImage)) {
    mediaBox?.remove();
    return;
  }
  // 简介、翻译和收藏更新与当前页媒体无关，不重发请求或打断进度。
  if (mediaBox && (!refreshMedia || mediaWait.pid)) return;
  if (!mediaBox) {
    mediaBox = document.createElement('div');
    mediaBox.className = 'media-box';
    mediaBox.setAttribute('data-media-box', '');
    els.lbPanel.appendChild(mediaBox);
  }

  // 复用版本选择器和操作按钮，避免推移开始时同步重建滤镜。切页立即
  // 移除删除入口并冻结旧操作。还按着的按钮不能把松手传给下一张图。
  const reuse = record.type !== 'ugoira' && mediaBox.querySelector('.media-seg') && !mediaPressed(mediaBox);
  mediaBox.inert = Boolean(reuse);
  const pending = reuse ? mediaBox.querySelector('.media-info') : mediaBox;
  pending.innerHTML = '<div class="empty-note">读取中…</div>';
  if (record.type === 'ugoira') void renderUgoiraBox(record);
  else void renderMediaBox(record, lb.index);
}

/* ── 媒体版本（原图 / 压缩） ───────────────────────────── */

// 会复用同一个作品对象、页码和媒体条。切走再切回，或在同页反向切换，
// 都必须让前一次请求失效。已提交的下载、压缩和删除仍由服务端完成。
function nextMediaAction(version = '') {
  endMediaWait();
  if (lb.pendingVersion && !version) syncMediaVersion();
  lb.pendingVersion = version;
  lb.mediaBoxSeq++;
  return ++lb.mediaSeq;
}

// .on 只记录舞台已切换的版本。玻璃滑块可以提前跟手，失败或取消时
// 从 .on 静默复位，不能再派发 click 触发一次下载。
function syncMediaVersion(active, track = els.lbPanel.querySelector('[data-media-box]')?.querySelector('.media-seg')) {
  if (!track) return;
  if (active) {
    for (const button of track.querySelectorAll('[data-media-version]')) {
      const on = button.dataset.mediaVersion === active;
      if (on === button.classList.contains('on')) continue;
      button.classList.toggle('on', on);
      if (!glassUI) button.setAttribute('aria-pressed', String(on));
    }
  }
  glassUI?.syncMediaVersion(track);
}

function mediaBoxGuard(box, record, page) {
  const seq = ++lb.mediaBoxSeq;
  return () => seq === lb.mediaBoxSeq && box.isConnected && lb.record === record &&
    lb.index === page && !mediaWait.pid;
}

/** 大图地址的版本参数：auto 时不带，交给服务端「原图优先」。 */
function fullImageUrl(record, page, version) {
  // <img> 不能带自定义请求头。复用服务端的 uid 核对，避免缺图时跨账号补下载。
  const uid = pageAccount === '-' ? '' : encodeURIComponent(pageAccount);
  const cache = version ? 't=' + Date.now() + '&' : '';
  const variant = version === 'orig' || version === 'compressed' ? '&v=' + version : '';
  return `/api/full/${record.pid}/${page}?${cache}uid=${uid}${variant}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

async function renderMediaBox(record, page) {
  const box = els.lbPanel.querySelector('[data-media-box]');
  if (!box || mediaWait.pid) return;
  const current = mediaBoxGuard(box, record, page);

  let info;
  try {
    info = await api(`/api/media/${record.pid}/${page}`);
  } catch {
    if (current()) {
      box.innerHTML = '<div class="empty-note">读取失败</div>';
      box.inert = false;
    }
    return;
  }
  // 等请求回来期间可能已经翻页或切走了
  if (!current()) return;

  // 显示哪一版以「实际拿到的那份」为准：
  // 没手动切过时是原图优先，原图不存在就显示压缩版 —— 按钮必须跟着这个结果，不能恒亮原图
  const active =
    lb.version === 'compressed'
      ? 'compressed'
      : lb.version === 'orig'
        ? 'orig'
        : info.hasOriginal
          ? 'orig'
          : 'compressed';
  // 原图删掉之后磁盘上量不到大小，退回库里那份 —— 压缩率照样算得出来
  const origBytes = info.hasOriginal ? info.origBytes : info.recordedOrigBytes;
  const ratio =
    origBytes > 0 && info.avifBytes > 0
      ? Math.max(0, Math.round((1 - info.avifBytes / origBytes) * 100))
      : null;

  const origRow = info.hasOriginal
    ? mediaRow({
        name: info.ext ? `原图 ${info.ext}` : '原图',
        dot: 'var(--seg-orig)',
        size: formatBytes(info.origBytes),
        act: mediaCleanBtn('data-media-action', 'delete-orig', '删除这一页的原图，无法撤销'),
      })
    : mediaRow({
        name: '原图',
        dot: 'var(--seg-orig)',
        note: mediaTag('未下载'),
        size: formatBytes(info.recordedOrigBytes),
        dim: true,
        title: info.recordedOrigBytes
          ? '这一页的原图不在本地，大小是下载时记进库的'
          : '这一页还没有下载原图',
      });

  const compNotes = [];
  if (info.quality) compNotes.push(`质量 ${info.quality}`);
  if (ratio !== null) compNotes.push(`省 ${ratio}%`);
  const compRow = info.hasCompressed
    ? mediaRow({
        name: '压缩 avif',
        dot: 'var(--seg-avif)',
        note: escapeHtml(compNotes.join(' · ')),
        size: formatBytes(info.avifBytes),
        act: mediaCleanBtn('data-media-action', 'delete-compressed', '删除这一页的压缩版，原图保留，无法撤销'),
      })
    : mediaRow({
        name: '压缩 avif',
        dot: 'var(--seg-avif)',
        note: mediaTag('未压缩'),
        dim: true,
        title: '这一页还没有压缩版',
      });

  const action = info.hasOriginal ? 'compress' : 'original';
  const label = info.hasOriginal ? '重新压缩…' : '下载原图';
  // 同页切版本期间仍允许反向切换。请求发出后才按下的按钮，也不能在
  // 用户松手之前被改成另一个操作。
  box.inert = false;
  const track = box.querySelector('.media-seg');
  const pressed = mediaPressed(box);
  if (track && (!pressed || track.contains(pressed))) {
    box.querySelector('.media-info').innerHTML = origRow + compRow;
    syncMediaVersion(active, track);
    const primary = box.querySelector('.media-actions button');
    if (primary.dataset.mediaAction !== action) {
      primary.dataset.mediaAction = action;
      (primary.querySelector(':scope > [data-glass-content]') || primary).textContent = label;
    }
    return;
  }

  box.innerHTML =
    '<div class="seg media-seg" role="group" aria-label="图片版本">' +
    `<button type="button" data-media-version="orig" aria-pressed="${active === 'orig'}" class="${active === 'orig' ? 'on' : ''}">原图</button>` +
    `<button type="button" data-media-version="compressed" aria-pressed="${active === 'compressed'}" class="${active === 'compressed' ? 'on' : ''}">压缩</button>` +
    '</div>' +
    `<div class="media-info">${origRow}${compRow}</div>` +
    `<div class="media-actions"><button type="button" data-media-action="${action}">${label}</button></div>`;
  glassUI?.mountMedia(box);
}

/* 媒体版本的一行：色点 / 名称 / 备注（缺省标记也放这里）/ 大小 / 行内删除。
   和「存储空间」那几行同一套路数，数字右对齐、等宽。 */
function mediaRow({ name, dot, note = '', size = '—', act = '', dim = false, title = '' }) {
  return (
    `<div class="media-row${dim ? ' dim' : ''}"${title ? ` title="${escapeHtml(title)}"` : ''}>` +
    `<i class="media-dot${dot ? '' : ' blank'}"${dot ? ` style="background:${dot}"` : ''}></i>` +
    `<span class="media-row-name">${escapeHtml(name)}</span>` +
    `<span class="media-row-note">${note}</span>` +
    `<span class="media-row-size">${escapeHtml(size)}</span>` +
    `<span class="media-row-act">${act}</span>` +
    '</div>'
  );
}

const mediaTag = (text) => `<span class="media-tag">${text}</span>`;

const mediaCleanBtn = (attr, action, title) =>
  `<button type="button" class="media-clean" ${attr}="${action}" title="${escapeHtml(title)}">${TRASH_ICON}</button>`;

/** 动图的媒体区：原 zip / 视频 mp4 两行，体积、帧数、CRF，以及编码 / 重编 / 删视频。 */
async function renderUgoiraBox(record) {
  const box = els.lbPanel.querySelector('[data-media-box]');
  if (!box) return;
  const current = mediaBoxGuard(box, record, lb.index);

  let info;
  try {
    info = await api(`/api/ugoira/info/${record.pid}`);
  } catch (err) {
    if (current()) box.innerHTML = `<div class="empty-note">读取失败：${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!current()) return;

  const zipRow = info.hasZip
    ? mediaRow({
        name: '原 zip',
        dot: 'var(--seg-ugoira)',
        size: formatBytes(info.zipBytes),
      })
    : mediaRow({
        name: '原 zip',
        dot: 'var(--seg-ugoira)',
        note: mediaTag('未下载'),
        size: formatBytes(info.recordedZipBytes),
        dim: true,
        title: info.recordedZipBytes
          ? 'zip 已经清掉了，大小是下载时记进库的'
          : '这一件的 zip 还没有下载',
      });

  const videoNotes = [
    info.hasVideo && info.frames ? `${info.frames} 帧` : '',
    info.hasVideo && info.durationMs ? `${(info.durationMs / 1000).toFixed(1)} 秒` : '',
  ].filter(Boolean);
  const videoTitle = [
    info.crf ? `CRF ${info.crf}` : '',
    info.width && info.height ? `${info.width}×${info.height}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const videoRow = info.hasVideo
    ? mediaRow({
        name: '视频 mp4',
        dot: 'var(--seg-video)',
        note: escapeHtml(videoNotes.join(' · ')),
        size: formatBytes(info.videoBytes),
        act: mediaCleanBtn('data-ugoira-action', 'delete-video', '删除编码好的视频，zip 留着还能重编'),
        title: videoTitle,
      })
    : mediaRow({
        name: '视频 mp4',
        dot: 'var(--seg-video)',
        note: mediaTag('未编码'),
        dim: true,
        title: '还没有编码成视频',
      });

  const actions = [];
  if (info.hasZip) {
    actions.push(
      `<button type="button" data-ugoira-action="${info.hasVideo ? 'reencode' : 'encode'}">${
        info.hasVideo ? '重编…' : '编码为视频'
      }</button>`,
    );
  }

  box.innerHTML =
    `<div class="media-info">${zipRow}${videoRow}</div>` +
    (actions.length ? `<div class="media-actions">${actions.join('')}</div>` : '');
  glassUI?.mountMedia(box);
}

/* ── 详情页等待进度：补原图 / 压缩都要等，得有条东西在动 ────
 * 单页的活儿说不清百分比（下载原图不知道总字节、压缩也不知道还剩多久），
 * 所以用一条往返滚动的进度条，配一句「排队第几个 / 正在做」。
 */

const mediaWait = { pid: '', page: -1, kind: '', timer: 0 };

function mediaProgressEl() {
  return els.lbPanel.querySelector('.media-progress');
}

function paintMediaWait(text) {
  const el = mediaProgressEl()?.querySelector('.media-progress-text');
  if (el && el.textContent !== text) el.textContent = text;
}

/**
 * 拿到真实比例就把进度条切成「定长」：宽度按比例走，不再往返滚动。
 * 拿不到（分块传输没有 Content-Length、或还在排队）就退回不定态。
 */
function paintMediaWaitRatio(ratio) {
  const bar = mediaProgressEl()?.querySelector('.media-progress-bar i');
  if (!bar) return;
  if (Number.isFinite(ratio)) {
    bar.classList.add('determinate');
    bar.style.width = `${Math.max(3, Math.min(100, Math.round(ratio * 100)))}%`;
  } else {
    bar.classList.remove('determinate');
    bar.style.width = '';
  }
}

/** 收起进度条并停掉轮询；重画媒体条时也会顺带把它清掉。 */
function endMediaWait() {
  clearInterval(mediaWait.timer);
  mediaWait.timer = 0;
  mediaWait.pid = '';
  mediaWait.page = -1;
  mediaWait.kind = '';
  mediaProgressEl()?.remove();
}

async function pollMediaWait() {
  const { pid, page, kind } = mediaWait;
  if (!pid) return;
  const seq = lb.mediaSeq;

  let info;
  try {
    info = await api(`/api/media/${pid}/${page}`);
  } catch {
    return;
  }
  // 这期间翻页 / 切作品 / 关掉了：别把文字写到别人的面板上
  if (seq !== lb.mediaSeq || mediaWait.pid !== pid || mediaWait.page !== page) return;
  if (String(lb.record?.pid ?? '') !== pid || Number(lb.index) !== Number(page)) {
    endMediaWait();
    return;
  }

  // 「前面还有 0 个」读着别扭：没排队就直接说正在做
  const task = kind === 'compress' ? info.task?.encode : info.task?.download;
  const ahead = task && !task.active ? task.ahead : 0;

  if (ahead > 0) {
    const verb = kind === 'compress' ? '压缩' : '下载原图';
    paintMediaWait(`排队${verb} · 前面还有 ${ahead} 个`);
    paintMediaWaitRatio(null);
    return;
  }

  const ratio = Number.isFinite(task?.ratio) ? task.ratio : null;
  const percent = ratio === null ? '' : ` ${Math.round(ratio * 100)}%`;
  if (kind === 'compress') paintMediaWait(`正在压缩…${percent}`);
  else if (task?.phase === 'compress') paintMediaWait(`正在压缩…${percent}`);
  else paintMediaWait(`正在下载原图…${percent}`);
  paintMediaWaitRatio(ratio);
}

function startMediaWait(record, page, kind) {
  endMediaWait();
  const box = els.lbPanel.querySelector('[data-media-box]');
  if (!box) return;

  mediaWait.pid = String(record.pid);
  mediaWait.page = Number(page);
  mediaWait.kind = kind;

  box.insertAdjacentHTML(
    'afterbegin',
    '<div class="media-progress">' +
      '<div class="media-progress-bar"><i></i></div>' +
      `<div class="media-progress-text">${kind === 'compress' ? '正在压缩…' : '正在下载原图…'}</div>` +
      '</div>',
  );
  mediaWait.timer = setInterval(() => void pollMediaWait(), 800);
  // 右栏的编码队列 / 下载进度也得跟着动，别让它在空闲状态下睡着
  startPolling();
}

async function downloadEmptyPage(button) {
  const record = lb.record;
  if (!record || String(record.pid) !== button.dataset.downloadRecord) return;
  const page = lb.index;
  // 空态按钮独立于媒体条。若下载失败，同页仍在途的媒体查询必须能结束读取态。
  endMediaWait();
  if (lb.pendingVersion) {
    lb.pendingVersion = '';
    syncMediaVersion();
  }
  const seq = ++lb.mediaSeq;
  const current = () => seq === lb.mediaSeq && lb.record === record && lb.index === page;
  button.disabled = true;
  try {
    await postJson('/api/download', { pid: record.pid, mode: 'full' });
    startPolling();
    if (!current()) return;
    toast('已加入下载队列');
    if (record.type === 'ugoira') {
      record.ugoiraPending = true;
      showLightboxPage();
      return;
    }
    // 保留用户配置的下载版本。队列按作品入队，舞台只等当前这一页。
    const ready = await waitForImagePage(record, page, { current, interval: 1500, timeout: 180000 });
    if (!current() || !els.lbImage.hidden) return;
    if (ready) showLightboxPage();
    else toast('这一页仍未就绪，请查看下载队列', 'warn');
  } catch (err) {
    if (current()) toast(err.message, 'warn');
  } finally {
    button.disabled = false;
  }
}

/** 切版本：缺哪一版就按需补，补完再换图。只在本次打开内有效。 */
async function switchMediaVersion(version, quality) {
  const record = lb.record;
  if (!record) return;
  const page = lb.index;
  const seq = nextMediaAction(version);
  const current = () => seq === lb.mediaSeq && lb.record === record && lb.index === page;
  const original = version === 'orig';
  function fail(message) {
    if (!current()) return;
    endMediaWait();
    lb.pendingVersion = '';
    syncMediaVersion();
    toast(message, 'warn');
  }

  // 指定质量即明确要求重压，已有压缩版也要执行。
  let prepare = quality != null;
  if (!prepare) {
    let info;
    try {
      info = await api(`/api/media/${record.pid}/${page}`);
    } catch (err) {
      return fail(`读取媒体信息失败：${err.message}`);
    }
    if (!current()) return;
    prepare = original ? !info.hasOriginal : !info.hasCompressed;
    if (!original && prepare && !info.hasOriginal) {
      return fail('没有原图，无法压缩');
    }
  }
  if (prepare) {
    startMediaWait(record, page, original ? 'orig' : 'compress');
    try {
      await postJson(original ? '/api/media/original' : '/api/media/compress', { pid: record.pid, page, quality });
    } catch (err) {
      return fail(`${original ? '原图下载' : '压缩'}失败：${err.message}`);
    }
    if (!current()) {
      // 已落盘的页仍属于原作品。晚于另一次删除才返回的旧响应不能复活它。
      if ((deletedImagePages.get(record)?.get(page) ?? 0) < seq && rememberImagePage(record, page) &&
          lb.record === record && lb.index !== page) {
        renderPageStrip(record, Math.max(1, Number(record.pages) || 1), lb.index);
      }
      return;
    }
    endMediaWait();
    if (quality != null) toast(`已按质量 ${Math.round(quality)} 重新压缩`);
  }

  lb.pendingVersion = '';
  const added = rememberImagePage(record, page);
  // 空态已经卸下图像和载入回调，必须重新挂载；普通换版本只改地址，保留缩放。
  if (els.lbImage.hidden) return showLightboxPage({ version });
  if (added) renderPageStrip(record, Math.max(1, Number(record.pages) || 1), page);
  lb.version = version;
  syncMediaVersion(version);
  els.lbImage.src = fullImageUrl(record, page, lb.version);
  void renderMediaBox(record, page);
}

function compressWithQuality() {
  if (!lb.record) return;
  const input = window.prompt('压缩质量（1–100，越高越清晰也越大）', '50');
  if (input === null) return;
  const quality = Number(input);
  if (!Number.isFinite(quality) || quality < 1 || quality > 100) {
    toast('质量要在 1–100 之间', 'warn');
    return;
  }

  return switchMediaVersion('compressed', quality);
}

const DELETE_LABELS = { orig: '原图', compressed: '压缩版', video: '视频' };

/**
 * 手动翻译当前作品（标题 + 简介）。
 *
 * 译文会写进 data/ 永久保留，第二次打开直接读，不再花 token。
 * 翻完自动切到「对照」——用户点翻译就是为了看译文，停在原文会让人以为没生效。
 */
/** 正在翻译的作品：按钮点了以后还没回来时，别让同一个 pid 再发一次。 */
const transBusy = new Set();

/**
 * 翻译一条作品。
 *
 * @param {object} record
 * @param {HTMLElement|null} button 触发它的按钮；「编辑」走弹窗时可以不传
 * @param {string} [extra] 追加给模型的提示词，只在这一次生效
 */
async function runTranslation(record, button, extra = '') {
  if (!record || transBusy.has(String(record.pid))) return;
  transBusy.add(String(record.pid));

  const original = button ? button.textContent : '';

  try {
    // 「编辑」不带按钮，也得有个「正在忙」的反馈，否则像什么都没发生
    if (button) {
      button.disabled = true;
      button.textContent = '翻译中…';
    } else {
      toast('翻译中…');
    }

    const res = await postJson(`/api/translate/${record.pid}`, extra ? { extra } : {});
    record.title_trans = res.title_trans ?? '';
    record.desc_trans = res.desc_trans ?? '';
    record.trans_hash = res.trans_hash ?? '';
    record.trans_fresh = true;

    if (settings.transMode === 'orig') {
      settings.transMode = 'both';
      saveSettings();
    }
    if (lb.record === record) renderInfoPanel(record);
    toast(
      res.truncated
        ? '翻译完成（简介过长，只翻了前 4000 字）'
        : res.aligned === false
          ? '翻译完成（段落数没对齐，先按整段显示）'
          : extra
            ? '已按追加要求重新翻译'
            : '翻译完成',
    );
  } catch (err) {
    toast(err.message, 'warn');
  } finally {
    transBusy.delete(String(record.pid));
    // 译文没变时会保留原按钮，也需要恢复。
    if (button) {
      button.disabled = false;
      button.textContent = original;
    }
  }
}

/** 「编辑」按钮：追加一段提示词后重新翻译。留空等于普通重翻。 */
function editTranslation(record) {
  if (!record) return;
  const extra = window.prompt(
    '要给 AI 追加什么要求？例如「术语按台湾译法」「人名保留英文」「简介只翻第一段」\n留空则以默认要求重翻。',
    '',
  );
  if (extra === null) return;
  void runTranslation(record, null, extra.trim());
}

/** 删除译文：只清这条作品的译文，原文和媒体都不动。想恢复再点一次「翻译」即可。 */
async function deleteTranslation(record) {
  if (!record) return;
  try {
    await postJson(`/api/translate/${record.pid}/delete`, {});
    for (const field of ['title_trans', 'desc_trans', 'trans_hash', 'trans_at', 'trans_model']) {
      delete record[field];
    }
    record.trans_fresh = false;
    settings.transMode = 'orig';
    saveSettings();
    if (lb.record === record) renderInfoPanel(record);
    toast('已删除译文');
  } catch (err) {
    toast(`删除失败：${err.message}`, 'warn');
  }
}

/** 详情面板里的删除：一次只删当前页的一版，删完立刻刷新舞台。 */
async function handleMediaDelete(action) {
  const record = lb.record;
  if (!record) return;
  const page = lb.index;

  const what = action === 'delete-orig' ? 'orig' : 'compressed';
  const label = DELETE_LABELS[what];
  if (!window.confirm(`确定删除这一页的${label}？无法撤销。`)) return;

  const seq = nextMediaAction();
  try {
    const res = await postJson('/api/media/delete', { pid: record.pid, page, what });
    // 操作已经生效，即使离开也要更新当时的记录，但不能重绘另一页。
    const deleted = !res.hasOriginal && !res.hasCompressed;
    if (deleted) {
      const removed = deletedImagePages.get(record) ?? new Map();
      removed.set(page, seq);
      deletedImagePages.set(record, removed);
      record.localPages = (record.localPages ?? []).filter((p) => Number(p) !== page);
      record.hasImage = record.localPages.length > 0;
      if (lb.record === record) stripPid = null;
    }
    if (seq !== lb.mediaSeq || lb.record !== record || lb.index !== page) return;
    toast(`已删除${label} · 释放 ${formatBytes(res.bytes)}`);
    showLightboxPage({ deleted });
  } catch (err) {
    if (seq === lb.mediaSeq) toast(`删除失败：${err.message}`, 'warn');
  }
}

async function handleUgoiraAction(action) {
  const record = lb.record;
  if (!record) return;
  const seq = lb.mediaSeq;
  const current = () => seq === lb.mediaSeq && lb.record === record;

  if (action === 'encode' || action === 'reencode') {
    const info = await api(`/api/ugoira/info/${record.pid}`).catch(() => null);
    if (!current()) return;
    const fallback = info?.crf ?? 45;
    const input = window.prompt('CRF（0–63，越高越小；动图默认 45）', String(fallback));
    if (input === null) return;
    const crf = Number(input);
    if (!Number.isFinite(crf) || crf < 0 || crf > 63) {
      toast('CRF 要在 0–63 之间', 'warn');
      return;
    }
    toast('正在编码…');
    try {
      const res = await postJson('/api/ugoira/encode', { pid: record.pid, crf });
      record.localUgoira = true;
      record.localUgoiraVideo = true;
      if (!current()) return;
      toast(`编码完成 · ${formatBytes(res.videoBytes)}`);
      showLightboxPage();
    } catch (err) {
      if (current()) toast(`编码失败：${err.message}`, 'warn');
    }
    return;
  }

  if (action === 'delete-video') {
    if (!window.confirm('确定删除编码好的视频？zip 会留着，之后还能重编。')) return;
    try {
      const res = await postJson('/api/media/delete', { pid: record.pid, scope: 'ugoira', what: 'video' });
      record.localUgoiraVideo = false;
      record.hasImage = Boolean(record.localUgoira);
      if (!current()) return;
      toast(`已删除视频 · 释放 ${formatBytes(res.bytes)}`);
      showLightboxPage();
    } catch (err) {
      if (current()) toast(`删除失败：${err.message}`, 'warn');
    }
    return;
  }
}

els.lbPanel.addEventListener('click', (event) => {
  if (event.target.closest('[data-media-box][inert]')) return;
  // 原图 / 压缩 切换（第 16 条）：缺哪版就按需补
  const mediaVersion = event.target.closest('[data-media-version]');
  if (mediaVersion) {
    const version = mediaVersion.dataset.mediaVersion;
    // 滑回当前段或重复选择时不重载。反向选择可以打断等待，坏图仍能重试。
    if (lb.pendingVersion === version) return;
    if (mediaVersion.classList.contains('on') && !els.lbImage.hidden && els.lbImage.naturalWidth) {
      if (lb.pendingVersion) nextMediaAction();
      return;
    }
    void switchMediaVersion(version);
    return;
  }

  const ugoiraAction = event.target.closest('[data-ugoira-action]');
  if (ugoiraAction) {
    void handleUgoiraAction(ugoiraAction.dataset.ugoiraAction);
    return;
  }

  const transMode = event.target.closest('[data-trans-mode]');
  if (transMode) {
    settings.transMode = transMode.dataset.transMode;
    saveSettings();
    if (lb.record) renderInfoPanel(lb.record);
    if (glassUI && !event.detail && !transMode.isConnected)
      els.lbPanelBody.querySelector('[data-trans-mode].on')?.focus({ preventScroll: true });
    return;
  }

  const translateBtn = event.target.closest('[data-translate]');
  if (translateBtn) {
    void runTranslation(lb.record, translateBtn);
    return;
  }

  if (event.target.closest('[data-trans-edit]')) {
    editTranslation(lb.record);
    return;
  }

  if (event.target.closest('[data-trans-delete]')) {
    void deleteTranslation(lb.record);
    return;
  }

  // 简介刷新：用户看到「还没获取简介」时的出口
  if (event.target.closest('[data-desc-refresh]')) {
    void refreshDescription(lb.record);
    return;
  }

  const mediaAction = event.target.closest('[data-media-action]');
  if (mediaAction) {
    const action = mediaAction.dataset.mediaAction;
    if (action === 'original') void switchMediaVersion('orig');
    else if (action === 'compress') void compressWithQuality();
    else void handleMediaDelete(action);
    return;
  }
  // 「编辑」按钮：改收藏标签 / 公开状态
  if (event.target.closest('[data-edit-bookmark]')) {
    openBookmarkEditor(lb.record);
    return;
  }

  const title = event.target.closest('h3[data-open]');
  if (title && title.dataset.open) {
    openExternal(title.dataset.open);
    return;
  }

  // pid 链接是 <a target="_blank">，默认会在 Edge 里开，这里拦下来交给系统浏览器
  const pidLink = event.target.closest('a.pid-link');
  if (pidLink) {
    event.preventDefault();
    openExternal(pidLink.getAttribute('href'));
    return;
  }

  const author = event.target.closest('[data-author-page]');
  if (author && author.dataset.authorPage) {
    openExternal(author.dataset.authorPage);
  }
});

let ugoiraReadyTimer = null;

/**
 * 动图正在后台编码：隔一会儿问一次，编好了就把舞台换成视频。
 *
 * 下载完的 zip 会自动进编码队列（和 AVIF 压缩共用一条），
 * 所以这里不用按钮，等着就行。
 */
function pollUgoiraVideo(record) {
  clearTimeout(ugoiraReadyTimer);
  const seq = lb.mediaSeq;
  const current = () => seq === lb.mediaSeq && lb.record === record;
  const tick = async () => {
    if (!current()) return;
    try {
      const info = await api(`/api/ugoira/info/${record.pid}`);
      if (!current()) return;
      if (info.hasVideo) {
        record.localUgoira = true;
        record.localUgoiraVideo = true;
        record.ugoiraPending = false;
        record.hasImage = true;
        const card = state.cardMap.get(String(record.pid));
        if (card) refreshCard(card, record);
        if (lb.record === record) showLightboxPage();
        return;
      }
      // zip 刚落盘：把标记补上，舞台换成「编码中」，下一轮继续等视频
      if (info.hasZip && !record.localUgoira) {
        record.localUgoira = true;
        record.hasImage = true;
        record.ugoiraPending = true;
        const card = state.cardMap.get(String(record.pid));
        if (card) refreshCard(card, record);
        if (lb.record === record) showLightboxPage();
        return;
      }
      // 正在编就顺手报个百分比，等的人心里有数
      if (Number.isFinite(info.encodingProgress)) {
        const statusEl = els.lbEmpty.querySelector('[data-encode-status]');
        if (statusEl) statusEl.textContent = `编码中 ${Math.round(info.encodingProgress * 100)}%`;
      }
    } catch {
      /* 服务暂时不可用，等下一轮 */
    }
    if (current()) ugoiraReadyTimer = setTimeout(tick, 2000);
  };
  ugoiraReadyTimer = setTimeout(tick, 1200);
}

function stopUgoiraPolling() {
  clearTimeout(ugoiraReadyTimer);
}

function showLightboxPage({ deleted = false, version = 'auto', keepAction = false, horizontal = false, direction = 0 } = {}) {
  const record = lb.record;
  if (!record) return;
  if (!keepAction) nextMediaAction();
  const loading = Boolean(lb.opening && !deleted && !record.hasImage);
  if (lb.opening) lb.opening.loading = loading;

  // 翻页就重新计算：本地有哪一版就用哪一版（原图优先），不把上一页的选择带过来。
  // 切作品时 openLightbox 也会重置一次。
  lb.version = version;

  // 动图是一段视频，不分页；record.pages 对它是帧数，不能拿来当页码用
  const isUgoira = record.type === 'ugoira';
  const totalPages = isUgoira ? 1 : Math.max(1, Number(record.pages) || 1);
  const page = lb.index;

  const hasVideo = isUgoira && Boolean(record.localUgoiraVideo);
  const hasZip = isUgoira && Boolean(record.localUgoira);
  // 其他页有图时 hasImage 仍为真。删空这一页后再请求 /api/full 会触发重新下载。
  const showImage = !isUgoira && !deleted && Boolean(record.hasImage);
  const showEmpty = !showImage && !hasVideo;

  // 先把加载提示当作新作品的一页推入。首图赶在提示移完之前到达时，
  // 只更新轨道里的内容，不中断当前推移，也不为同一作品再推一次。
  if (direction || els.lbEmpty.hidden || !glassUI?.viewer.turning) {
    glassUI?.viewer.turn(horizontal, direction, lb.fitted);
  }
  glassUI?.viewer.setPages?.(page, totalPages);
  lb.dragging = false;
  els.lbStage.classList.toggle('lb-empty', showEmpty);
  els.lbImage.hidden = !showImage;
  els.lbVideo.hidden = !hasVideo;

  if (showImage) {
    els.lbEmpty.hidden = true;
    els.lbImage.style.visibility = '';
    // 媒体查询可能早于 /api/full 按需补图完成。队列也可能在 load 前已把
    // 缺页标成本地页，所以要在发请求前记录。手动换版本后由该操作负责刷新。
    const missing = !record.localPages?.includes(page);
    const seq = lb.mediaSeq;
    els.lbImage.onload = () => {
      // 翻回已删的页时，/api/full 也可能按需补齐它。加载成功才更新页条。
      if (lb.record !== record || lb.index !== page) return;
      if (rememberImagePage(record, page)) renderPageStrip(record, totalPages, page);
      if (missing && seq === lb.mediaSeq && lb.version === 'auto') void renderMediaBox(record, page);
      // 解码后才有 naturalWidth/clientWidth，fit 的基准尺寸这时才有效
      if (lb.fitted) resetTransform();
      else applyTransform();
      glassUI?.viewer.loaded(lb.fitted);
    };
    els.lbImage.onerror = () => {
      if (lb.record !== record || lb.index !== page) return;
      els.lbImage.hidden = true;
      els.lbEmpty.textContent = '图片载入失败，可以继续翻页';
      els.lbEmpty.hidden = false;
      glassUI?.viewer.loaded();
    };
    els.lbImage.src = fullImageUrl(record, page, lb.version);
    renderPageStrip(record, totalPages, page);
    stopStageVideo();
    stopUgoiraPolling();
  } else if (hasVideo) {
    els.lbEmpty.hidden = true;
    els.lbImage.onload = null;
    els.lbImage.onerror = null;
    els.lbImage.removeAttribute('src');
    els.lbImage.style.visibility = 'hidden';
    renderPageStrip(record, 1, 0);
    stopUgoiraPolling();
    playStageVideo(record);
  } else {
    els.lbImage.onload = null;
    els.lbImage.onerror = null;
    els.lbImage.removeAttribute('src');
    els.lbImage.style.visibility = 'hidden';
    renderPageStrip(record, loading || deleted || record.type === 'manga' ? totalPages : 1, page);
    stopStageVideo();
    renderEmptyStage(record, loading ? 'loading' : hasZip || record.ugoiraPending ? 'ugoira' : 'plain');
    // 有 zip 说明编码已排上队（或正在编）；连 zip 都没有但后端正在下，
    // 就一起等 —— 后端负责下和编，前端只看结果
    if (!loading && (hasZip || (isUgoira && record.ugoiraPending))) pollUgoiraVideo(record);
    else stopUgoiraPolling();
  }

  renderInfoPanel(record, { refreshMedia: true });

  resetTransform();
  if (showEmpty) glassUI?.viewer.loaded();
}

/** 舞台上的动图：同一个 pid 不重复 load，切作品时才换源。 */
function playStageVideo(record) {
  const video = els.lbVideo;
  const pid = String(record.pid);
  const current = () => lb.record === record && video === els.lbVideo && !video.hidden && video.dataset.pid === pid;
  video.onloadeddata = () => {
    if (current()) glassUI?.viewer.loaded();
  };
  video.onerror = () => {
    if (!current()) return;
    // 视频坏了也要能退回到「重新编码」，而不是留一块黑。
    video.hidden = true;
    stopStageVideo();
    renderEmptyStage(record, 'ugoira');
    glassUI?.viewer.loaded();
  };
  if (video.dataset.pid !== pid) {
    video.dataset.pid = pid;
    video.src = `/api/video/${pid}`;
    video.poster = `/api/ugoira/poster/${pid}`;
    video.load();
  }
  if (video.readyState >= 2) video.onloadeddata();
  video.play().catch(() => {
    // 自动播放被浏览器拦下：控件还在，用户点一下就能看
  });
}

function stopStageVideo() {
  const video = els.lbVideo;
  if (!video) return;
  // 注意不能按 hidden 判断：调用方通常刚把它设成 hidden，这时才最需要停掉并清源
  if (!video.dataset.pid && !video.getAttribute('src')) return;
  video.onloadeddata = video.onerror = null;
  video.pause();
  video.removeAttribute('src');
  video.removeAttribute('poster');
  delete video.dataset.pid;
  video.load();
}

/**
 * 沿某个方向找下一个「还能看」的作品。
 *
 * 失效作品（status=unavailable）既没有图也下载不了，翻上去只会被强行弹回网格，
 * 所以翻页时直接跳过它们。
 */
function neighborRecord(delta) {
  const start = Number(lb.record?._idx);
  if (!Number.isInteger(start)) return null;

  for (let i = start + delta; i >= 0 && i < state.total; i += delta) {
    const candidate = recordAt(i);
    if (!candidate) {
      // 相邻页还没拉：先把这一页要过来，按钮这一轮先按「没有」处理
      ensureGridPages(i, i);
      return null;
    }
    if (candidate.status === 'unavailable') continue;
    return candidate;
  }
  return null;
}

function hasPrevRecord() {
  return Boolean(neighborRecord(-1));
}

function hasNextRecord() {
  return Boolean(neighborRecord(1));
}

function syncRecordArrows() {
  els.lbPrev.disabled = !hasPrevRecord();
  els.lbNext.disabled = !hasNextRecord();
}

/**
 * 舞台铺满整个窗口，但左右两栏是盖在上面的浮层，所以「可用区域」要把它们刨掉。
 * left/right 是适应缩放时的预留空间，width/height 是剩余空间。
 */
function availRect() {
  const W = els.lbStage.clientWidth;
  const H = els.lbStage.clientHeight;

  // A narrow viewer keeps both panels below the stage.
  if (glassUI?.compactViewer.matches) return { W, H, left: 0, right: 0, width: W, height: H };

  // 浮栏外侧留白也占用舞台，左右栏宽度随视口变动。用真实内边界给适应和收放动画共用。
  let left = els.lbPages?.childElementCount ? els.lbPages.offsetLeft + els.lbPages.offsetWidth : 0;
  const right = els.lbPanelBody?.childElementCount ? W - els.lbPanel.offsetLeft : 0;
  if (glassUI && !left && right) {
    // 页条为空时仍按它的设计位置对齐竖图。宽图只预留本来就空着的部分，
    // 避免为了对齐而缩小。隐藏元素没有 offsetWidth，但仍有计算后的布局尺寸。
    const rail = getComputedStyle(els.lbPages);
    const nominal = Math.round(parseFloat(rail.left) + parseFloat(rail.width));
    left = Math.min(nominal, Math.max(0, W - right - els.lbImage.clientWidth));
  }

  return { W, H, left, right, width: Math.max(120, W - left - right), height: H };
}

/**
 * 回到「适应可用区域」：
 * 图片本身按整屏 fit（CSS max-width/max-height），这里再叠一个 scale 把它收进
 * 左右两栏之间的区域，并把中心从屏幕中心平移到可用区域的中心。
 */
function resetTransform() {
  const img = els.lbImage;
  const area = availRect();

  lb.fitted = true;
  lb.tx = (area.left - area.right) / 2; // 可用区域中心相对屏幕中心的偏移
  lb.ty = 0;

  const baseW = img.clientWidth;
  const baseH = img.clientHeight;
  if (!baseW || !baseH) {
    lb.scale = 1;
    applyTransform();
    return;
  }

  // 上限 1：图片比可用区域小时保持原尺寸，不放大（放大只会糊）
  lb.scale = Math.min(area.width / baseW, area.height / baseH, 1);
  applyTransform();
}

function applyTransform() {
  els.lbImage.style.transform = `translate(${lb.tx}px, ${lb.ty}px) scale(${lb.scale})`;
}

/** 1:1 显示真实像素时的 scale —— 百分比以它为 100%。 */
function oneToOneScale() {
  const img = els.lbImage;
  const fitWidth = img.clientWidth;
  const natural = img.naturalWidth;
  if (!fitWidth || !natural) return 1;
  return natural / fitWidth;
}

/** 同一作品内翻页（↑ ↓ / PgUp / PgDn）。到头就停住，不会跳到别的作品。 */
function stepPage(delta) {
  const record = lb.record;
  if (!record || !delta || record.type === 'ugoira') return;

  const totalPages = Math.max(1, Number(record.pages) || 1);
  const next = lb.index + delta;
  if (next < 0 || next >= totalPages) return;

  lb.index = next;
  showLightboxPage({ direction: delta });
}

/** 切换到上/下一个作品（← →），顺手跳过已失效的。 */
function stepRecord(delta) {
  const target = neighborRecord(delta);
  if (!target) return;
  const targetCard = state.cardMap.get(String(target.pid));
  // 保持背景、侧栏和焦点稳定。小说由独立的阅读器接管。
  const slide = glassUI && target.type !== 'novel';
  if (!slide) closeLightbox(false);
  void openLightbox(target, targetCard, false, slide ? delta : 0);
}

function closeLightbox(animate = true) {
  if (animate !== false) glassUI?.viewer.close(lb.record, lb.card, lb.index, lb.fitted);
  else glassUI?.viewer.stop();
  mangaSeries?.panel.destroy();
  mangaSeries = null;
  // 基础外观切作品会先关后开。隐藏灯箱会清掉 :active，但同一节点
  // 在松手前重新出现时，浏览器仍可能把这次点击派给它。
  const box = els.lbPanel.querySelector('[data-media-box]');
  if (mediaPressed(box)) box.remove();
  els.lightbox.hidden = true;
  els.lbImage.removeAttribute('src');
  stopStageVideo();
  stopUgoiraPolling();
  nextMediaAction();
  els.lbImage.onload = null;
  els.lbImage.onerror = null;
  els.lbEmpty.hidden = true;
  lb.opening = null;
  lb.record = null;
  lb.details = null;
  document.body.style.overflow = '';
  if (lb.returnFocus?.isConnected && (document.activeElement === document.body || els.lightbox.contains(document.activeElement))) {
    lb.returnFocus.focus({ preventScroll: true });
  }
  lb.returnFocus = null;
}

els.lbStage.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= 400;

    const factor = Math.exp(-delta * 0.0016);
    const next = Math.min(8, Math.max(0.15, lb.scale * factor));
    if (next === lb.scale) return;

    const rect = els.lbStage.getBoundingClientRect();
    const cx = event.clientX - rect.left - rect.width / 2;
    const cy = event.clientY - rect.top - rect.height / 2;
    const ratio = next / lb.scale;
    lb.tx = cx - (cx - lb.tx) * ratio;
    lb.ty = cy - (cy - lb.ty) * ratio;
    lb.scale = next;
    lb.fitted = false;
    applyTransform();
  },
  { passive: false },
);

els.lbStage.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  if (event.target.dataset.glassPageStep) event.preventDefault();
  lb.dragging = true;
  lb.moved = false;
  lb.originX = event.clientX;
  lb.originY = event.clientY;
  lb.startX = event.clientX - lb.tx;
  lb.startY = event.clientY - lb.ty;
});

els.lbStage.addEventListener('click', (event) => {
  if (lb.moved) return;
  const step = Number(event.target.dataset.glassPageStep);
  if (step) stepPage(step);
  else if (event.target === els.lbStage) closeLightbox();
});

window.addEventListener('mousemove', (event) => {
  if (!lb.dragging) return;
  if (Math.hypot(event.clientX - lb.originX, event.clientY - lb.originY) > 4) lb.moved = true;
  lb.tx = event.clientX - lb.startX;
  lb.ty = event.clientY - lb.startY;
  applyTransform();
});

window.addEventListener('mouseup', () => {
  lb.dragging = false;
});

// 双击：适应可用区域 ↔ 1:1（按原图像素）
els.lbStage.addEventListener('dblclick', (event) => {
  if (event.target !== els.lbImage) return;
  event.stopPropagation();
  if (lb.fitted) {
    const target = oneToOneScale();
    if (target > 1.01) {
      const area = availRect();
      lb.fitted = false;
      lb.scale = Math.min(8, target);
      lb.tx = (area.left - area.right) / 2;
      lb.ty = 0;
      applyTransform();
    }
  } else {
    resetTransform();
  }
});

// 窗口尺寸变化时，处于「适应」状态就重新算一遍，否则图片会跑到区域外
let resizeFrame = 0;
window.addEventListener('resize', () => {
  if (els.lightbox.hidden || !lb.fitted || resizeFrame) return;
  // 旋转时侧栏和舞台会同时换布局。在同一帧对齐，避免迟到的回调覆盖手动缩放。
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    if (!els.lightbox.hidden && lb.fitted) resetTransform();
  });
});

els.lbClose.addEventListener('click', closeLightbox);
els.lbCopy.addEventListener('click', () => copyLink(lb.record));
els.lbShare.addEventListener('click', () => openSharePicker(lb.record));
els.lbPrev.addEventListener('click', () => stepRecord(-1));
els.lbNext.addEventListener('click', () => stepRecord(1));

// ---------- 小说阅读器 ----------

let readerRecord = null;

/** 阅读器左侧的收藏标签。编辑完成后要单独重画，所以抽出来。 */
function renderReaderTags(record) {
  els.rdTags.innerHTML = (record.bookmark_tags ?? [])
    .map((t) => {
      const style = ratingTagInline(ratingValueOfTag(t));
      return `<span${style ? ` style="${style}"` : ''}>${escapeHtml(t)}</span>`;
    })
    .join('');
}

let readerSequence = 0;
const readerWrites = createReadingQueue();
let readerSession;
let readerFocus;

async function openReader(record, card) {
  readerSession?.destroy();
  readerSession = null;
  const sequence = ++readerSequence;
  const current = () => sequence === readerSequence && readerRecord === record;
  if (els.reader.hidden) readerFocus = document.activeElement;
  readerRecord = record;
  els.reader.hidden = false;
  els.reader.classList.add('rd-wait');
  document.body.style.overflow = 'hidden';
  els.rdClose.focus();
  els.rdTitle.textContent = displayTitle(record);
  els.rdAuthor.textContent = displayAuthor(record);
  renderReaderTags(record);
  els.rdLink.href = /^https?:\/\//i.test(record.url) ? record.url : 'https://www.pixiv.net/novel/show.php?id=' + record.pid;
  els.rdCoverBox.replaceChildren();
  els.rdBody.textContent = '正在读取正文…';
  const owner = accountUi.current;
  const url = '/api/novel/' + record.pid;
  const ownerParam = owner ? '&uid=' + encodeURIComponent(owner) : '';

  function showCover() {
    const img = document.createElement('img');
    img.alt = '作品封面';
    img.src = `/api/cover/${record.pid}?v=${record._coverV ?? thumbUrlVersion}`;
    els.rdCoverBox.replaceChildren(img);
  }

  try {
    await readerWrites.drain(record.pid);
    if (!current()) return;
    const [data, markup] = await Promise.all([
      api(url + '?reader=1' + ownerParam), import('./novel-markup.js?v=1'),
    ]);
    if (!current()) return;
    if (String(data.pid) !== String(record.pid) || (owner && owner !== data.reading.uid)) {
      throw new Error('作品或账号已变更，请重新打开');
    }
    record.hasCover = Boolean(data.cover);
    record.localNovel = true;
    if (data.cover) showCover();
    else {
      const button = document.createElement('button');
      button.textContent = '补封面';
      button.onclick = async () => {
        button.disabled = true;
        button.textContent = '补取中…';
        try {
          const result = await api(url + '?cover=1&uid=' + encodeURIComponent(data.reading.uid));
          if (!current()) return;
          if (!result.cover) throw new Error('暂无可用封面');
          record.hasCover = true;
          showCover();
          if (card?.isConnected && card._record === record) refreshCard(card, record);
        } catch (error) {
          if (!current()) return;
          button.disabled = false;
          button.textContent = '重试';
          toast(error.message, 'warn');
        }
      };
      els.rdCoverBox.append(button);
    }
    els.reader.classList.remove('rd-wait');
    readerSession = createNovelReader({
      root: els.reader, record, data, markup, settings, saveSettings, api, toast, current, writes: readerWrites,
      series: options => mountSeries(record, options),
      onProgress(percent) {
        record.readingPercent = percent;
        const visible = state.cardMap.get(String(record.pid));
        if (visible?._record === record && els.reader.hidden) refreshCard(visible, record);
      },
    });
    if (card?.isConnected && card._record === record) refreshCard(card, record);
  } catch (err) {
    if (!current()) return;
    els.rdBody.textContent = '读取失败：' + err.message + '　';
    const retry = document.createElement('button');
    retry.textContent = '重试';
    retry.onclick = () => openReader(record, card);
    els.rdBody.append(retry);
  }
}

function closeReader() {
  if (els.reader.hidden) return;
  readerSession?.destroy();
  const card = state.cardMap.get(String(readerRecord?.pid));
  if (card?._record === readerRecord && card._sig !== cardSignature(readerRecord)) refreshCard(card, readerRecord);
  readerSession = null;
  readerSequence++;
  readerRecord = null;
  els.reader.hidden = true;
  els.rdBody.replaceChildren();
  els.rdCoverBox.replaceChildren();
  document.body.style.overflow = '';
  if (readerFocus?.isConnected) readerFocus.focus({ preventScroll: true });
  readerFocus = null;
}

els.rdClose.addEventListener('click', closeReader);

// ---------- 编辑收藏 ----------

/**
 * 编辑收藏对话框。
 *
 * 只负责收集输入，真正的顺序保证在服务端：写 pixiv 成功（200）→ 才改本地。
 * 所以这里失败时**不能**先改 record 再等响应 —— 只有 200 才动内存里的对象。
 *
 * 打开时用本地数据填（秒开），想核对网站上此刻的状态就点「从 pixiv 读取」。
 */
const bm = {
  sequence: 0,
  reading: null,
  record: null,
  kind: 'illust',
  tags: [],
  isPrivate: false,
  workTags: [],
  myTags: [],
  limit: 10,
  saving: false,
  filter: '',
};

/** 和 pixiv 输入框一致：空格 / 逗号 / 顿号 / 分号都当分隔符。 */
function splitTagText(raw) {
  return String(raw)
    .split(/[,，、;；\s]+/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function isVisibleBookmark(record) {
  return record && record.removed !== 'yes' && record.status !== 'unavailable';
}

function setBmStatus(text, tone = 'ok') {
  const el = els.bmStatus;
  if (!el) return;
  el.textContent = text;
  el.className = `bm-status ${tone}`;
  el.hidden = !text;
  clearTimeout(setBmStatus.timer);
  if (text && tone === 'ok') {
    setBmStatus.timer = setTimeout(() => {
      el.hidden = true;
    }, 4000);
  }
}

function showBmHint(text, isError = false) {
  const el = els.bmHint;
  el.textContent = text;
  el.classList.toggle('err', isError);
  el.hidden = !text;
  clearTimeout(showBmHint.timer);
  if (text) {
    showBmHint.timer = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }
}

function updateBmSaveState() {
  if (!els.bmSave) return;
  els.bmSave.disabled = bm.saving;
  els.bmSave.textContent = bm.saving ? '保存中…' : '保存';
  els.bmFetch.disabled = bm.saving || Boolean(bm.reading);
  els.bmRemove.disabled = bm.saving;
  // 写入期间只锁定会变更草稿的控件。标签搜索仍可用，失败时继续编辑原草稿。
  for (const field of [els.bmTagInput, els.bmWorkTags, els.bmMineTags, els.bmRating, els.bmRestrict]) {
    if (field) field.inert = bm.saving;
  }
}

// “从 pixiv 读取”只允许替换点击时的草稿。后续编辑优先，即使改回原值也不复活旧请求。
function discardBmRead() {
  if (!bm.reading) return;
  bm.reading = null;
  setBmStatus('');
  updateBmSaveState();
}

function renderBmChips() {
  for (const old of els.bmTagInput.querySelectorAll('.bm-chip')) old.remove();

  const frag = document.createDocumentFragment();
  for (const tag of bm.tags) {
    const chip = document.createElement('span');
    const rating = ratingValueOfTag(tag);
    chip.className = `bm-chip${rating ? ' rating' : ''}`;
    if (rating) chip.setAttribute('style', ratingTagInline(rating));
    chip.innerHTML = `<span>${escapeHtml(tag)}</span><button type="button" aria-label="移除 ${escapeHtml(
      tag,
    )}">×</button>`;
    chip.querySelector('button').addEventListener('click', () => {
      discardBmRead();
      bm.tags = bm.tags.filter((item) => item !== tag);
      renderBmChips();
    });
    frag.appendChild(chip);
  }
  els.bmTagInput.insertBefore(frag, els.bmTagEntry);

  els.bmCount.textContent = `${bm.tags.length} / ${bm.limit}`;
  els.bmTagEntry.placeholder =
    bm.tags.length >= bm.limit ? '已达上限' : '输入标签后回车';
  syncBmClouds();
  syncBmRating();
  updateBmSaveState();
}

/** 弹窗里当前的评分；收藏标签里没有 `n/10` 就是 0 分。 */
function bmRatingValue() {
  for (const tag of bm.tags) {
    const value = ratingValueOfTag(tag);
    if (value) return value;
  }
  return 0;
}

/**
 * 头部那排星星：评分依旧是收藏标签里的 `n/10`，这里只是换了输入方式 ——
 * 点星只改 bm.tags，等按「保存」才写 pixiv。加新分会顶掉旧的，清除就是删掉那条标签。
 */
function setBmRating(value) {
  const rest = bm.tags.filter((item) => !isRatingTag(item));
  if (value > 0) {
    if (rest.length >= bm.limit) {
      showBmHint(`收藏标签最多 ${bm.limit} 个`, true);
      return;
    }
    bm.tags = [...rest, `${value}/10`];
  } else {
    bm.tags = rest;
  }
  discardBmRead();
  renderBmChips();
}

/** 只重画星星（不重建 DOM，免得正点着的时候元素被换掉）。 */
function syncBmRating() {
  const stars = els.bmRating?.querySelector('.stars');
  if (stars) paintStars(stars, bmRatingValue());
}

function renderBmRating() {
  if (!els.bmRating) return;
  els.bmRating.innerHTML =
    '<span class="bm-rating-label">评分</span>' +
    starsHtml(bmRatingValue(), { pid: bm.record?.pid ?? '' });
  bindStars(els.bmRating.querySelector('.stars'), bmRatingValue, setBmRating);
}

/** 只切换云里标签的选中样式，不重建 DOM（否则点到一半会闪）。 */
function syncBmClouds() {
  const set = new Set(bm.tags);
  for (const cloud of [els.bmWorkTags, els.bmMineTags]) {
    if (!cloud) continue;
    for (const btn of cloud.querySelectorAll('.bm-tag')) {
      btn.classList.toggle('on', set.has(btn.dataset.tag));
    }
  }
}

function renderBmWorkTags() {
  const tags = bm.workTags ?? [];
  els.bmWorkTags.innerHTML = tags
    .map((tag) => {
      const style = ratingTagInline(ratingValueOfTag(tag));
      return `<button type="button" class="bm-tag${style ? ' rating' : ''}" data-tag="${escapeHtml(
        tag,
      )}"${style ? ` style="${style}"` : ''}>${escapeHtml(tag)}</button>`;
    })
    .join('');
  syncBmClouds();
}

function renderBmMine() {
  // 评分不在这里列：头部那排星星就是它的入口，列表里再放一枚 `8/10` 只是重复。
  // 「收藏标签」区里的评分胶囊照旧保留，那是当前分值所在。
  const pool = bm.myTags.filter((item) => !isRatingTag(item.tag));
  const keyword = bm.filter.trim().toLowerCase();
  const list = keyword
    ? pool.filter((item) => item.tag.toLowerCase().includes(keyword))
    : pool;

  // 标签可能有几百个，先只铺前 300 个；搜索框能把范围缩小
  const shown = list.slice(0, 300);
  els.bmMineTags.innerHTML = shown
    .map(
      (item) =>
        `<button type="button" class="bm-tag" data-tag="${escapeHtml(item.tag)}"` +
        ` title="${escapeHtml(item.tag)} · ${item.count} 个作品">${escapeHtml(item.tag)}` +
        `<i class="bm-tag-count">${item.count}</i></button>`,
    )
    .join('');

  els.bmMineCount.textContent = keyword
    ? `${list.length} / ${pool.length}`
    : `共 ${pool.length} 个${list.length > shown.length ? ` · 显示前 ${shown.length}` : ''}`;
  syncBmClouds();
}

/**
 * 加标签。评分是唯一的：加新的评分会顶掉旧的，而不是并存两个 `n/10`。
 * 标签已满时（且没有评分可顶替）直接拒绝，避免提交 11 个上去。
 */
function addBmTag(tag) {
  const value = String(tag ?? '').trim();
  if (!value || bm.tags.includes(value)) return;

  if (isRatingTag(value)) {
    const rest = bm.tags.filter((item) => !isRatingTag(item));
    if (rest.length >= bm.limit) {
      showBmHint(`收藏标签最多 ${bm.limit} 个`, true);
      return;
    }
    bm.tags = rest;
  } else if (bm.tags.length >= bm.limit) {
    showBmHint(`收藏标签最多 ${bm.limit} 个`, true);
    return;
  }

  bm.tags.push(value);
  discardBmRead();
  renderBmChips();
}

function addBmTags(list) {
  for (const tag of list) addBmTag(tag);
}

function toggleBmTag(tag) {
  if (!tag) return;

  const index = bm.tags.indexOf(tag);
  if (index >= 0) {
    bm.tags.splice(index, 1);
  } else if (isRatingTag(tag)) {
    const rest = bm.tags.filter((item) => !isRatingTag(item));
    if (rest.length >= bm.limit) {
      showBmHint(`收藏标签最多 ${bm.limit} 个`, true);
      return;
    }
    bm.tags = [...rest, tag];
  } else if (bm.tags.length >= bm.limit) {
    showBmHint(`收藏标签最多 ${bm.limit} 个`, true);
    return;
  } else {
    bm.tags.push(tag);
  }

  discardBmRead();
  renderBmChips();
}

function commitBmEntry() {
  const raw = els.bmTagEntry.value;
  if (!raw.trim()) return false;
  els.bmTagEntry.value = '';
  addBmTags(splitTagText(raw));
  return true;
}

function syncBmRestrict() {
  for (const input of els.bmRestrict.querySelectorAll('input[name="bm-restrict"]')) {
    input.checked = input.value === (bm.isPrivate ? '1' : '0');
  }
}

function thumbForBm(record) {
  const coverV = record._coverV ?? thumbUrlVersion;
  const pageV = record._thumbV ?? thumbUrlVersion;
  // 弹窗缩略图框 44×44，按实际尺寸 × DPR 请求
  const target = Math.round(44 * (window.devicePixelRatio || 1));
  if (record.type === 'novel') return record.hasCover ? `/api/cover/${record.pid}?w=${target}&v=${coverV}` : '';
  if (record.hasImage) return `/api/thumb/${record.pid}/0?w=${target}&v=${pageV}`;
  return record.hasCover ? `/api/cover/${record.pid}?w=${target}&v=${coverV}` : '';
}

async function openBookmarkEditor(record) {
  if (!record || bm.saving) return;
  if (!isVisibleBookmark(record)) {
    toast('这条收藏已取消或作品已失效，不能编辑', 'warn');
    return;
  }

  // 同一张卡片关闭后重开仍是同一个 record。上一次的焦点和元数据只属于上一次打开。
  const sequence = ++bm.sequence;
  const current = () => sequence === bm.sequence && bm.record === record;
  bm.reading = null;
  bm.record = record;
  bm.kind = record.type === 'novel' ? 'novel' : 'illust';
  bm.tags = [...(record.bookmark_tags ?? [])];
  // 还没收藏的作品：默认私密（和 pixiv 一样，误点不会推进公开列表），
  // 底部那个「取消收藏」也没有意义，藏起来
  bm.isPrivate = record.source ? /Private$/.test(record.source) : true;
  els.bmRemove.hidden = !record.source;
  bm.workTags = record.tags ?? [];
  bm.myTags = [];
  bm.limit = 10;
  bm.filter = '';

  els.bmSub.textContent = record.source ? `pid ${record.pid}` : `pid ${record.pid} · 未收藏`;
  els.bmWorkTitle.textContent = displayTitle(record);
  els.bmWorkAuthor.textContent = record.author ? `by ${record.author}` : '';

  const thumb = thumbForBm(record);
  els.bmThumb.innerHTML = thumb ? `<img src="${thumb}" alt="">` : '<span>无封面</span>';

  els.bmTagEntry.value = '';
  els.bmTagSearch.value = '';
  els.bmHint.hidden = true;
  setBmStatus('');
  els.bmMineCount.textContent = '读取中…';

  renderBmChips();
  renderBmRating();
  renderBmWorkTags();
  els.bmMineTags.innerHTML = '';
  syncBmRestrict();

  els.bmModal.hidden = false;
  document.body.classList.add('bm-open');
  requestAnimationFrame(() => {
    if (current() && !bm.saving) els.bmTagEntry.focus();
  });

  // 「我的标签」来自本地备份，不发请求；公开 + 私密合并计数
  try {
    const data = await api(
      `/api/bookmark/meta?pid=${encodeURIComponent(record.pid)}&source=${encodeURIComponent(record.source ?? '')}`,
    );
    if (!current()) return;
    if (String(data.pid) !== String(record.pid)) throw new Error('作品已变更，请重新打开');
    bm.myTags = data.myTags ?? [];
    bm.limit = data.limit ?? 10;
    bm.workTags = data.workTags ?? bm.workTags;
    renderBmWorkTags();
    renderBmMine();
    renderBmChips();
  } catch (err) {
    if (!current()) return;
    els.bmMineCount.textContent = '';
    els.bmMineTags.innerHTML = `<div class="bm-empty">读取本地标签失败：${escapeHtml(err.message)}</div>`;
  }
}

function closeBookmarkEditor() {
  if (bm.saving) {
    toast('正在保存，请稍候…', 'warn');
    return;
  }
  els.bmModal.hidden = true;
  document.body.classList.remove('bm-open');
  bm.sequence++;
  bm.reading = null;
  bm.record = null;
  bm.tags = [];
  bm.myTags = [];
  setBmStatus('');
  updateBmSaveState();
}

/** 保存成功后的界面收尾：计数、卡片、详情面板、侧栏。 */
async function afterBookmarkSaved(record, moved) {
  // 标签增删会改变使用次数，卡片标签位的排序要跟着变
  await loadTagUsage();

  // 标签列表和未评分等计数由下方 loadSidePanel 一起刷新，单独查询既会
  // 重复拉取标签，也会绕过切换来源时的响应顺序检查。
  // 来源数量变了（跨公开/私密搬迁时尤其明显），顺手把筛选按钮上的数字更新掉
  try {
    const data = await api('/api/state');
    state.sources = data.sources;
    renderFilters();
  } catch {
    /* 计数没刷上不影响主流程 */
  }

  if (moved) {
    // 等待上方统计时可能已经切到另一件作品。只关闭原记录的视图。
    if (lb.record === record) closeLightbox();
    if (readerRecord === record) closeReader();
    // 列表先发，面板并发；两路互不依赖，没必要排队
    reloadAll();
    if (sideOpen('left')) await loadSidePanel();
    return;
  }

  const card = state.cardMap.get(String(record.pid));
  if (card?._record === record) refreshCard(card, record);
  if (lb.record === record) renderInfoPanel(record);
  if (!els.reader.hidden && readerRecord === record) renderReaderTags(record);
  // 标签计数变了，左栏跟着刷新；静默模式免得刚编辑完就跳回列表顶部
  if (sideOpen('left')) await loadSidePanel({ silent: true });
}

async function finishBookmarkEdit(record, moved, message) {
  bm.saving = false;
  closeBookmarkEditor();
  toast(message);
  try {
    await afterBookmarkSaved(record, moved);
  } catch (err) {
    // 写入已经成功，刷新完成前用户可能已在保存另一条收藏。
    toast(`收藏已更新，刷新列表失败：${err.message}`, 'warn');
  }
}

async function saveBookmarkEdit() {
  if (bm.saving || !bm.record) return;
  commitBmEntry();

  if (bm.tags.length > bm.limit) {
    showBmHint(`收藏标签最多 ${bm.limit} 个`, true);
    return;
  }

  const record = bm.record;
  bm.reading = null;
  bm.saving = true;
  updateBmSaveState();
  setBmStatus('正在写入 pixiv…', 'busy');

  try {
    const data = await api('/api/bookmark', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pid: record.pid,
        source: record.source,
        tags: bm.tags,
        private: bm.isPrivate,
      }),
    });

    // 服务端写入成功、本地文件已写好，这时才动内存里的记录
    applyBookmarkResult(record, data);
    return finishBookmarkEdit(record, data.moved,
      `已保存 · ${data.private ? '私密' : '公开'} · ${record.bookmark_tags.length} 个标签`);
  } catch (err) {
    bm.saving = false;
    updateBmSaveState();
    setBmStatus(`保存失败：${err.message}`, 'err');
  }
}

/**
 * 取消收藏。
 *
 * 顺序和保存一致：先让 pixiv 删掉，成功之后才动本地 —— 失败时界面上的收藏还在，
 * 不会出现「界面说没了、网站还留着」这种两边不一致。
 *
 * 本地只是把 `bookmarks` 那一行摘掉，作品层的元数据留着：取消之后它回到
 * 「未收藏」那一批里（来源不限时网格里还能看见，空心红心）。取消掉的 id 不回收。
 */
async function removeCurrentBookmark() {
  if (bm.saving || !bm.record || !bm.record.source) return;
  const record = bm.record;

  if (!window.confirm(`确定取消收藏「${displayTitle(record)}」？\n这件作品的收藏标签会一起删掉。`)) {
    return;
  }

  bm.reading = null;
  bm.saving = true;
  updateBmSaveState();
  setBmStatus('正在取消收藏…', 'busy');

  try {
    await api('/api/bookmark/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: record.pid, source: record.source }),
    });

    applyUnbookmarkResult(record);
    // 它已经不在当前来源里了：重载一遍，让它以「未收藏」的样子重新出现
    return finishBookmarkEdit(record, true, '已取消收藏');
  } catch (err) {
    bm.saving = false;
    updateBmSaveState();
    setBmStatus(`取消收藏失败：${err.message}`, 'err');
  }
}

async function fetchBmFromPixiv() {
  const record = bm.record;
  if (!record || bm.saving || bm.reading) return;

  const request = {};
  bm.reading = request;
  updateBmSaveState();
  setBmStatus('正在读取 pixiv 上的当前状态…', 'busy');

  try {
    const data = await api(
      `/api/bookmark/state?pid=${encodeURIComponent(record.pid)}&source=${encodeURIComponent(record.source ?? '')}`,
    );
    if (bm.reading !== request) return;
    // 缺失可见性或标签不等于“公开、清空标签”。
    if (String(data.pid) !== String(record.pid) || !Array.isArray(data.tags) || typeof data.private !== 'boolean') {
      throw new Error('返回的收藏信息不完整或作品不匹配');
    }
    bm.tags = [...data.tags];
    bm.isPrivate = data.private;
    syncBmRestrict();
    renderBmChips();
    setBmStatus(`已读取：${data.private ? '私密' : '公开'} · ${bm.tags.length} 个标签`, 'ok');
  } catch (err) {
    if (bm.reading === request) setBmStatus(`读取失败：${err.message}`, 'err');
  } finally {
    if (bm.reading === request) {
      bm.reading = null;
      updateBmSaveState();
    }
  }
}

els.bmTagEntry.addEventListener('keydown', (event) => {
  // 输入法选词时的回车 / 空格不能当分隔符
  if (event.isComposing || event.keyCode === 229) return;

  if (event.key === 'Enter') {
    event.preventDefault();
    commitBmEntry();
    return;
  }
  if (event.key === ' ' || event.key === '，' || event.key === ',') {
    if (els.bmTagEntry.value.trim()) {
      event.preventDefault();
      commitBmEntry();
    }
    return;
  }
  if (event.key === 'Backspace' && !els.bmTagEntry.value && bm.tags.length) {
    event.preventDefault();
    discardBmRead();
    bm.tags.pop();
    renderBmChips();
  }
});

els.bmTagEntry.addEventListener('input', () => {
  discardBmRead();
  // 输入法直接敲出逗号时立即结算
  if (/[,，、;；]$/.test(els.bmTagEntry.value)) {
    els.bmTagEntry.value = els.bmTagEntry.value.replace(/[,，、;；]+$/, '');
    commitBmEntry();
  }
});

els.bmTagEntry.addEventListener('blur', () => commitBmEntry());

els.bmTagInput.addEventListener('mousedown', (event) => {
  if (event.target === els.bmTagInput) {
    event.preventDefault();
    els.bmTagEntry.focus();
  }
});

for (const cloud of [els.bmWorkTags, els.bmMineTags]) {
  cloud.addEventListener('click', (event) => {
    const btn = event.target.closest('.bm-tag');
    if (btn) toggleBmTag(btn.dataset.tag);
  });
}

els.bmTagSearch.addEventListener('input', () => {
  bm.filter = els.bmTagSearch.value;
  renderBmMine();
});

els.bmRestrict.addEventListener('change', (event) => {
  const input = event.target.closest('input[name="bm-restrict"]');
  if (input) {
    discardBmRead();
    bm.isPrivate = input.value === '1';
  }
});

els.bmSave.addEventListener('click', saveBookmarkEdit);
els.bmRemove.addEventListener('click', removeCurrentBookmark);
els.bmFetch.addEventListener('click', fetchBmFromPixiv);
els.bmCancel.addEventListener('click', closeBookmarkEditor);
els.bmClose.addEventListener('click', closeBookmarkEditor);

// 点遮罩关闭。大图 / 阅读器都开着的时候，Esc 只该关对话框，所以这里 stopPropagation
els.bmModal.addEventListener('mousedown', (event) => {
  if (event.target === els.bmModal) closeBookmarkEditor();
});

els.bmModal.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  event.preventDefault();
  closeBookmarkEditor();
});

// 阅读器里的入口
els.rdEdit.addEventListener('click', () => {
  if (readerRecord) openBookmarkEditor(readerRecord);
});

// 「在 pixiv 打开」同样交给系统浏览器
els.rdLink.addEventListener('click', (event) => {
  event.preventDefault();
  const href = els.rdLink.getAttribute('href') ?? '';
  if (/^https?:/i.test(href)) openExternal(href);
});

/* ── 「标签已满，挑一个删」弹窗 ───────────────────────── */

els.bmPickList.addEventListener('click', (event) => {
  const button = event.target.closest('.bm-pick-tag');
  if (button) pickDropTag(button.dataset.tag);
});

els.bmPickClose.addEventListener('click', closeRatingTagPicker);

els.bmPick.addEventListener('mousedown', (event) => {
  if (event.target !== els.bmPick) return;
  event.preventDefault();
  closeRatingTagPicker();
});

els.bmPick.addEventListener('keydown', (event) => {
  if (event.key === 'Tab') {
    const first = els.bmPickClose;
    const buttons = els.bmPickList.querySelectorAll('button:not(:disabled)');
    const last = buttons[buttons.length - 1] ?? first;
    if (document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
    return;
  }
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  event.preventDefault();
  closeRatingTagPicker();
});

// ---------- 单张下载 ----------

async function ensureDownloaded(record, card) {
  if (record.hasImage) return true;
  const opening = lb.opening;
  // 已失效 / 已取消收藏的作品不要再发下载请求了：进去看元数据就行
  if (record.status === 'unavailable' || record.removed === 'yes') return false;
  if (record.error) {
    return false;
  }

  record.downloading = true;
  if (card) refreshCard(card, record);

  // 动图：下 zip 还是排队编码，由后端决定；前端只记住「我要看这个」，
  // 之后靠 /api/ugoira/info 的状态推进，不自己编排先后顺序
  if (record.type === 'ugoira') {
    try {
      const res = await postJson('/api/ugoira/prepare', { pid: record.pid });
      record.localUgoira = Boolean(res.hasZip);
      record.localUgoiraVideo = Boolean(res.hasVideo);
      record.ugoiraPending = res.state === 'downloading' || res.state === 'encoding';
      record.hasImage = record.localUgoira || record.localUgoiraVideo;
      return record.hasImage;
    } catch (err) {
      record.error = err.message;
      return false;
    } finally {
      record.downloading = false;
      if (card?._record === record) refreshCard(card, record);
    }
  }

  try {
    // 缺的每一页各排一条任务，整批插到快速车道队头（服务端按磁盘实况算缺哪些）
    const added = await enqueueMissingPages(record);
    // 被守卫拦下（额度 / 警告）就别等了，直接告诉调用方没戏
    if (!added && record.error) return false;
    // 只等第一张：先把画面给他看，其余页在队列里补，页条靠 donePages 自己长出来
    await waitForImagePage(record, 0, { current: () => lb.opening === opening });
    return Boolean(record.hasImage);
  } catch (err) {
    record.error = err.message;
    return false;
  } finally {
    record.downloading = false;
    if (card?._record === record) refreshCard(card, record);
  }
}

/** 等指定页落盘。串行查询，离开后不为旧的空态按钮继续轮询。 */
async function waitForImagePage(record, page, { current = () => true, interval = 300, timeout = 15000 } = {}) {
  const pid = String(record.pid);
  const deadline = Date.now() + timeout;
  while (current()) {
    if (record.localPages?.includes(page)) {
      if (!record.hasImage) rememberImagePage(record, page);
      return true;
    }
    try {
      const info = await api(`/api/media/${pid}/${page}`);
      if (current() && (info.hasCompressed || info.hasOriginal)) {
        rememberImagePage(record, page);
        return true;
      }
    } catch (err) {
      if (err.data?.code === 'ACCOUNT_CHANGED') throw err;
      // 短暂不可用时保留重试。
    }
    if (!current() || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return false;
}

// ---------- 防封号横幅 ----------

function renderGuardBanner(guard) {
  if (!els.guardBanner) return;

  if (!guard || (!guard.blocked && !guard.dailyExhausted)) {
    els.guardBanner.hidden = true;
    return;
  }

  els.guardBanner.hidden = false;

  if (guard.blocked) {
    const when = guard.warnedAt ? new Date(guard.warnedAt).toLocaleString('zh-CN') : '未知时间';
    els.guardBanner.classList.remove('warn');
    els.guardText.innerHTML =
      `<b>检测到 pixiv 的「过度访问警告」（${when}）</b>，下载已全部停止。` +
      `<br><span class="muted">继续跑下去可能被冻结关注/收藏，甚至删号。确认已经收手后再恢复，建议先把请求间隔调大。</span>`;
    els.guardResume.hidden = false;
    return;
  }

  const limits = guard.limits ?? {};
  els.guardBanner.classList.add('warn');
  els.guardText.innerHTML =
    `<b>今日下载额度已用完</b>（${guard.daily.files} 个文件${limits.dailyFileLimit ? ` / 上限 ${limits.dailyFileLimit}` : ''}）。` +
    `<br><span class="muted">明天 0 点自动恢复，或调大 config.json 里 guard.dailyFileLimit。</span>`;
  els.guardResume.hidden = true;
}

els.guardResume?.addEventListener('click', async () => {
  els.guardResume.disabled = true;
  try {
    const data = await api('/api/guard/resume', { method: 'POST' });
    renderGuardBanner(data.guard);
    await pollQueue();
  } catch (err) {
    els.guardText.innerHTML = `解除失败：${escapeHtml(err.message)}`;
  } finally {
    els.guardResume.disabled = false;
  }
});

// ---------- 随机休息横幅 ----------

/** 毫秒 → 12:34 / 1 小时 05 分。倒计时别显示成 0.4 小时这种。 */
function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours} 小时 ${String(minutes).padStart(2, '0')} 分`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function renderPacerBanner(pacer) {
  if (!els.pacerBanner) return;

  // 只有真在休息时才占据顶部一条；平时的计数不值得打断视线
  if (!pacer || !pacer.enabled || !pacer.paused) {
    els.pacerBanner.hidden = true;
    els.pacerFill.style.width = '0%';
    return;
  }

  const limits = pacer.limits ?? {};
  const chance = Number(((limits.pauseChance ?? 0) * 100).toFixed(2));
  const perSec = Math.round((limits.perRequestMs ?? 0) / 1000);
  const decaySec = Math.round((limits.decayMs ?? 5000) / 1000);
  const minPause = Math.round((limits.minPauseMs ?? 0) / 60000);
  const maxPause = Math.round((limits.maxPauseMs ?? 0) / 60000);

  const remaining = formatCountdown(pacer.remainingMs);
  const detail =
    `触发前已连续请求 ${pacer.pauseRequests} 次，本次休息 ${formatCountdown(pacer.pauseMs)}；` +
    `每个请求 ${chance}% 概率触发，每多一个请求期望 +${perSec} 秒（${minPause}–${maxPause} 分钟封顶），` +
    `空闲时每 ${decaySec} 秒回退 1 次，模拟真人的使用节奏。`;
  els.pacerBanner.hidden = false;
  if (glassUI) {
    // 快轮询每秒十次，只在读数跳秒时更新文字，避免重建整行和打断悬停提示。
    const timer = glassUI.pacerTimer;
    if (timer.textContent !== remaining) timer.textContent = remaining;
    if (els.pacerText.title !== detail) els.pacerText.title = detail;
  } else {
    els.pacerText.innerHTML =
      `<b>随机休息中</b> · 还剩 <span class="left">${remaining}</span>` +
      `<br><span class="muted">${escapeHtml(detail)}</span>`;
  }

  // 倒计时进度条：剩余比例越小，底部填充越短
  const ratio = pacer.pauseMs > 0 ? (pacer.remainingMs / pacer.pauseMs) * 100 : 0;
  els.pacerFill.style.width = `${Math.max(0, Math.min(100, ratio))}%`;
  els.pacerSkip.disabled = false;
}

els.pacerSkip?.addEventListener('click', async () => {
  els.pacerSkip.disabled = true;
  try {
    const data = await api('/api/pacer/skip', { method: 'POST' });
    renderPacerBanner(data.pacer);
    if (!data.skipped) els.pacerBanner.hidden = true;
    toast('已跳过本次休息');
    await pollQueue();
  } catch (err) {
    toast(`跳过失败：${err.message}`, 'err');
    els.pacerSkip.disabled = false;
  }
});

// ---------- 顶栏交互 ----------

// 搜索框和默认过滤器共用一套建议 / 插入逻辑，靠 activeEditor 记住当前是哪个框
const SEARCH_EDITOR = { input: els.search, panel: els.searchSuggest };
const FILTER_EDITOR = { input: els.defaultFilter, panel: els.filterSuggest };
const EDITORS = [SEARCH_EDITOR, FILTER_EDITOR];

let activeEditor = null;

let searchTimer = null;
els.search.addEventListener('input', () => {
  state.query = els.search.value.trim();
  showSuggest(SEARCH_EDITOR);
  clearTimeout(searchTimer);
  searchTimer = setTimeout(reloadAll, 280);
});

let filterTimer = null;
els.defaultFilter.addEventListener('input', () => {
  settings.defaultFilter = els.defaultFilter.value.trim();
  // 动手写条件了，就默认是想让它生效
  if (settings.defaultFilter && !settings.filterEnabled) settings.filterEnabled = true;
  saveSettings();
  // 这里不调 syncFilterUI：它会把输入框内容回写成 trim 后的值，正在敲的尾随空格会被吃掉
  syncFilterActive();
  showSuggest(FILTER_EDITOR);
  clearTimeout(filterTimer);
  filterTimer = setTimeout(reloadAll, 280);
});

// 胶囊里的开关：关掉后条件保留，但不参与查询
els.filterEnabled.addEventListener('change', () => {
  settings.filterEnabled = els.filterEnabled.checked;
  saveSettings();

  // 打开时如果还没写条件，顺手把输入框展开
  if (settings.filterEnabled && !String(settings.defaultFilter ?? '').trim()) {
    settings.filterOpen = true;
    saveSettings();
    syncFilterUI();
    els.defaultFilter.focus();
    return;
  }

  syncFilterUI();
  reloadAll();
});

els.btnFilter.addEventListener('click', () => {
  settings.filterOpen = !settings.filterOpen;
  saveSettings();
  syncFilterUI();
  if (settings.filterOpen) {
    els.defaultFilter.focus();
    els.defaultFilter.select();
  } else {
    hideSuggest();
  }
});

// ---------- 搜索建议：聚焦时列出可用的属性筛选 ----------

const YEAR = new Date().getFullYear();

const FIELD_GROUPS = [
  {
    group: '类型',
    items: [
      ['type:illust', '插画'],
      ['type:manga', '漫画'],
      ['type:ugoira', '动图'],
      ['type:novel', '小说'],
    ],
  },
  {
    group: '关注关系',
    items: [
      ['follow:yes', '只看关注了的作者的作品（公开 + 悄悄关注）'],
      ['follow:public', '只看公开关注作者的作品'],
      ['follow:private', '只看悄悄关注作者的作品'],
    ],
  },
  {
    group: '标签',
    items: [
      ['tag:原神', '只在标签里找（作品标签 + 收藏标签）'],
      ['tag:"白 タイツ"', '标签含空格时用引号'],
      ['-tag:原神', '排除标签里含这个词的作品'],
    ],
  },
  {
    group: '属性',
    items: [
      ['is:ai', 'AI 生成（aiType=2）'],
      ['NOT is:ai', '非 AI（含未标注）'],
      ['ai:1', '作者声明不是 AI'],
      ['ai:0', 'AI 未标注'],
      ['is:r18', 'R-18'],
      ['NOT is:r18', '非 R-18'],
    ],
  },
  {
    group: '图片比例',
    items: [
      ['ratio:landscape', '横图（宽 > 高）'],
      ['ratio:portrait', '竖图（高 > 宽）'],
      ['ratio:square', '方图（±2%）'],
      ['ratio:>1.5', '宽高比 > 1.5'],
      ['ratio:<0.7', '宽高比 < 0.7'],
    ],
  },
  {
    group: '日期范围（发布日期）',
    items: [
      [`date:${YEAR}`, `${YEAR} 年`],
      [`date:${YEAR - 1}`, `${YEAR - 1} 年`],
      [`date:>${YEAR - 1}-01-01`, `${YEAR - 1} 年之后`],
      [`date:${YEAR - 2}..${YEAR}`, '近三年'],
      ['date:<2020-01-01', '2020 年之前'],
    ],
  },
  {
    group: '页数 / 状态',
    items: [
      ['pages:>1', '多页'],
      ['pages:>10', '10 页以上'],
      ['is:unavailable', '已失效（全部）'],
      ['is:dead-image', '已失效·有图'],
      ['is:dead-meta', '已失效·无图有数据'],
      ['is:dead-bare', '已失效·只有记录'],
      ['NOT is:removed', '仍在收藏'],
    ],
  },
];

/** 光标前正在输入的那一段（用于过滤建议、并在点击时替换掉它） */
function editorTail(input) {
  const match = /(\S*)$/.exec(input.value);
  return match ? match[1] : '';
}

function showSuggest(editor) {
  activeEditor = editor;
  const tail = editorTail(editor.input);
  // 支持 `-ra` 这种写法：前缀减号只影响插入结果，过滤建议时忽略它
  const keyword = (tail.startsWith('-') ? tail.slice(1) : tail).toLowerCase();
  const parts = [];
  let count = 0;

  for (const group of FIELD_GROUPS) {
    const items = keyword
      ? group.items.filter(
          ([term, desc]) => term.toLowerCase().includes(keyword) || desc.toLowerCase().includes(keyword),
        )
      : group.items;
    if (items.length === 0) continue;

    parts.push(`<div class="sg-group">${escapeHtml(group.group)}</div>`);
    for (const [term, desc] of items) {
      parts.push(
        `<div class="sg-item" data-term="${escapeHtml(term)}"><code>${escapeHtml(term)}</code>` +
          `<span class="sg-desc">${escapeHtml(desc)}</span></div>`,
      );
      count += 1;
    }
  }

  editor.panel.innerHTML = count
    ? parts.join('')
    : '<div class="sg-empty">没有匹配的属性，可直接写全文关键词</div>';
  editor.panel.hidden = false;
}

function hideSuggest() {
  for (const editor of EDITORS) editor.panel.hidden = true;
  activeEditor = null;
}

/** 把条件插到当前输入框里，替换掉光标前那段半截输入。 */
function insertSearchTerm(term) {
  const editor = activeEditor;
  if (!editor) return;

  const tail = editorTail(editor.input);
  const negated = tail.startsWith('-');
  const value = editor.input.value;
  const head = value.slice(0, value.length - tail.length);
  // 用户先打了减号：插入时保留，变成排除条件
  const next = `${head}${negated ? '-' : ''}${term}`;

  editor.input.value = next;
  if (editor === FILTER_EDITOR) {
    settings.defaultFilter = next.trim();
    glassUI?.refreshField(els.defaultFilter);
    saveSettings();
    els.btnFilter.classList.toggle('on', settings.defaultFilter !== '');
  } else {
    glassUI?.refreshSearch();
    state.query = next.trim();
  }
  // 从可滚动列表点选时先归还焦点，避免 focus 再次展开刚关闭的建议。
  editor.input.focus();
  hideSuggest();
  reloadAll();
}

for (const editor of EDITORS) {
  editor.input.addEventListener('focus', () => {
    if (activeEditor === editor) return;
    // 两个框各有一块建议面板，切过去时先把另一块收掉，否则会同时挂两个
    hideSuggest();
    showSuggest(editor);
  });

  const dismissOnEscape = (event) => {
    if (event.key !== 'Escape' || event.isComposing || editor.panel.hidden) return;
    // 原生 search 的 Esc 会清空输入并触发 input，导致同一次按键又打开建议。
    if (glassUI) event.preventDefault();
    if (event.currentTarget === editor.panel) editor.input.focus({ preventScroll: true });
    hideSuggest();
  };
  editor.input.addEventListener('keydown', dismissOnEscape);
  if (glassUI) editor.panel.addEventListener('keydown', dismissOnEscape);

  // 用 mousedown 而不是 click：click 之前会先触发 blur，建议面板可能已被隐藏
  editor.panel.addEventListener('mousedown', (event) => {
    event.preventDefault();
    const item = event.target.closest('.sg-item');
    if (item) insertSearchTerm(item.dataset.term);
  });
}

// Chromium 会把能滚动的建议列表加入 Tab 顺序。保留键盘滚动，
// 焦点移到其他控件时再收起。点空白处没有 focusin，仍由 click 处理。
if (glassUI) document.addEventListener('focusin', ({ target }) => {
  if (!activeEditor || target === activeEditor.input || activeEditor.panel.contains(target)) return;
  hideSuggest();
});

document.addEventListener('click', (event) => {
  if (!activeEditor) return;
  if (EDITORS.some((editor) => editor.input === event.target || editor.panel.contains(event.target))) return;
  // 漏斗、搜索图标或清除键会先聚焦输入框或触发 input。冒泡到这里时
  // 刚打开的建议仍属于同一个控件，不能按外部点击处理。
  if (glassUI && document.activeElement === activeEditor.input) {
    if (activeEditor.input.closest('.lg-search')?.contains(event.target)) return;
    if (activeEditor === FILTER_EDITOR && els.filterPill.contains(event.target)) return;
  }
  hideSuggest();
});

els.sortMode.addEventListener('change', () => {
  // 下拉显示的是生效档位；用户主动选了就写进记忆值，从此不再回退/恢复。
  // 无筛选视图下 asc/desc 已 disabled，用户选不到，不会把记忆值污染成收藏顺序。
  settings.sort = els.sortMode.value;
  if (settings.sort === 'random') state.seed = freshSeed();
  saveSettings();
  syncSortUI();
  reloadAll();
});

els.btnReshuffle.addEventListener('click', () => {
  state.seed = freshSeed();
  reloadAll();
  toast('已换一批');
});

// 弹层按触发按钮的实际位置锚定：工具栏会 flex-wrap 换行，
// 固定坐标在窗口变窄时必然错位，所以每次打开都现算。
function positionViewPopover() {
  const rect = els.btnView.getBoundingClientRect();
  els.viewPopover.style.top = `${Math.round(rect.bottom + 8)}px`;
  // 右边缘与按钮右边缘对齐；防止极端情况下越出屏幕左/右边界
  const right = Math.max(8, Math.round(window.innerWidth - rect.right));
  els.viewPopover.style.right = `${right}px`;
}

els.btnView.addEventListener('click', (event) => {
  event.stopPropagation();
  if (glassUI) return;
  const willShow = els.viewPopover.hidden;
  if (willShow) positionViewPopover();
  els.viewPopover.hidden = !willShow;
});

window.addEventListener('resize', () => {
  if (glassUI) return;
  if (!els.viewPopover.hidden) positionViewPopover();
});

document.addEventListener('click', (event) => {
  if (glassUI) return;
  if (els.viewPopover.hidden) return;
  if (els.viewPopover.contains(event.target) || event.target === els.btnView) return;
  els.viewPopover.hidden = true;
});

els.optRatio.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-v]');
  if (!btn) return;
  settings.ratio = btn.dataset.v;
  saveSettings();
  applySettings();
});

els.optWidth.addEventListener('input', () => {
  settings.cardWidth = Number(els.optWidth.value);
  els.optWidthVal.textContent = `${settings.cardWidth}px`;
  document.documentElement.style.setProperty('--card-w', `${settings.cardWidth}px`);
  // 宽度只通过 gridLayout() 换算成列数，CSS 变量本身没有任何规则在用。
  // 所以列数变了必须主动重排一次，否则要等到下次滚动才生效；
  // 列数没变就不用动 —— 否则拖动滑块时每帧都会全量 sync 一遍卡片。
  // 这里用缓存下来的容器宽度直接算，避免在 input 回调里读 clientWidth 触发同步布局。
  const cached = gridView.layout;
  if (cached) {
    const cols = Math.max(1, Math.floor((cached.width + cached.gap) / (settings.cardWidth + cached.gap)));
    if (cols !== cached.cols) scheduleGridPaint(true);
  }
  saveSettings();
});

els.optOverlayInfo.addEventListener('change', () => {
  settings.overlayInfo = els.optOverlayInfo.checked;
  saveSettings();
  // 只重测行高，不重建卡片（重建会让所有缩略图闪一下）。
  applySettings({ rerender: false });
});

els.optShowOwnTags.addEventListener('change', () => {
  settings.showOwnTags = els.optShowOwnTags.checked;
  saveSettings();
  applySettings();
});

els.optShowTags.addEventListener('change', () => {
  settings.showTags = els.optShowTags.checked;
  saveSettings();
  applySettings();
});

els.optShowRating.addEventListener('change', () => {
  settings.showRating = els.optShowRating.checked;
  saveSettings();
  // 星星和「标签位里藏不藏评分标签」一起变，只能重建卡片
  applySettings();
});

els.optAutoDownload.addEventListener('change', () => {
  settings.autoDownload = els.optAutoDownload.checked;
  saveSettings();
});

els.optReset.addEventListener('click', () => {
  resetSettings();
  applySettings();
});

function closeDrawer() {
  const button = openDrawer === 'left' ? els.btnLeft : els.btnRight;
  openDrawer = '';
  syncSidePanels();
  button.focus({ preventScroll: true });
}

function changeSide(side) {
  const wasOpen = sideOpen('left');
  if (glassUI?.compactSides.matches) {
    if (openDrawer === side) return closeDrawer();
    openDrawer = side;
  } else {
    settings[side + 'Open'] = !sideOpen(side);
    saveSettings();
  }
  // 交给 ResizeObserver 按原滚动比例重排列数，不能重置虚拟网格。
  syncSidePanels();
  if (openDrawer) (openDrawer === 'left' ? els.sideLeft : els.sideRight).focus({ preventScroll: true });
  if (!wasOpen && sideOpen('left')) {
    loadSidePanel({ silent: true });
  }
}

els.btnLeft.addEventListener('click', () => changeSide('left'));
els.btnRight.addEventListener('click', () => changeSide('right'));
glassUI?.compactSides.addEventListener('change', () => {
  const wasOpen = !els.sideLeft.classList.contains('collapsed');
  openDrawer = '';
  syncSidePanels();
  if (!wasOpen && sideOpen('left') && pageAccount !== undefined) {
    loadSidePanel({ silent: true });
  }
});

els.reload.addEventListener('click', async () => {
  if (accountConflict || pageAccount === undefined) return location.reload();
  state.authorId = '';
  try {
    await loadState();
    // 列表先发、面板并发，理由同 toggleFilter；左栏收起时跳过面板
    reloadAll();
    if (sideOpen('left')) await loadSidePanel();
  } catch (err) {
    toast(err.message, 'warn');
  }
});

window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.target?.closest?.('.lg-menu-layer')) return;
  // 「已分享过」需要用户再次确认，不能让按住 Enter 的系统连发替用户确认。
  if (event.repeat && event.key === 'Enter' && (event.target === els.lbShare || event.target === els.shareGo)) {
    event.preventDefault();
    return;
  }
  if (!els.shareModal.hidden) {
    cycleDialogFocus(event, els.shareModal);
    return;
  }
  if (!els.reader.hidden) {
    if (!els.bmModal.hidden || !els.bmPick.hidden) return;
    if (readerSession) readerSession.keydown(event);
    else if (event.key === 'Escape') closeReader();
    return;
  }

  // 编辑对话框 / 挑标签弹窗 / 挑页弹窗开着时，按键归它们自己管（Esc 在各自的监听里处理）
  if (els.addAuthorDialog.open || !els.bmModal.hidden || !els.bmPick.hidden) return;
  if (!els.lightbox.hidden && event.key === 'Tab') {
    cycleDialogFocus(event, els.lightbox);
    return;
  }

  // 输入框里打字、或者按着 Ctrl/Alt 的组合键（Ctrl+C 等）都不要抢
  const tag = event.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  const inLightbox = !els.lightbox.hidden;
  // 大图里操作当前作品，网格里操作鼠标停着的那张卡片
  const target = inLightbox ? lb.record : hoveredRecord;

  // L 复制作品链接；C 复制当前图片（失败退回复制链接）
  switch (event.key.toLowerCase()) {
    case 'l':
      if (target) {
        event.preventDefault();
        copyLink(target);
        return;
      }
      break;
    case 'c':
      if (target) {
        event.preventDefault();
        copyImage(target, inLightbox ? lb.index : 0);
        return;
      }
      break;
    case 't':
      // 只在大图里给：网格上随手一按就把东西发到频道，太容易误触
      if (inLightbox && lb.record) {
        event.preventDefault();
        if (!event.repeat) openSharePicker(lb.record);
        return;
      }
      break;
    case 'e':
      // 只在大图里给快捷键：网格卡片上编辑收藏容易误触
      if (inLightbox && lb.record) {
        event.preventDefault();
        openBookmarkEditor(lb.record);
        return;
      }
      break;
    default:
      break;
  }

  if (!inLightbox) return;

  // 只拦操作系统的按住连发。没有延迟队列，松开即停，独立按键、连点和
  // 页码点击都能中断过渡。只等舞台首图和实际动画，队列中其他页
  // 的下载徽标可能在当前图已可见后仍为真，不能拿来锁住重复键。
  if (event.repeat && (glassUI?.viewer.turning || lb.opening?.loading) &&
      (/^(Arrow(Left|Right|Up|Down)|Page(Up|Down))$/.test(event.key) ||
       (event.key === 'Enter' && (event.target === els.lbPrev || event.target === els.lbNext)))) {
    event.preventDefault();
    return;
  }

  // ← → 换作品；↑ ↓ / PageUp / PageDown 在作品内翻页
  switch (event.key) {
    case 'Escape':
      closeLightbox();
      break;
    case 'ArrowLeft':
      event.preventDefault();
      stepRecord(-1);
      break;
    case 'ArrowRight':
      event.preventDefault();
      stepRecord(1);
      break;
    case 'ArrowUp':
    case 'PageUp':
      event.preventDefault();
      stepPage(-1);
      break;
    case 'ArrowDown':
    case 'PageDown':
      event.preventDefault();
      stepPage(1);
      break;
    case '0':
      resetTransform();
      break;
    default:
      break;
  }
});

// 滚动 = 重画可见行；加载下一页的判断在 paintGrid 里（靠近已加载末尾时触发）
const gridWrap = document.querySelector('.grid-wrap');
gridWrap.parentElement.addEventListener('click', (event) => {
  if (openDrawer && event.target === event.currentTarget) closeDrawer();
});
let scrollIdleTimer = 0;
gridWrap.addEventListener(
  'scroll',
  () => {
    // 滚动期间压住卡片的 hover 位移，免得鼠标停着不动时经过的卡片各自飘
    if (!gridWrap.classList.contains('is-scrolling')) {
      gridWrap.classList.add('is-scrolling');
    }
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => {
      gridWrap.classList.remove('is-scrolling');
    }, 140);
    scheduleGridPaint();
  },
  { passive: true },
);

// 用户在重排后马上自己滚动的话，别再用记下的百分比把他拉回去
for (const type of ['wheel', 'pointerdown', 'touchstart']) {
  gridWrap.addEventListener(
    type,
    () => {
      gridView.heldRatio = null;
      gridView.ratioApplied = false;
    },
    { passive: true },
  );
}

// 窗口 / 侧栏尺寸变化会改变列数和卡片宽度，行高缓存要重建
new ResizeObserver(() => scheduleGridPaint(true)).observe(gridWrap);

// ---------- 账号 ----------

const accountUi = { open: false, list: [], current: '', editing: null, revision: 0 };

function currentAccount() {
  return accountUi.list.find((item) => item.uid === accountUi.current) ?? null;
}

function renderAccountButton() {
  const account = currentAccount();
  els.accountName.textContent = account?.name ?? (accountUi.list.length > 0 ? '选择账号' : '未登录');
  els.btnAccount.title = account
    ? `${account.name}（uid ${account.uid}）${account.invalid ? ' · Cookie 已失效' : ''}`
    : '账号';
  els.btnAccount.classList.toggle('invalid', Boolean(account?.invalid));

  if (account) {
    els.accountAvatar.src = avatarUrl(account.uid);
    els.accountAvatar.hidden = false;
  } else {
    els.accountAvatar.removeAttribute('src');
    els.accountAvatar.hidden = true;
  }
}

/** Cookie 失效的小红标：列表与编辑页共用。 */
function invalidBadge(item, text = 'Cookie 已失效') {
  return item?.invalid ? `<div class="acct-bad">${text}</div>` : '';
}

function renderAccountList() {
  const rows = accountUi.list
    .map((item) => {
      const active = item.uid === accountUi.current;
      return (
        `<div class="acct-row${active ? ' on' : ''}" data-uid="${escapeHtml(item.uid)}">` +
        `<img class="acct-avatar" src="${avatarUrl(item.uid)}" alt="">` +
        '<div class="acct-id">' +
        `<div class="acct-name">${escapeHtml(item.name)}</div>` +
        `<div class="acct-uid">uid ${escapeHtml(item.uid)}${active ? ' · 当前' : ''}</div>` +
        invalidBadge(item) +
        '</div>' +
        '<div class="acct-ops">' +
        '<button type="button" data-op="cookie" title="更换这个账号的 Cookie">更换 Cookie</button>' +
        '<button type="button" data-op="rename">改名</button>' +
        '</div>' +
        '</div>'
      );
    })
    .join('');

  els.accountPop.innerHTML =
    '<div class="acct-title">账号</div>' +
    (rows || '<div class="acct-empty">还没有账号，先添加一个</div>') +
    '<div class="acct-form" hidden>' +
    '<textarea class="acct-cookie" rows="3" placeholder="粘贴 PHPSESSID，或从浏览器整段复制 cookie"></textarea>' +
    '<input class="acct-name-input" placeholder="备注名（可留空，默认用 pixiv 昵称）">' +
    '<div class="acct-form-actions"><button type="button" data-act="cancel">取消</button>' +
    '<button type="button" data-act="save">添加</button></div>' +
    '</div>' +
    '<button type="button" class="acct-add" data-act="add">＋ 添加账号</button>' +
    '<div class="acct-hint">收藏、标签组、标签缓存按账号分开；图片共用一份。Cookie 失效会在这里标出；暂不支持删除账号。</div>';
}

/** 编辑某个账号的 Cookie：只换身份，不改这个账号的数据目录。 */
function renderAccountEditor() {
  const item = accountUi.editing;
  const badge = invalidBadge(item, '当前 Cookie 已失效');

  els.accountPop.innerHTML =
    '<div class="acct-title">编辑 Cookie</div>' +
    '<div class="acct-edit-head">' +
    `<img class="acct-avatar" src="${avatarUrl(item.uid)}" alt="">` +
    '<div class="acct-id">' +
    `<div class="acct-name">${escapeHtml(item.name)}</div>` +
    `<div class="acct-uid">uid ${escapeHtml(item.uid)}</div>` +
    badge +
    '</div></div>' +
    '<div class="acct-form">' +
    '<textarea class="acct-edit-cookie" rows="3" placeholder="粘贴这个账号新的 PHPSESSID / 整段 cookie"></textarea>' +
    '<div class="acct-form-actions"><button type="button" data-act="edit-cancel">取消</button>' +
    '<button type="button" data-act="edit-save">保存并验证</button></div>' +
    '</div>' +
    '<div class="acct-hint">保存前会先向 pixiv 确认这个 Cookie 属于哪个账号；对不上不会写入，会问你要不要新增或切换过去。</div>';

  els.accountPop.querySelector('.acct-edit-cookie')?.focus();
}

function renderAccountPop(restore) {
  const active = document.activeElement;
  const op = restore || (els.accountPop.contains(active) && {
    uid: active.closest('.acct-row')?.dataset.uid, op: active.dataset.op, act: active.dataset.act,
  });
  if (accountUi.editing) renderAccountEditor();
  else renderAccountList();
  glassUI?.applyForm(els.accountPop);
  if (op && !accountUi.editing) {
    const button = [...els.accountPop.querySelectorAll('button')].find((node) =>
      op.op ? node.dataset.op === op.op && node.closest('.acct-row')?.dataset.uid === op.uid
        : node.dataset.act === op.act);
    (button ?? els.accountPop.querySelector('.acct-add'))?.focus({ preventScroll: true });
  }
}

function updateAccountList(data) {
  accountUi.revision++;
  accountUi.list = Array.isArray(data.accounts) ? data.accounts : accountUi.list;
  accountUi.current = data.current ?? data.uid ?? accountUi.current;
  renderAccountButton();
}

function refreshAccountList() {
  // 新增和改凭据共用表单。轮询只能更新入口，不能替换用户正在填写的节点。
  if (!accountUi.open || els.accountPop.querySelector('.acct-form:not([hidden])')) return;
  renderAccountPop();
}

/**
 * 拉账号列表。check=true 时让服务端顺手后台验一次当前 Cookie，
 * 结果稍后通过第二次拉取体现（服务端返回 checking=true 才需要再拉）。
 */
async function loadAccounts({ check = false } = {}) {
  const revision = ++accountUi.revision;
  try {
    const data = await api(`/api/accounts${check ? '?check=1' : ''}`);
    if (revision !== accountUi.revision) return;
    const changed = accountUi.current !== (data.current ?? data.uid) ||
      JSON.stringify(accountUi.list) !== JSON.stringify(data.accounts);
    updateAccountList(data);
    if (changed) refreshAccountList();
    if (data.checking) {
      const after = accountUi.revision;
      setTimeout(() => { if (after === accountUi.revision) void loadAccounts(); }, 1600);
    }
  } catch {
    renderAccountButton();
  }
}

function setAccountPop(open) {
  accountUi.open = Boolean(open);
  if (!glassUI) els.accountPop.hidden = !accountUi.open;
  if (accountUi.open) {
    accountUi.editing = null;
    renderAccountPop();
    glassUI?.account.open();
    loadAccounts({ check: true });
  } else {
    accountUi.editing = null;
    glassUI?.account.close();
  }
}

els.btnAccount.addEventListener('glassclose', () => {
  if (accountUi.open) setAccountPop(false);
});

async function switchToAccount(uid, message = '已切换账号，正在重新加载…') {
  try {
    await postJson('/api/accounts/switch', { uid });
    toast(message);
    setTimeout(() => location.reload(), 300);
  } catch (err) {
    toast(err.message, 'warn');
  }
}

async function renameAccount(account) {
  const name = prompt(`给「${account.name}」起个名字`, account.name);
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) return;

  try {
    const data = await api(`/api/accounts/${account.uid}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: trimmed }),
    });
    updateAccountList(data);
    refreshAccountList();
    toast('已改名');
  } catch (err) {
    toast(err.message, 'warn');
  }
}

/**
 * 新 Cookie 属于别的账号时的处理。
 *
 * 铁律：**不把这个 Cookie 写到正在编辑的账号上**（服务端已经拒绝了，这里也不兜底）。
 * 只给两个出口 —— 更新那个已有账号并切过去，或者把它新增成账号再切过去。
 */
async function handleCookieMismatch(target, cookie, info) {
  const cookieLabel =
    info.cookieName && info.cookieName !== info.cookieUid
      ? `${info.cookieName}（uid ${info.cookieUid}）`
      : `uid ${info.cookieUid}`;

  if (info.existing) {
    if (info.existing.uid === accountUi.current) {
      alert(
        `这个 Cookie 属于当前账号「${info.existing.name}」，不能再关联到「${target.name}」。`,
      );
      return;
    }

    const ok = confirm(
      `这个 Cookie 属于账号「${info.existing.name}」（uid ${info.cookieUid}），` +
        `不是「${target.name}」。\n\n要切换到「${info.existing.name}」并用这个新 Cookie 更新它吗？`,
    );
    if (!ok) return;

    try {
      await postJson(`/api/accounts/${info.existing.uid}/cookie`, { cookie });
      await switchToAccount(info.existing.uid, '已更新 Cookie 并切换账号，正在重新加载…');
    } catch (err) {
      toast(err.message, 'warn');
    }
    return;
  }

  const ok = confirm(
    `这个 Cookie 属于另一个账号（${cookieLabel}），不在列表里。\n\n要把它新增为账号并切换过去吗？`,
  );
  if (!ok) return;

  try {
    const data = await postJson('/api/accounts', { cookie });
    const uid = data.added?.uid;
    if (uid) await switchToAccount(uid, '已新增并切换账号，正在重新加载…');
  } catch (err) {
    // 并发情况下这个账号可能刚被加进来：直接切过去
    if (err.status === 409 && err.data?.uid) {
      await switchToAccount(err.data.uid);
      return;
    }
    toast(err.message, 'warn');
  }
}

async function saveAccountCookie(cookie) {
  const target = accountUi.editing;
  if (!target) return;

  const saveBtn = els.accountPop.querySelector('button[data-act="edit-save"]');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '验证中…';
  }

  try {
    const data = await postJson(`/api/accounts/${target.uid}/cookie`, { cookie });
    updateAccountList(data);
    if (accountUi.open && saveBtn?.isConnected) {
      accountUi.editing = null;
      renderAccountPop({ uid: target.uid, op: 'cookie' });
    } else refreshAccountList();
    toast('已更新 Cookie');
  } catch (err) {
    if (!accountUi.open || !saveBtn?.isConnected) return;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存并验证';
    }
    if (err.status === 409 && err.data?.code === 'ACCOUNT_MISMATCH') {
      await handleCookieMismatch(target, cookie, err.data);
      return;
    }
    toast(err.message, 'warn');
  }
}

async function submitAccountForm(form) {
  const cookie = form.querySelector('.acct-cookie').value.trim();
  const name = form.querySelector('.acct-name-input').value.trim();
  if (!cookie) {
    toast('请先粘贴 cookie', 'warn');
    return;
  }

  const saveBtn = form.querySelector('button[data-act="save"]');
  saveBtn.disabled = true;
  saveBtn.textContent = '验证中…';

  try {
    const data = await postJson('/api/accounts', { cookie, name });
    updateAccountList(data);
    if (accountUi.open && form.isConnected) renderAccountPop({ act: 'add' });
    else refreshAccountList();
    toast(`已添加 ${data.added?.name ?? '账号'}`);
  } catch (err) {
    if (!accountUi.open || !form.isConnected) return;
    // 这个 Cookie 对应的账号已经在列表里：问一句要不要切过去
    if (err.status === 409 && err.data?.uid) {
      const existing = accountUi.list.find((item) => item.uid === String(err.data.uid));
      const label = existing ? `「${existing.name}」` : `uid ${err.data.uid}`;
      if (existing && confirm(`这个账号${label}已经在列表里，要切换过去吗？`)) {
        await switchToAccount(existing.uid);
        return;
      }
    }
    toast(err.message, 'warn');
  } finally {
    if (saveBtn.isConnected) {
      saveBtn.disabled = false;
      saveBtn.textContent = '添加';
    }
  }
}

els.btnAccount.addEventListener('click', (event) => {
  event.stopPropagation();
  setAccountPop(!accountUi.open);
});

els.accountPop.addEventListener('click', (event) => {
  const actBtn = event.target.closest('button[data-act]');
  if (actBtn) {
    const act = actBtn.dataset.act;

    if (act === 'edit-cancel') {
      const uid = accountUi.editing?.uid;
      accountUi.editing = null;
      renderAccountPop({ uid, op: 'cookie' });
      return;
    }
    if (act === 'edit-save') {
      const cookie = els.accountPop.querySelector('.acct-edit-cookie')?.value.trim() ?? '';
      if (!cookie) {
        toast('请先粘贴 cookie', 'warn');
        return;
      }
      saveAccountCookie(cookie);
      return;
    }

    const form = els.accountPop.querySelector('.acct-form');
    if (act === 'add') {
      form.hidden = false;
      actBtn.hidden = true;
      form.querySelector('.acct-cookie').focus();
    } else if (act === 'cancel') {
      renderAccountPop({ act: 'add' });
    } else if (act === 'save') {
      submitAccountForm(form);
    }
    return;
  }

  const row = event.target.closest('.acct-row');
  if (!row) return;
  const uid = row.dataset.uid;
  const account = accountUi.list.find((item) => item.uid === uid);
  if (!account) return;

  const opBtn = event.target.closest('button[data-op]');
  if (opBtn) {
    if (opBtn.dataset.op === 'rename') renameAccount(account);
    else if (opBtn.dataset.op === 'cookie') {
      accountUi.editing = account;
      renderAccountPop();
    }
    return;
  }

  if (uid !== accountUi.current) switchToAccount(uid);
});

document.addEventListener('click', (event) => {
  if (!accountUi.open) return;

  // 菜单里的按钮可能在这一次点击里把弹层内容整个重绘掉（「更换 Cookie」就是），
  // 这时 event.target 已经脱离文档，closest('#accountMenu') 找不到祖先，会被
  // 误判成「点了外面」，弹层一闪就关。composedPath 是派发瞬间定下的路径，
  // 重绘后依然认得出这次点击来自菜单内部。
  if (event.composedPath().includes(els.accountMenu)) return;

  setAccountPop(false);
});

// ---------- 启动 ----------

async function loadState() {
  const data = await api('/api/state');
  state.sources = data.sources;

  // 全部作品池可能还在后台灌：先把进度记下来，载完会自动重拉
  watchPoolLoad(data.pool);

  const params = new URLSearchParams(location.search);

  state.followsTotal = Number(data.artists?.followed) || 0;

  // 旧书签里可能还是 ?source=illustPublic 这种单来源写法，认一下并翻成新口径
  const fromUrl = params.get('source');
  if (fromUrl && data.sources.some((s) => s.key === fromUrl)) {
    state.filters.sources = new Set([fromUrl.endsWith('Private') ? 'private' : 'public']);
    state.filters.types = new Set([fromUrl.startsWith('novel') ? 'novel' : 'illust']);
  }

  // 新口径：?sources=public&types=illust,novel
  // 来源留空 = 不筛收藏（全部作品，含未收藏）；写了哪怕一个 = 只看收藏。
  const sourcesParam = params.get('sources');
  if (sourcesParam !== null) {
    const picked = sourcesParam
      .split(',')
      .map((v) => v.trim())
      .filter((v) => FILTER_SOURCES.some((item) => item.v === v));
    state.filters.sources = new Set(picked);
  }
  const typesParam = params.get('types');
  if (typesParam) {
    const picked = typesParam
      .split(',')
      .map((v) => v.trim())
      .filter((v) => FILTER_TYPES.some((item) => item.v === v));
    if (picked.length > 0) state.filters.types = new Set(picked);
  }

  // 链接没指定某个维度时，用「存为默认」的那一组。链接优先 ——
  // 分享出去的 ?sources=... 不该被自己存的默认值改掉。
  if (!sourcesParam && !fromUrl) {
    const saved = (settings.filterSources ?? []).filter((v) => FILTER_SOURCES.some((item) => item.v === v));
    state.filters.sources = new Set(saved);
  }
  if (!typesParam && !fromUrl) {
    const saved = (settings.filterTypes ?? []).filter((v) => FILTER_TYPES.some((item) => item.v === v));
    if (saved.length > 0) state.filters.types = new Set(saved);
  }

  // 「只看关注」跟来源 / 类型一个口径：只认钉住的那一份（settings.filterFollowed），
  // 临时切换不跨会话保留。链接里没有这个维度，所以同样只看 !fromUrl。
  if (!fromUrl) settings.followedOnly = Boolean(settings.filterFollowed);

  const qParam = params.get('q');
  if (qParam) {
    state.query = qParam;
    els.search.value = qParam;
    glassUI?.refreshSearch();
  }

  const sortParam = params.get('sort');
  if (sortParam && ['asc', 'desc', 'pubDesc', 'pubAsc', 'recent', 'random'].includes(sortParam)) settings.sort = sortParam;

  const authorParam = params.get('author_id');
  if (authorParam) state.authorId = authorParam;

  renderFilters();
  syncSortUI(); // 筛选从 URL / 默认值恢复后，重算排序档位的可用性与生效值
}

// ---------- 收藏同步 ----------
/**
 * 同步跑在服务端（和命令行共用 src/channels.mjs），这里只管三件事：
 * 选项、进度、结束后的刷新。进度来自 /api/stats 里的 sync 快照，不解析日志。
 */
let syncWasRunning = false;

/** 同步按钮跑起来就地变「停止同步」，点它走的就是 /api/sync/stop。 */
let syncRunning = false;

function renderSync(sync, pacer) {
  if (!sync) return;

  const running = Boolean(sync.running);
  syncRunning = running;
  // 这颗按钮不再锁死：空闲时是「同步收藏」，跑着时就是「停止同步」
  els.syncStart.disabled = false;
  els.syncStart.textContent = running ? '停止同步' : '同步收藏';
  els.syncStart.classList.toggle('stop', running);
  els.syncStart.title = running
    ? '当前页完成后停止'
    : '从 pixiv 增量或全量同步';
  els.syncMeta.hidden = !running && !sync.finishedAt;
  els.syncBar.hidden = !running;

  if (running) {
    // 标签阶段：翻页已经结束，正在逐条请求。
    // 差分是「每个新增作品一次请求」，全量是「每个收藏标签一次（可能还翻页）」，
    // 后者几百个标签能跑几十分钟 —— 不显示进度界面就像死机。
    if (sync.tagProgress) {
      const { index, total, changed, failed, tag, mapped, mode } = sync.tagProgress;
      const percent = total > 0 ? Math.min(100, Math.round((index / total) * 100)) : 0;
      els.syncFill.style.width = `${percent}%`;
      const waiting = pacer?.paused ? ' · 等待随机休息' : '';
      const failTail = failed ? ` · ${failed} 个失败` : '';

      if (mode === 'scan') {
        els.syncMeta.textContent =
          `反推标签 ${index}/${total}` +
          (tag ? `（${tag}）` : '') +
          (mapped ? ` · 已映射 ${mapped}` : '') +
          failTail + waiting;
        els.syncMeta.title = `${sync.current}：按标签匹配作品，每 10 个标签保存一次进度`;
      } else {
        els.syncMeta.textContent =
          `补抓标签 ${index}/${total}` + (changed ? `（已改 ${changed}）` : '') + failTail + waiting;
        els.syncMeta.title = `${sync.current}：正在逐条检查收藏标签`;
      }
      return;
    }

    const percent =
      sync.serverTotal > 0 ? Math.min(100, Math.round((sync.fetched / sync.serverTotal) * 100)) : 0;
    els.syncFill.style.width = `${percent}%`;

    const pages = sync.serverTotal > 0 ? `${sync.fetched}/${sync.serverTotal}` : `${sync.fetched}`;
    els.syncMeta.textContent =
      `${sync.dryRun ? '演练中' : '同步中'} · ${sync.current || '准备中'} · ` +
      `第 ${sync.page} 页 · ${pages} · 新增 ${sync.added}`;
    return;
  }

  // 总账对不上时的提示：一行放不下完整原因，正文只给「建议全量」，全文挂在 title 上
  const warnings = sync.warnings ?? [];
  const warnTail = warnings.length > 0 ? ' · ⚠ 数据可能不完整，建议全量' : '';
  els.syncMeta.title = warnings.join('\n');

  if (sync.error) {
    els.syncMeta.textContent = `同步失败：${sync.error}`;
  } else if (sync.dryRun) {
    els.syncMeta.textContent = `演练结束：将新增 ${sync.added}、移除 ${sync.removed}、变更 ${sync.changed}${warnTail}`;
  } else {
    els.syncMeta.textContent = `同步完成：新增 ${sync.added}、移除 ${sync.removed}、变更 ${sync.changed}${warnTail}`;
  }
}

async function startSync() {
  const mode = els.syncModal.querySelector('input[name="syncMode"]:checked')?.value ?? 'inc';
  const dryRun = els.syncDryRun.checked;

  els.syncGo.disabled = true;
  try {
    await api('/api/sync/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full: mode === 'full',
        dryRun,
        illustOnly: !els.syncNovels.checked,
        publicOnly: !els.syncPrivate.checked,
      }),
    });

    els.syncModal.hidden = true;
    toast(dryRun ? '开始演练：只统计变化，不写文件' : '开始同步');
    startPolling();
  } catch (err) {
    toast(`同步没启动：${err.message}`, 'err');
  } finally {
    els.syncGo.disabled = false;
  }
}

els.syncStart.addEventListener('click', async () => {
  // 跑着时这颗按钮是停止：不再弹参数窗，直接请求停下
  if (syncRunning) {
    try {
      await api('/api/sync/stop', { method: 'POST' });
      toast('已请求停止，等这一页走完');
    } catch {
      /* 停止失败也不必打断界面 */
    }
    return;
  }
  els.syncModal.hidden = false;
});

els.syncClose.addEventListener('click', () => {
  els.syncModal.hidden = true;
});

els.syncCancel.addEventListener('click', () => {
  els.syncModal.hidden = true;
});

els.syncGo.addEventListener('click', () => {
  startSync();
});

els.syncModal.addEventListener('click', (event) => {
  if (event.target === els.syncModal) els.syncModal.hidden = true;
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.syncModal.hidden) els.syncModal.hidden = true;
});

// ---------- 作者作品抓取 ----------
/**
 * 和同步并列的另一个批量任务：把作者名下的作品抓进库。
 *
 * 落盘在服务端按作者原子提交，界面这边只负责参数、进度和结束后的刷新。
 * 进度单独轮询 /api/artist-fetch/status —— 它和同步是两条独立的线，
 * 但两者不会同时跑（服务端会互相拒绝）。
 */
let artistPollTimer = null;
let artistSettledAt = 0;

/** 抓取按钮同样就地变「停止抓取」。 */
let artistRunning = false;

function renderArtistFetch(snap) {
  if (!snap) return;
  const running = Boolean(snap.running);
  artistRunning = running;

  els.artistFetchStart.disabled = false;
  els.artistFetchStart.textContent = running ? '停止抓取' : '抓取作者作品';
  els.artistFetchStart.classList.toggle('stop', running);
  els.artistFetchStart.title = running
    ? '停止抓取，未抓完的作者需重抓'
    : '增量或全量抓取，含未收藏作品';
  els.artistFetchMeta.hidden = !running && !snap.finishedAt;
  els.artistFetchBar.hidden = !running;

  if (running) {
    // 作者层面的进度占大头，当前这位作者的作品进度补一点，进度条不至于一直停着
    const artistsPart = snap.total > 0 ? ((snap.index - 1) / snap.total) * 100 : 0;
    const currentShare =
      snap.artistWorksTotal > 0 ? snap.artistWorksDone / snap.artistWorksTotal : 0;
    const percent = Math.min(100, artistsPart + (snap.total > 0 ? currentShare / snap.total * 100 : 0));
    els.artistFetchFill.style.width = `${percent.toFixed(1)}%`;
    els.artistFetchMeta.textContent =
      `抓取中 ${snap.index}/${snap.total} · ${snap.current || '准备中'} · ` +
      `作品 ${snap.artistWorksDone}/${snap.artistWorksTotal || '?'} · ` +
      `已写入 ${snap.worksWritten} 件`;
    els.artistFetchMeta.title = (snap.log ?? []).join('\n');
    return;
  }

  els.artistFetchFill.style.width = '0%';
  if (snap.error) {
    els.artistFetchMeta.textContent = `抓取失败：${snap.error}`;
  } else if (snap.finishedAt) {
    els.artistFetchMeta.textContent =
      `抓取结束：完成 ${snap.artistsDone} 位、跳过 ${snap.artistsSkipped} 位、` +
      `失败 ${snap.artistsFailed} 位 · 写入 ${snap.worksWritten} 件（新 ${snap.worksNew}）`;
  }
  els.artistFetchMeta.title = (snap.log ?? []).join('\n');
}

/**
 * 批量抓作者信息（简介 + 联系方式）。
 *
 * 关注列表只免费给简介；网页 / Twitter 等必须逐位请求 /ajax/user?full=1。
 * 按钮和「同步收藏 / 抓取作者作品」同处一行，跑起来就地变停止，进度走主轮询。
 */
let profileRunning = false;

function renderProfileJob(job) {
  if (!job) return;

  const running = Boolean(job.running);
  profileRunning = running;
  els.artistProfileStart.disabled = false;
  els.artistProfileStart.textContent = running ? '停止抓取作者信息' : '抓取作者信息';
  els.artistProfileStart.classList.toggle('stop', running);
  els.artistProfileStart.title = running
    ? '当前请求完成后停止，保留已抓取的资料'
    : '补齐当前筛选中作者的简介和联系方式';

  els.artistProfileMeta.hidden = !running && !job.finishedAt;
  els.artistProfileBar.hidden = !running;
  if (els.artistProfileMeta.hidden) return;

  if (running) {
    const percent = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
    els.artistProfileFill.style.width = `${percent}%`;
    const failTail = job.failed ? ` · 失败 ${job.failed}` : '';
    els.artistProfileMeta.textContent =
      `抓取作者信息 ${job.done}/${job.total}（成功 ${job.got}${failTail}）` +
      (job.current ? ` · ${job.current}` : '');
    els.artistProfileMeta.title = job.lastError ? `最近一次失败：${job.lastError}` : '';
    return;
  }

  els.artistProfileFill.style.width = '0%';
  els.artistProfileMeta.textContent = job.error
    ? `抓取作者信息中断：${job.error}（已完成 ${job.done}，成功 ${job.got}）`
    : `上次抓取作者信息：完成 ${job.done}，成功 ${job.got}，失败 ${job.failed}`;
  const title = [];
  if (job.lastError) title.push(`最近一次失败：${job.lastError}`);
  if (job.finishedAt) title.push(new Date(job.finishedAt).toLocaleString('zh-CN'));
  els.artistProfileMeta.title = title.join('\n');
}

els.artistProfileStart.addEventListener('click', async () => {
  if (profileRunning) {
    await api('/api/artist-profiles/stop', { method: 'POST' }).catch(() => {});
    return;
  }

  // 和「抓取作者作品」同一套范围：来源 × 类型（+ 只看关注），按作者算
  const qs = scopeParams();
  if (settings.followedOnly) qs.set('followed', '1');

  let total = 0;
  try {
    ({ total } = await api(`/api/artist-profiles/preview?${qs.toString()}`));
  } catch {
    return;
  }

  if (total === 0) {
    window.alert('当前筛选下的作者资料都抓过了（简介和联系方式）。');
    return;
  }

  const minutes = Math.max(1, Math.round((total * 2.5) / 60));
  const ok = window.confirm(
    `当前筛选下有 ${total} 位作者还没抓过资料，逐位请求详情（简介、网页、Twitter 等），` +
      `每人大约 2 秒，约 ${minutes} 分钟。\n随时可以停止，已经抓到的会保留。确定开始？`,
  );
  if (!ok) return;

  els.artistProfileStart.disabled = true;
  try {
    await api(`/api/artist-profiles/start?${qs.toString()}`, { method: 'POST' });
    startPolling();
  } catch (err) {
    window.alert(`开始失败：${err?.message ?? err}`);
    els.artistProfileStart.disabled = false;
  }
});

async function pollArtistFetch() {
  let snap;
  try {
    const data = await api('/api/artist-fetch/status');
    snap = data.fetch;
  } catch {
    return;
  }
  renderArtistFetch(snap);

  if (!snap.running) {
    if (artistPollTimer) {
      clearInterval(artistPollTimer);
      artistPollTimer = null;
    }
    // 刚结束：作者行的「库里几件」变了，重新拉一次左栏（收起时展开再补）
    if (snap.finishedAt && snap.finishedAt !== artistSettledAt) {
      artistSettledAt = snap.finishedAt;
      if (snap.artistsDone > 0 && sideOpen('left')) loadSidePanel({ silent: true });
    }
  }
}

function startArtistPolling() {
  if (artistPollTimer) return;
  artistPollTimer = setInterval(() => void pollArtistFetch(), 1200);
  void pollArtistFetch();
}

async function openArtistFetchDialog() {
  els.artistFetchModal.hidden = false;
  // 计数走服务端同一套范围逻辑，和「开始抓取」永远对得上（左栏收起时也不怕列表是旧的）
  const qs = scopeParams();
  if (settings.followedOnly) qs.set('followed', '1');
  try {
    const data = await api(`/api/artist-fetch/preview?${qs.toString()}`);
    els.afCountFiltered.textContent = String(data.filtered ?? '–');
    els.afCountAll.textContent = String(data.all ?? '–');
  } catch {
    els.afCountFiltered.textContent = String(state.authors.length || '–');
    els.afCountAll.textContent = '–';
  }
}

async function startArtistFetch() {
  const mode = els.artistFetchModal.querySelector('input[name="afMode"]:checked')?.value ?? 'incremental';
  const scope = els.artistFetchModal.querySelector('input[name="afScope"]:checked')?.value ?? 'filtered';
  const skipHours = Math.max(0, Math.min(8760, Number(els.afSkip.value) || 0));

  const body = { mode, skipHours };
  if (scope === 'all') {
    body.all = true;
  } else {
    body.sources = activeSources().join(',');
    body.types = activeTypes().join(',');
    // 左上角「只看关注」开着时左栏只列关注的人，抓取范围跟着走
    if (settings.followedOnly) body.followed = true;
  }

  els.afGo.disabled = true;
  try {
    await api('/api/artist-fetch/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    els.artistFetchModal.hidden = true;
    toast(`开始抓取作者作品（${mode === 'full' ? '全量' : '增量'}）`);
    startArtistPolling();
  } catch (err) {
    toast(err.message || '启动失败', 'err', 4000);
  } finally {
    els.afGo.disabled = false;
  }
}

els.artistFetchStart.addEventListener('click', async () => {
  // 抓取中这颗按钮就是停止键
  if (artistRunning) {
    try {
      await api('/api/artist-fetch/stop', { method: 'POST' });
      toast('已请求停止抓取');
    } catch {
      /* 停止失败不打断界面 */
    }
    return;
  }
  void openArtistFetchDialog();
});
els.afClose.addEventListener('click', () => {
  els.artistFetchModal.hidden = true;
});
els.afCancel.addEventListener('click', () => {
  els.artistFetchModal.hidden = true;
});
els.afGo.addEventListener('click', () => void startArtistFetch());
els.artistFetchModal.addEventListener('click', (event) => {
  if (event.target === els.artistFetchModal) els.artistFetchModal.hidden = true;
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.artistFetchModal.hidden) els.artistFetchModal.hidden = true;
});

// ---------- 后台自动抓取 ----------
/**
 * 调度在服务端跑（每 5 分钟扫一次到期的作者，每轮最多 3 位）。
 * 界面这边只做三件事：显示「在抓谁 / 还有几位在等」、给一个暂停开关、
 * 抓完之后把左栏的作者行（库里几件）刷一遍。
 *
 * 只在作者面板可见时轮询，10 秒一次 —— 打的是本地接口，不进 pixiv 的限速器。
 */
let autoFetchTimer = null;
let autoFetchLast = null;
let autoFetchSettledAt = 0;

function renderAutoFetch(data = {}) {
  const auto = data.auto;
  const fetch = data.fetch;
  if (auto) autoFetchLast = auto;
  const snap = auto ?? autoFetchLast;
  if (!snap) return;

  const runningAuto = Boolean(fetch?.running && fetch?.auto);
  const paused = Boolean(snap.paused);

  els.autoFetchBar.hidden = state.sidePanel !== 'authors';
  els.autoFetchBar.classList.toggle('paused', paused);
  els.autoFetchBar.classList.toggle('running', runningAuto);

  els.autoFetchToggle.textContent = paused ? '继续' : '暂停';
  els.autoFetchToggle.title = paused
    ? '恢复自动抓取'
    : '暂停自动抓取，手动抓取不受影响';

  if (runningAuto) {
    els.autoFetchState.textContent =
      `自动抓取 ${fetch.index}/${fetch.total} · ${fetch.current || '准备中'}`;
  } else if (paused) {
    els.autoFetchState.textContent = '自动更新已暂停';
  } else if (snap.due > 0) {
    els.autoFetchState.textContent = `自动更新 · 待抓 ${snap.due} 位`;
  } else {
    els.autoFetchState.textContent = '自动更新 · 暂无到期作者';
  }

  els.autoFetchBar.title = paused
    ? '自动抓取已暂停'
    : '每 5 分钟检查一次，最多抓取 3 位作者。下载或同步时暂缓';

  // 自动调度跑完一轮：作者行的「库里几件」变了，重新拉一次左栏
  if (fetch && !fetch.running && fetch.finishedAt && fetch.finishedAt !== autoFetchSettledAt) {
    autoFetchSettledAt = fetch.finishedAt;
    if (fetch.auto && fetch.artistsDone > 0 && sideOpen('left')) loadSidePanel({ silent: true });
  }
}

async function pollAutoFetch() {
  if (els.authorFilter.hidden) return;
  try {
    renderAutoFetch(await api('/api/artist-fetch/status'));
  } catch {
    /* 本地接口偶尔抽风，不必打扰用户 */
  }
}

function startAutoFetchPolling() {
  if (autoFetchTimer) return;
  autoFetchTimer = setInterval(() => void pollAutoFetch(), 10_000);
  void pollAutoFetch();
}

els.autoFetchToggle.addEventListener('click', async () => {
  const paused = !autoFetchLast?.paused;
  els.autoFetchToggle.disabled = true;
  try {
    const data = await api('/api/artist-schedule/pause', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paused }),
    });
    renderAutoFetch({ auto: data.auto });
    toast(paused ? '已暂停后台自动抓取' : '已恢复后台自动抓取');
  } catch (err) {
    toast(err.message || '操作失败', 'err', 4000);
  } finally {
    els.autoFetchToggle.disabled = false;
  }
});

// ---------- 后端配置（config.json） ----------
/**
 * 表单完全由服务端的字段表驱动：GET /api/config 返回 { config, fields }，
 * 这里只按 group 分 tab、按 type 生成控件。以后接 AI 翻译，服务端字段表里加几行，
 * 面板自动长出来，前端不用改。
 *
 * 编辑中的值放在 draft 里，切 tab 不丢；保存成功后清空 draft、用返回值重建。
 */
const configUi = {
  fields: [],
  config: {},
  original: new Map(),
  draft: new Map(),
  group: '',
};

function configValueAt(dotted) {
  return dotted
    .split('.')
    .reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), configUi.config);
}

/** 没有显式配置时，界面先显示默认值的样子（不写回文件，除非你改它）。 */
function configBaseline(field) {
  const value = configValueAt(field.path);
  if (field.type === 'bool') return value === undefined ? Boolean(field.def) : Boolean(value);
  return value === undefined ? '' : String(value);
}

function configControlHtml(field) {
  const path = escapeHtml(field.path);
  const current = configUi.draft.has(field.path)
    ? configUi.draft.get(field.path)
    : configBaseline(field);

  if (field.type === 'bool') {
    return `<label class="cfg-flag"><input type="checkbox" data-path="${path}"${current ? ' checked' : ''}> 启用</label>`;
  }

  if (field.type === 'select') {
    const options = (field.options ?? [])
      .map(
        (option) =>
          `<option value="${escapeHtml(option)}"${String(current) === option ? ' selected' : ''}>` +
          `${escapeHtml(option)}</option>`,
      )
      .join('');
    return `<select class="cfg-input" data-path="${path}">${options}</select>`;
  }

  if (field.type === 'text') {
    return (
      `<textarea class="cfg-input" data-path="${path}" spellcheck="false" autocomplete="off" ` +
      `placeholder="${escapeHtml(String(field.placeholder ?? field.def ?? ''))}">${escapeHtml(String(current))}</textarea>`
    );
  }

  const numeric = field.type === 'int' || field.type === 'float';
  const attrs = [
    `type="${numeric ? 'number' : field.type === 'password' ? 'password' : 'text'}"`,
    'class="cfg-input"',
    `data-path="${path}"`,
    `value="${escapeHtml(String(current))}"`,
    `placeholder="${escapeHtml(String(field.placeholder ?? field.def ?? ''))}"`,
    'autocomplete="off"',
    'spellcheck="false"',
  ];
  if (field.min !== undefined) attrs.push(`min="${field.min}"`);
  if (field.max !== undefined) attrs.push(`max="${field.max}"`);
  if (field.step !== undefined) attrs.push(`step="${field.step}"`);
  return `<input ${attrs.join(' ')}>`;
}

function renderConfig() {
  const groups = [];
  for (const field of configUi.fields) {
    if (!groups.includes(field.group)) groups.push(field.group);
  }
  if (!configUi.group || !groups.includes(configUi.group)) configUi.group = groups[0] ?? '';

  els.cfgTabs.innerHTML = groups
    .map(
      (group) =>
        `<button type="button" role="tab" class="cfg-tab${group === configUi.group ? ' on' : ''}"` +
        ` data-group="${escapeHtml(group)}">${escapeHtml(group)}</button>`,
    )
    .join('');

  els.cfgBody.innerHTML = groups
    .map((group) => {
      const rows = configUi.fields
        .filter((field) => field.group === group)
        .map((field) => {
          // 只剩「真要重启」的项才挂标记（目前只有端口）；其余保存即生效，不再有徽标
          const hint = field.unavailable
            ? '<span class="cfg-effect">功能未实现</span>'
            : field.effect === 'restart'
              ? '<span class="cfg-effect">需重启</span>'
              : '';
          const help = field.help ? `<div class="cfg-help">${escapeHtml(field.help)}</div>` : '';
          return (
            `<div class="cfg-row"><div class="cfg-label">${escapeHtml(field.label)}${hint}</div>` +
            `<div>${configControlHtml(field)}</div>${help}</div>`
          );
        })
        .join('');
      return `<div class="cfg-group${group === configUi.group ? ' on' : ''}">${rows}</div>`;
    })
    .join('');

  // 未实现的那几项（AI）留着占位但锁住，免得让人以为填了就会生效
  glassUI?.applyForm(els.cfgBody);
  glassUI?.applyForm(els.cfgTabs);
  for (const field of configUi.fields) {
    if (!field.unavailable) continue;
    const control = els.cfgBody.querySelector(`[data-path="${CSS.escape(field.path)}"]`);
    if (control) control.disabled = true;
  }
}

function setConfigStatus(text, tone = '') {
  els.cfgStatus.textContent = text;
  els.cfgStatus.className = `cfg-status${tone ? ` ${tone}` : ''}`;
}

async function openConfig() {
  els.cfgModal.hidden = false;
  els.cfgBody.innerHTML = '';
  setConfigStatus('读取中…');

  try {
    const data = await api('/api/config');
    configUi.fields = data.fields ?? [];
    configUi.config = data.config ?? {};
    configUi.draft.clear();
    configUi.original = new Map(configUi.fields.map((field) => [field.path, configBaseline(field)]));
    configUi.group = '';
    renderConfig();
    setConfigStatus('');
  } catch (err) {
    setConfigStatus(`读取失败：${err.message}`, 'err');
  }
}

function collectConfigPatch() {
  const patch = {};
  for (const [path, raw] of configUi.draft) {
    const field = configUi.fields.find((item) => item.path === path);
    if (!field) continue;
    if (raw === configUi.original.get(path)) continue;
    // 数字输入框被清空时当作「没改」，不要拿空串去撞服务端校验
    if ((field.type === 'int' || field.type === 'float') && String(raw).trim() === '') continue;
    patch[path] = raw;
  }
  return patch;
}

async function saveConfig() {
  const patch = collectConfigPatch();
  if (Object.keys(patch).length === 0) {
    setConfigStatus('没有改动');
    return;
  }

  els.cfgSave.disabled = true;
  setConfigStatus('保存中…');

  try {
    const data = await api('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch }),
    });

    configUi.config = data.config ?? configUi.config;
    if (data.fields) configUi.fields = data.fields;
    configUi.draft.clear();
    configUi.original = new Map(configUi.fields.map((field) => [field.path, configBaseline(field)]));
    renderConfig();

    // 缩略图质量改了：文件名里的质量后缀会变，重取版本号并重画网格
    const thumbQualityChanged = Object.prototype.hasOwnProperty.call(patch, 'download.thumbQuality');
    if (thumbQualityChanged) {
      await loadThumbVersion();
      reloadAll();
    }
    if (thumbQualityChanged || Object.prototype.hasOwnProperty.call(patch, 'download.avifQuality')) {
      void refreshMediaStats(true);
    }

    // 端口改了以后服务要重启；旧页面先记下新端口，等它起来自动跳过去
    const oldPort = Number(location.port || 80);
    const newPort = Number(data.config?.launch?.port ?? oldPort);
    if (newPort && newPort !== oldPort) watchServerMove(newPort);

    const parts = [];
    if (data.applied?.length) parts.push(`已生效：${data.applied.join('、')}`);
    if (data.needsRestart?.length) parts.push(`需重启查看器：${data.needsRestart.join('、')}`);
    setConfigStatus(parts.join('；') || '已保存', data.needsRestart?.length ? 'warn' : 'ok');
  } catch (err) {
    setConfigStatus(`保存失败：${err.message}`, 'err');
  } finally {
    els.cfgSave.disabled = false;
  }
}

els.btnConfig.addEventListener('click', () => {
  openConfig();
});

els.cfgClose.addEventListener('click', () => {
  els.cfgModal.hidden = true;
});

els.cfgReload.addEventListener('click', () => {
  openConfig();
});

els.cfgSave.addEventListener('click', () => {
  saveConfig();
});

els.cfgTabs.addEventListener('click', (event) => {
  const tab = event.target.closest('.cfg-tab');
  if (!tab) return;
  configUi.group = tab.dataset.group ?? '';
  renderConfig();
});

els.cfgBody.addEventListener('input', (event) => {
  const control = event.target.closest('[data-path]');
  if (!control) return;
  const field = configUi.fields.find((item) => item.path === control.dataset.path);
  if (!field) return;
  configUi.draft.set(field.path, field.type === 'bool' ? control.checked : control.value);
  control.classList.toggle('changed', true);
});

els.cfgModal.addEventListener('click', (event) => {
  // 点遮罩关掉，点面板本身不关
  if (event.target === els.cfgModal) els.cfgModal.hidden = true;
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.cfgModal.hidden) els.cfgModal.hidden = true;
});

/* ── 端口搬家后自动跟过去 ───────────────────────────────
 * 端口是唯一「改完要重启」的项。旧页面在服务重启期间会连不上，
 * 所以保存时先把新端口记进 sessionStorage，轮询到它起来就跳过去；
 * 如果页面在重启期间被刷新了，启动时接着看。
 */
function watchServerMove(port) {
  const target = Number(port);
  if (!target || target === Number(location.port || 80)) return;

  // 禁止站点存储时仍可在当前页面轮询，只是刷新后无法恢复。
  try { sessionStorage.setItem('PERView:watchPort', String(target)); } catch {}
  if (watchServerMove.timer) return; // 已经在看了

  const root = `http://127.0.0.1:${target}/`;
  watchServerMove.timer = setInterval(async () => {
    const controller = new AbortController();
    const abort = setTimeout(() => controller.abort(), 1500);
    try {
      // no-cors 只用来判断「端口起来没有」，响应内容不需要
      await fetch(`${root}api/stats`, { mode: 'no-cors', cache: 'no-store', signal: controller.signal });
    } catch {
      return; // 还没起来，下次再试
    } finally {
      clearTimeout(abort);
    }

    clearInterval(watchServerMove.timer);
    watchServerMove.timer = null;
    try { sessionStorage.removeItem('PERView:watchPort'); } catch {}
    location.replace(`${root}${location.hash || ''}`);
  }, 2000);
}

(async function init() {
  // 上次保存过新端口：先接着等它起来，再走正常启动流程
  let pendingPort;
  try { pendingPort = sessionStorage.getItem('PERView:watchPort'); } catch {}
  if (pendingPort) watchServerMove(Number(pendingPort));

  // 设置先到手再渲染。本地请求通常几毫秒，超过 120ms 才显示加载态，免得闪一下
  const bootTimer = setTimeout(() => document.body.classList.add('booting'), 120);
  try {
    await loadSettings();
  } finally {
    clearTimeout(bootTimer);
    document.body.classList.remove('booting');
  }

  applySettings();
  try {
    await loadState();
    // 账号名/头像失败不该挡住首屏，loadAccounts 自己吞错
    await loadAccounts();
    // 卡片标签位要按使用次数排序，先把这个表拿到再渲染第一屏
    await loadTagUsage();
    // 缩略图 URL 的缓存版本跟服务端配置的质量走，必须在首屏渲染前拿到
    await loadThumbVersion();
    // 两路并发，而且**作品列表先发**：服务端是单线程，谁先到就先算谁。
    // 原来的写法是「左栏开着的就等它加载完再拉列表」，首屏会白等一次标签聚合。
    const gridBoot = loadPage(true);
    const panelBoot = sideOpen('left') ? loadSidePanel() : null;
    await gridBoot;
    if (panelBoot) await panelBoot;
    await pollQueue();
    // 刷新页面时抓取可能还在跑：接上进度，别让人以为任务丢了
    void pollArtistFetch();
    // 后台自动调度的状态（只在作者面板可见时轮询）
    startAutoFetchPolling();
  } catch (err) {
    if (!accountConflict) toast(`载入失败，请刷新重试：${err.message}`, 'warn', 10000);
  }
})();
