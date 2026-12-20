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
 * Pixiv 网页版 AJAX 接口封装。
 *
 * 走的是 www.pixiv.net/ajax/* 这套「非官方但稳定多年」的接口，认证只需要浏览器的
 * PHPSESSID。相比 OAuth 私有 API，好处是不用注册客户端；代价是字段结构说变就变，
 * 所以下面所有解析都做了多路兜底，而不是硬编码单一形状。
 *
 * 一个关键事实：收藏列表接口**不返回收藏时间**。bookmarkData 只有 { id, private }。
 * 因此无法用时间戳做增量断点，改用「整页 id 是否都已在本地」来判断是否追平
 * （列表按收藏时间倒序，所以一旦出现整页已知，后面只会更旧）。
 */
import { httpsGetWithRetry, httpsRequestWithRetry } from './http.mjs';
import { htmlToText } from './html-text.mjs';
import { internString } from './intern.mjs';
import { publishedMsOf } from './time.mjs';
import { seriesFields } from './series.mjs';

const ORIGIN = 'https://www.pixiv.net';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 把 `a=1&b=2` 拼成查询串，空值也保留（Pixiv 对参数齐全度比较敏感）。 */
function buildQuery(params) {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    // 数组 → 重复同名键（pixiv 的作品批量接口要的就是 `ids[]=1&ids[]=2` 这种形状）
    if (Array.isArray(value)) {
      for (const item of value) usp.append(key, String(item));
      continue;
    }
    usp.set(key, value === undefined || value === null ? '' : String(value));
  }
  return usp.toString();
}

/**
 * 用户可能直接粘贴整串 cookie，也可能只贴 PHPSESSID 的值。两种都接住。
 */
export function normalizeCookie(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text.includes('=')) {
    // 去掉换行，避免从浏览器复制时带进来的折行破坏请求头。
    return text.replace(/\s*\r?\n\s*/g, '; ').replace(/;\s*;/g, ';').trim();
  }
  return `PHPSESSID=${text}`;
}

export class PixivError extends Error {
  constructor(message, { status, hint } = {}) {
    super(message);
    this.name = 'PixivError';
    this.status = status;
    this.hint = hint;
  }
}

export class PixivClient {
  constructor({
    cookie,
    proxy,
    limiter,
    userId = '',
    userAgent = DEFAULT_UA,
    verbose = false,
    // 鉴权状态回调：'invalid' 表示这次请求明确被判定为未登录 / cookie 失效，
    // 'ok' 表示接口正常返回。查看器用它给账号菜单打「Cookie 已失效」标记。
    onAuthState = null,
  }) {
    this.cookie = normalizeCookie(cookie);
    this.proxy = proxy;
    this.limiter = limiter;
    this.userId = String(userId || '');
    this.userAgent = userAgent;
    this.verbose = verbose;
    this.onAuthState = onAuthState;
    // CSRF token 跟 PHPSESSID 同一个会话周期，读过一次就能复用。
    // 缓存它等于省掉一次「读 120KB 编辑页」——改收藏时那是最贵的一步。
    this.csrfToken = '';
  }

  /**
   * 运行中换代理。所有请求都现读 this.proxy，改字段就够，不用重建 client。
   */
  setProxy(proxy) {
    this.proxy = proxy;
  }

  /**
   * 运行中换身份（改配置面板 / 切账号都走这里）。
   *
   * cookie 一变必须丢掉 CSRF 缓存：token 跟 PHPSESSID 是同一个会话周期，
   * 拿旧 token 去写收藏只会换来 400。
   */
  setCredentials({ cookie, userId } = {}) {
    if (cookie !== undefined) {
      this.cookie = normalizeCookie(cookie);
      this.csrfToken = '';
    }
    if (userId !== undefined) this.userId = String(userId || '');
  }

  /**
   * 统一的 ajax 请求入口：限速由 limiter 统一管，这里不自己 sleep。
   *
   * bypassPacer 只给「用户手动触发、正盯着结果」的那一次用（点开大图翻页），
   * 让它不必等队列的随机休息。
   */
  async ajax(pathname, params = {}, { allowRetry = true, bypassPacer = false, fast = false } = {}) {
    const url = `${ORIGIN}${pathname}?${buildQuery(params)}`;
    const headers = {
      Cookie: this.cookie,
      Referer: `${ORIGIN}/`,
      Origin: ORIGIN,
      Accept: 'application/json',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': this.userAgent,
    };
    // 收藏接口对 x-user-id 敏感，拿到就带上。
    if (this.userId) headers['x-user-id'] = this.userId;

    const request = () =>
      allowRetry
        ? httpsGetWithRetry(
            url,
            { headers, proxy: this.proxy, timeoutMs: 30000 },
            {
              retries: 3,
              onRetry: (n, delay, err) => {
                if (this.verbose) {
                  process.stderr.write(
                    `  ! 第 ${n} 次重试（${Math.round(delay / 1000)}s 后）：${err?.message ?? ''}\n`,
                  );
                }
              },
            },
          )
        : httpsGetWithRetry(url, { headers, proxy: this.proxy, timeoutMs: 30000 }, { retries: 0 });

    const res = await this.limiter.run(request, { bypassPacer, fast });
    return this.parseAjax(res, url);
  }

  /**
   * 同 ajax()，但接口报错时不抛异常，把 { ok, status, body, message } 原样交回。
   *
   * 专给「这个作品还在不在」这类探测用：对已删除的作品，Pixiv 常常回
   * `{ error: true, message: "" }` 或者干脆 404 —— 这两种都是答案，
   * 抛异常反而逼调用方去猜字符串。只发一次，不重试：探测要快。
   */
  async ajaxRaw(pathname, params = {}) {
    const url = `${ORIGIN}${pathname}?${buildQuery(params)}`;
    const headers = {
      Cookie: this.cookie,
      Referer: `${ORIGIN}/`,
      Origin: ORIGIN,
      Accept: 'application/json',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': this.userAgent,
    };
    if (this.userId) headers['x-user-id'] = this.userId;

    const res = await this.limiter.run(
      () => httpsGetWithRetry(url, { headers, proxy: this.proxy, timeoutMs: 20000 }, { retries: 0 }),
      { fast: true },
    );

    let payload = null;
    try {
      payload = JSON.parse(res.body);
    } catch {
      payload = null;
    }

    return {
      ok: Boolean(payload) && !payload.error,
      status: res.status,
      body: payload?.body ?? null,
      message: String(payload?.message ?? ''),
    };
  }

  /**
   * 取一个网页而不是 JSON。
   *
   * 只为一件事存在：收藏标签。Pixiv 没有任何接口能按作品查「我给它打了什么
   * 收藏标签」，只有网页版「编辑收藏」的旧页面里，`<input name="tag">` 的
   * value 才是当前已设的标签。实测两个入口都还活着：
   *   插画  /bookmark_add.php?type=illust&illust_id={pid}
   *   小说  /novel/bookmark_add.php?id={pid}
   *
   * 不走 JSON 解析，也不把非 200 当异常 —— 失效时由调用方降级。
   */
  async html(pathname, { allowRetry = true, bypassPacer = false, fast = false } = {}) {
    const url = pathname.startsWith('http') ? pathname : `${ORIGIN}${pathname}`;
    const headers = {
      Cookie: this.cookie,
      Referer: `${ORIGIN}/`,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': this.userAgent,
    };
    if (this.userId) headers['x-user-id'] = this.userId;

    const options = { headers, proxy: this.proxy, timeoutMs: 30000 };
    return this.limiter.run(
      () =>
        allowRetry
          ? httpsGetWithRetry(url, options, { retries: 2 })
          : httpsGetWithRetry(url, options, { retries: 0 }),
      { bypassPacer, fast },
    );
  }

  /**
   * 写操作入口：POST 一个 JSON 体到 ajax 接口。
   *
   * 目前只服务于「编辑收藏」——`/ajax/{illusts|novels}/bookmarks/add`。
   * 这条接口是 **upsert**：作品已收藏时再调一次等于覆盖标签和可见性，
   * 不会变成重复收藏，所以重试是安全的（这也是敢于 retries>0 的前提）。
   *
   * 必须带 `x-csrf-token`，值就是旧版编辑页表单里 `name="tt"` 的隐藏字段。
   * 拿不到 token 时直接报错，不要发一个注定 400 的请求。
   */
  async ajaxPost(pathname, payload, { token = '', retries = 2, bypassPacer = true, fast = true } = {}) {
    if (!token) throw new PixivError('缺少 CSRF token，无法写入收藏（请先读取一次编辑页）');

    const url = `${ORIGIN}${pathname}`;
    const headers = {
      Cookie: this.cookie,
      Referer: `${ORIGIN}/`,
      Origin: ORIGIN,
      Accept: 'application/json',
      'Content-Type': 'application/json; charset=utf-8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': this.userAgent,
      'x-csrf-token': token,
    };
    if (this.userId) headers['x-user-id'] = this.userId;

    const res = await this.limiter.run(
      () =>
        httpsRequestWithRetry(
          url,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            proxy: this.proxy,
            timeoutMs: 30000,
          },
          {
            retries,
            onRetry: (n, delay, err) => {
              if (this.verbose) {
                process.stderr.write(
                  `  ! 写入重试 ${n}（${Math.round(delay / 1000)}s 后）：${err?.message ?? ''}\n`,
                );
              }
            },
          },
        ),
      { bypassPacer, fast },
    );

    return this.parseAjax(res, url);
  }

  /**
   * 提交一个 **表单** 请求（`application/x-www-form-urlencoded`）。
   *
   * 收藏的增删走两套接口：加收藏是 `/ajax/illusts/bookmarks/add`（JSON），
   * 取消收藏还是老脚本 `/bookmark_setting.php`（表单，参数来自编辑页里
   * 那个 `<form class="remove-bookmark-form">`）。老脚本成功后是 302 跳回收藏列表，
   * 所以只要不是 4xx/5xx 就算成功。
   *
   * `fields` 是数组顺序敏感的（`book_id[]` 这种键要原样出现），用 URLSearchParams 拼。
   */
  async postForm(pathname, fields, { retries = 2, bypassPacer = true, fast = true } = {}) {
    const url = `${ORIGIN}${pathname}`;
    const body = new URLSearchParams(fields).toString();
    const headers = {
      Cookie: this.cookie,
      Referer: `${ORIGIN}/`,
      Origin: ORIGIN,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': this.userAgent,
    };
    if (this.userId) headers['x-user-id'] = this.userId;

    const res = await this.limiter.run(
      () =>
        httpsRequestWithRetry(
          url,
          { method: 'POST', headers, body, proxy: this.proxy, timeoutMs: 30000 },
          { retries },
        ),
      { bypassPacer, fast },
    );

    if (res.status >= 400) {
      throw new PixivError(`表单提交失败：HTTP ${res.status}（${pathname}）`, { status: res.status });
    }
    return res;
  }

  /**
   * 最近收到的站内信。
   *
   * 防封号守卫用它判断有没有「过度访问警告」。注意这是 rpc 接口而不是 ajax，
   * 返回的 JSON 外层没有 body 包装字段，结构见 PixivBatchDownloader 的笔记：
   * https://github.com/xuejianxianzun/PixivBatchDownloader/blob/master/notes/过度访问警告.md
   * 拿不到就返回 null，让调用方当作「这次没查到」而不是「没有警告」。
   */
  async fetchRecentMessages(num = 3) {
    const res = await this.html(`/rpc/index.php?mode=latest_message_threads2&num=${num}&offset=0`);

    // 账号被删除时所有接口都是 403，这里单独点出来
    if (res.status === 403) {
      throw new PixivError('站内信接口返回 403，账号可能已被限制或删除', { status: 403 });
    }
    if (res.status !== 200) return null;

    try {
      return JSON.parse(res.body);
    } catch {
      return null;
    }
  }

  parseAjax(res, url) {
    let payload;
    try {
      payload = JSON.parse(res.body);
    } catch {
      throw new PixivError(
        `接口返回的不是 JSON（HTTP ${res.status}）。通常是代理返回了错误页，或 Pixiv 改了接口。`,
        { status: res.status, hint: `URL: ${url}` },
      );
    }

    if (payload.error) {
      const message = payload.message || '未知错误';
      // 只有「明确是身份问题」才标 cookie 失效：401，或错误文案里提到登录 / cookie / 会话。
      // 光凭 403 就标会把「作品受限」「过度访问警告」也算进来，那种误报更烦人。
      if (res.status === 401 || /登录|login|cookie|未授权|セッション|session/i.test(message)) {
        this.onAuthState?.('invalid');
      }
      const hint =
        res.status === 403 || /登录|login/i.test(message)
          ? 'cookie 可能已失效，请重新登录 pixiv 并复制新的 PHPSESSID。'
          : res.status === 400
            ? 'Pixiv 拒绝了请求，常见原因是 cookie 缺失/失效，或缺少必要的请求头。'
            : '';
      throw new PixivError(`Pixiv 返回错误：${message}`, { status: res.status, hint });
    }

    this.onAuthState?.('ok');
    return payload.body;
  }

  /**
   * 探测当前登录账号的 userId。
   * 优先用配置值；否则依次尝试轻量接口和首页 HTML 正则 —— 这两个路径历史上
   * 至少有一个能用，比依赖单一方案稳。
   */
  async resolveUserId() {
    if (this.userId) return this.userId;

    // 路径一：ajax 接口
    try {
      const body = await this.ajax('/ajax/user/extra', { lang: 'zh' });
      const candidate =
        body?.user_id ?? body?.userId ?? body?.id ?? body?.user?.id ?? body?.user?.userId;
      if (candidate) {
        this.userId = String(candidate);
        return this.userId;
      }
    } catch {
      // 落到下一种方式
    }

    // 路径二：首页 HTML 里的内联 JSON
    const res = await this.limiter.run(() =>
      httpsGetWithRetry(
        `${ORIGIN}/`,
        {
          headers: {
            Cookie: this.cookie,
            'User-Agent': this.userAgent,
            Accept: 'text/html',
          },
          proxy: this.proxy,
          timeoutMs: 30000,
        },
        { retries: 1 },
      ),
    );

    const matched = res.body.match(/"userId"\s*:\s*"(\d+)"/);
    if (matched) {
      this.userId = matched[1];
      return this.userId;
    }

    throw new PixivError('无法自动识别 userId，请在 config.json 里手工填写 userId 字段。', {
      status: res.status,
    });
  }

  /**
   * 拉一页收藏。kind = 'illust' | 'novel'，visibility = 'public' | 'private'。
   *
   * rest 参数的语义极易搞反，这里记下实测结论（2026-11 验证）：
   *   rest=show → 只返回公开收藏，bookmarkData.private 全为 false
   *   rest=hide → 只返回私密收藏，bookmarkData.private 全为 true
   * 也就是说 rest 表达的是「这条收藏是否对他人可见」。两者是**互斥的两个列表**，
   * 各自有独立的 total，必须分别翻页，不存在「show 能一次拿全」的捷径。
   */
  async fetchBookmarkPage(kind, offset, { limit, visibility = 'public', tag = '' } = {}) {
    const segment = kind === 'novel' ? 'novels' : 'illusts';
    const uid = await this.resolveUserId();
    const rest = visibility === 'private' ? 'hide' : 'show';
    const body = await this.ajax(`/ajax/user/${uid}/${segment}/bookmarks`, {
      tag,
      offset,
      limit,
      rest,
      lang: 'zh',
    });

    if (body?.total == null || !Array.isArray(body.works ?? body.novels ?? body.items)) {
      throw new Error('收藏列表响应不完整');
    }
    return { total: Number(body?.total ?? 0), items: extractItems(body) };
  }

  /**
   * 取当前账号用过的收藏标签，按可见性分成两组。
   * 返回 [{ tag, cnt }]，cnt 是该标签下的作品数。
   *
   * 注意 rest 参数在这个接口上无效 —— 它总是同时返回 public 和 private 两组，
   * 由调用方自己选。
   */
  async fetchBookmarkTags(kind) {
    const segment = kind === 'novel' ? 'novels' : 'illusts';
    const uid = await this.resolveUserId();
    const body = await this.ajax(`/ajax/user/${uid}/${segment}/bookmark/tags`, { lang: 'zh' });
    return {
      public: Array.isArray(body?.public) ? body.public : [],
      private: Array.isArray(body?.private) ? body.private : [],
      truncated: Boolean(body?.tooManyBookmarkTags),
    };
  }

  /**
   * 当前账号的关注列表，一页。
   *
   * 返回 `{ total, users }`，users 每项至少有 `userId` / `userName` / `profileImageUrl`。
   * 一次最多 100 个（接口上限），翻页由调用方按 offset 自己走。
   *
   * **rest 和收藏那边不是一回事**（2026-12-01 实测）：收藏的 rest 是互斥的两个列表，
   * 这里的 show（公开关注）与 hide（私密关注）却是**各自独立、要分别翻完再合并**——
   * 本账号 show 983、hide 1516，相加才是真实的关注总数。只拉 show 会漏掉一大半。
   */
  async fetchFollowingPage(offset = 0, { limit = 100, rest = 'show' } = {}) {
    const uid = await this.resolveUserId();
    const body = await this.ajax(`/ajax/user/${uid}/following`, {
      offset,
      limit,
      rest,
      lang: 'zh',
    });
    if (body?.total == null || !Array.isArray(body.users)) throw new Error('关注列表响应不完整');
    return {
      total: Number(body?.total ?? 0),
      users: Array.isArray(body?.users) ? body.users : [],
    };
  }

  /**
   * 某个作者名下的全部作品号，不含详情。
   *
   * 返回 `{ illust: [...], manga: [...], novel: [...] }`。动图（ugoira）在这份列表里
   * 和插画混在一起，靠详情里的 illustType 才分得出来 —— 所以要拿类型必须取详情。
   *
   * 接口给的三个字段都是「键为作品号、值为 true」的对象，不是数组；顺序也不保证，
   * 由调用方自己排。
   */
  async fetchUserWorkIds(userId) {
    const body = await this.ajax(`/ajax/user/${encodeURIComponent(userId)}/profile/all`, { lang: 'zh' });
    const keysOf = (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
      return Object.keys(value).filter((key) => /^\d+$/.test(key));
    };
    return {
      illust: keysOf(body?.illusts),
      manga: keysOf(body?.manga),
      novel: keysOf(body?.novels),
    };
  }

  /**
   * 批量取某个作者的作品详情。
   *
   * kind = 'illust' | 'manga' → /profile/illusts?work_category=...
   * kind = 'novel'            → /profile/novels
   *
   * 两个接口的 `works` 都是「键为作品号的对象」，和收藏列表那种数组不一样，
   * 所以不能复用 extractItems。一次最多给 100 个 ID（2026-12-03 实测：101 起直接
   * 400「不正确的请求」，不是静默截断）—— 分批是调用方的事。
   */
  async fetchUserWorkDetails(userId, kind, ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const isNovel = kind === 'novel';
    const segment = isNovel ? 'novels' : 'illusts';

    // 2026-12-01 实测：参数名是 `ids[]`（方括号是键名的一部分，会被编码成 %5B%5D），
    // 不是 illust_ids / novel_ids —— 写错任何一个都是 400「不正确的请求」，
    // 而错误信息里不会告诉你是哪个参数。上面那个 buildQuery 的数组分支就是为它加的。
    const params = isNovel
      ? { userId, 'ids[]': ids, lang: 'zh' }
      : {
          userId,
          'ids[]': ids,
          work_category: kind === 'manga' ? 'manga' : 'illust',
          is_first_page: 0,
          lang: 'zh',
        };
    const body = await this.ajax(`/ajax/user/${encodeURIComponent(userId)}/profile/${segment}`, params);
    const works = body?.works;
    if (!works) return [];
    const list = Array.isArray(works) ? works : Object.values(works);
    return list.filter((item) => item && typeof item === 'object' && !Array.isArray(item));
  }
}

/**
 * 不同接口把列表放在 works / novels / items 里，元素还可能被 { novel: {...} } 包一层。
 * 这里统一拆平。
 */
function extractItems(body) {
  if (!body) return [];
  const rawList = body.works ?? body.novels ?? body.items ?? [];
  if (!Array.isArray(rawList)) return [];

  return rawList.map((entry) => {
    if (entry && typeof entry === 'object' && entry.novel) {
      return { item: entry.novel, bookmark: entry.bookmarkData ?? null };
    }
    return { item: entry, bookmark: entry?.bookmarkData ?? null };
  });
}

const ILLUST_TYPE_LABEL = { 0: 'illust', 1: 'manga', 2: 'ugoira' };

/**
 * 标签在不同接口里形状不一致：收藏列表给字符串数组，作品详情给 { tag, translatedName }
 * 对象数组。两种都要能接住，否则遇到第二种就会把 "[object Object]" 写进备份。
 */
function extractTags(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map((tag) => {
      if (typeof tag === 'string') return tag;
      if (tag && typeof tag === 'object') return tag.tag ?? tag.name ?? '';
      return String(tag ?? '');
    })
    // 进字符串池：同一个标签在堆上只留一份（见 intern.mjs）。值不变，只是复用了实例
    .map(internString)
    .filter((tag) => tag !== '');
}

/**
 * 识别「作品已删除或已不可见」的哨兵记录。
 *
 * 实测发现 Pixiv 对这类作品仍然占位返回，但内容是编造的：
 *   title: -----  author: -----  userId: 0  createDate: 1970-01-01  width/height: 100
 * 一个真实账号的 4859 条收藏里有 297 条属于这种，占比不小。不打标记的话，
 * 备份里会混进一堆看不出所以然的 "-----"，按作者统计时还会被 author_id=0 污染。
 */
function isUnavailable(raw) {
  return String(raw.userId ?? '') === '0';
}

/**
 * 收藏记录 id（bookmarkData.id）→ 数字，取不到就给空。
 *
 * 这个值随收藏时间严格单调、改可见性也不变，是收藏顺序与「是否新记录」的唯一可靠依据。
 * 它是字符串形式给的，当前量级 4e10（远小于 2^53），转 Number 不丢精度；
 * 万一哪天返回非数字，宁可当没有，也不要往库里写 NaN。
 */
function bookmarkId(bookmark) {
  const raw = String(bookmark?.id ?? '');
  return /^\d+$/.test(raw) ? Number(raw) : '';
}

/**
 * 把接口原始对象归一化成内部记录。字段缺失时宁可为空，也不要编造。
 *
 * 注意：网页收藏接口的实际返回字段和「作品详情接口」并不一致 ——
 *   · 没有 userAccount（账号 handle 拿不到，只有 userId 和显示名）
 *   · 没有 bookmarkCount / likeCount / viewCount（插画侧完全不返回计数）
 *   · 标题在 title 而非 illustTitle，日期在 createDate 而非 uploadDate
 * 所以这里统一按收藏接口的真实形状取值，只保留稳定字段。
 */
export function normalizeIllust(raw, bookmark) {
  const pid = String(raw.id ?? raw.illustId ?? bookmark?.id ?? '');
  if (!pid) return null;

  return {
    // id（收藏顺序键）与 bid 都来自收藏层，由调用方按来源填写。
    pid,
    bid: bookmarkId(bookmark),
    type: ILLUST_TYPE_LABEL[raw.illustType] ?? 'illust',
    ...seriesFields(raw),
    title: raw.title ?? raw.illustTitle ?? '',
    // 接口给的是 HTML 片段（<br />、<a>、`&#44;` 这类实体），入库前统一转纯文本
    description: htmlToText(raw.description),
    author: raw.userName ?? '',
    author_id: String(raw.userId ?? ''),
    // 统一成 UTC 毫秒；接口没给日期时留 undefined，读出来就是「没有日期」
    published: publishedMsOf(raw.createDate ?? raw.uploadDate),
    pages: raw.pageCount ?? '',
    width: raw.width ?? '',
    height: raw.height ?? '',
    tags: extractTags(raw.tags),
    x_restrict: raw.xRestrict ?? 0,
    ai_type: raw.aiType ?? '',
    private_bookmark: bookmark?.private === true ? 'yes' : 'no',
    status: isUnavailable(raw) ? 'unavailable' : '',
  };
}

/**
 * 小说的封面地址。
 *
 * 收藏列表和作者作品列表里，小说的 `url` 字段就是封面图（i.pximg.net 的
 * `novel-cover-master`），不是作品页；作品页地址由 pid 自己拼。
 *
 * `/c/600x600/` 只是 CDN 的缩放档。去掉这一段拿到的才是 master 原图
 * （实测一张 640×900），下载封面一律用这个最高分辨率。
 */
export function novelCoverUrl(rawUrl) {
  const value = String(rawUrl ?? '');
  if (!/^https:\/\/i\.pximg\.net\/(?:c\/[^/]+\/)?novel-cover-master\//.test(value)) return '';
  return value.replace(/^https:\/\/i\.pximg\.net\/c\/[^/]+\//, 'https://i.pximg.net/');
}

/**
 * 小说侧的形状又不一样：有 textCount（字数）和 bookmarkCount，但没有 pageCount，
 * 也没有 width/height。语言字段 language 对区分中/日/英文小说很有用。
 */
export function normalizeNovel(raw, bookmark) {
  const pid = String(raw.id ?? bookmark?.id ?? '');
  if (!pid) return null;

  return {
    pid,
    bid: bookmarkId(bookmark),
    type: 'novel',
    ...seriesFields(raw),
    title: raw.title ?? '',
    // 接口给的是 HTML 片段（<br />、<a>、`&#44;` 这类实体），入库前统一转纯文本
    description: htmlToText(raw.description),
    author: raw.userName ?? '',
    author_id: String(raw.userId ?? ''),
    // 统一成 UTC 毫秒；接口没给日期时留 undefined，读出来就是「没有日期」
    published: publishedMsOf(raw.createDate ?? raw.uploadDate),
    text_length: raw.textCount ?? raw.wordCount ?? '',
    language: raw.language ?? '',
    tags: extractTags(raw.tags),
    x_restrict: raw.xRestrict ?? 0,
    ai_type: raw.aiType ?? '',
    private_bookmark: bookmark?.private === true ? 'yes' : 'no',
    status: isUnavailable(raw) ? 'unavailable' : '',
    // 封面图地址（master 档）；没有自定义封面的作品这里是空的
    cover_url: novelCoverUrl(raw.url),
  };
}
