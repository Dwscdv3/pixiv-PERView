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
 * 多账号仓库与「按用户分目录」的路径规则。
 *
 * 账号库放在 `.secrets/accounts.json`（和 cookies.txt 同级的私密目录，已被 gitignore），
 * 形如：
 *   {
 *     "format": "PERView/accounts/1",
 *     "current": "1234567",
 *     "legacyMigrated": true,
 *     "accounts": [{ "uid": "1234567", "name": "静瑶", "cookie": "PHPSESSID=..." }]
 *   }
 *
 * 为什么用 pixiv uid 当数据目录名：数字稳定且唯一。昵称会改、handle 会重名，
 * 一旦拿来当目录名，改个名就得连目录一起搬，还会和「同一个人的两套数据」混起来。
 *
 * 分目录的范围（用户 2026-11-30 明确）：收藏 JSON、标签组、标签缓存。
 * 不分的：images/（图片按 pid 存，跨账号天然共用）、viewer-settings.json（纯界面偏好）、
 * guard-state.json（每日额度共用一个账本）。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * 账号库的格式签名。读取时不校验它（字段本身已经足够判断），写入一律写新值，
 * 所以旧名（dollery/accounts/1、小写 perview/accounts/1）的文件在下次保存时自然换成新值。
 */
export const ACCOUNTS_FORMAT = 'PERView/accounts/1';

/** 账号库文件路径。 */
export function accountsFilePath(root) {
  return path.join(root, '.secrets', 'accounts.json');
}

/**
 * cookie 归一化：一行一个 cookie、以 # 开头的是注释，拼成 `a=b; c=d`。
 *
 * 读 cookies.txt 的规则（一行一个 cookie、# 开头是注释）统一在这里，
 * 别在别处再抄一份 —— 同一个文件两种解读迟早会分叉。
 */
export function normalizeCookieText(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .join('; ');
}

export function emptyAccounts() {
  return { format: ACCOUNTS_FORMAT, current: '', accounts: [], legacyMigrated: false };
}

/**
 * 读账号库。文件不存在、解析失败、字段不合法时一律退回空库，
 * 并把坏条目丢掉（宁可少一个账号，也不要带着一条 user_id 是乱码的账号去切目录）。
 */
export async function readAccounts(root) {
  let raw;
  try {
    raw = await fsp.readFile(accountsFilePath(root), 'utf8');
  } catch {
    return emptyAccounts();
  }

  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    return emptyAccounts();
  }

  const accounts = [];
  const seen = new Set();
  for (const item of Array.isArray(doc?.accounts) ? doc.accounts : []) {
    if (!item || typeof item !== 'object') continue;
    const uid = String(item.uid ?? '').trim();
    const cookie = normalizeCookieText(item.cookie ?? '');
    // pixiv 的 uid 一定是数字；不合法就跳过，否则会拼出 data/undefined 这种目录
    if (!/^\d+$/.test(uid) || !cookie || seen.has(uid)) continue;
    seen.add(uid);
    accounts.push({
      uid,
      name: String(item.name ?? '').trim() || uid,
      cookie,
      // 上一次请求明确报了未登录 / cookie 失效时置 true；任何一次正常返回都会清掉。
      // 存在账号库里是为了重启后界面上还能看到「Cookie 已失效」。
      invalid: Boolean(item.invalid),
      invalidAt: Number(item.invalidAt) || 0,
    });
  }

  const current = accounts.some((item) => item.uid === String(doc?.current ?? ''))
    ? String(doc.current)
    : '';

  return {
    format: ACCOUNTS_FORMAT,
    current,
    accounts,
    legacyMigrated: Boolean(doc?.legacyMigrated),
  };
}

/** 原子写账号库（临时文件 + rename），权限尽量收紧到仅本人可读。 */
export async function writeAccounts(root, doc) {
  const file = accountsFilePath(root);
  await fsp.mkdir(path.dirname(file), { recursive: true });

  const payload = {
    format: ACCOUNTS_FORMAT,
    current: String(doc?.current ?? ''),
    legacyMigrated: Boolean(doc?.legacyMigrated),
    accounts: (Array.isArray(doc?.accounts) ? doc.accounts : []).map((item) => ({
      uid: String(item.uid),
      name: String(item.name ?? item.uid),
      cookie: String(item.cookie ?? ''),
      invalid: Boolean(item.invalid),
      invalidAt: Number(item.invalidAt) || 0,
    })),
  };

  const temp = `${file}.tmp`;
  await fsp.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await fsp.rename(temp, file);
}

/** 某个账号的全部落盘位置。所有「数据跟着账号走」的路径都从这里出。 */
export function userPaths(root, uid) {
  const key = String(uid);
  const dataDir = path.join(root, 'data', key);
  return {
    dataDir,
    cacheDir: path.join(root, '.cache', key),
    tagGroups: path.join(dataDir, 'tag-groups.json'),
    output: {
      illustPublic: path.join(dataDir, 'bookmarks-illust.json'),
      illustPrivate: path.join(dataDir, 'bookmarks-illust-private.json'),
      novelPublic: path.join(dataDir, 'bookmarks-novel.json'),
      novelPrivate: path.join(dataDir, 'bookmarks-novel-private.json'),
    },
  };
}

/**
 * 把运行时配置里的输出路径 / 标签缓存目录改成某个账号的。
 *
 * 只改内存里的 state.config，**不写回 config.json** —— 配置文件里仍然保留
 * 相对的默认值（data/bookmarks-*.json），换账号时由这里重新算一遍。
 * 查看器与迁移脚本都调它，不会各有一套路径规则。
 */
export function applyUserDataDir(config, root, uid) {
  if (!config || !uid) return config;
  const paths = userPaths(root, uid);
  config.output = { ...config.output, ...paths.output };
  config.bookmarkTags = { ...config.bookmarkTags, cacheDir: paths.cacheDir };
  return config;
}

/** 确保账号的 data/ 与 .cache/ 目录存在。 */
export async function ensureUserDirs(root, uid) {
  const paths = userPaths(root, uid);
  await fsp.mkdir(paths.dataDir, { recursive: true });
  await fsp.mkdir(paths.cacheDir, { recursive: true });
}

/** 旧版平铺在 data/ 与 .cache/ 根下的文件。viewer-settings.json 不在此列（共用）。 */
const LEGACY_DATA_FILE = /^(bookmarks-.*\.json(\..+)?|tag-groups\.json(\..+)?)$/;
const LEGACY_CACHE_FILE = /^tags-.*\.json$/;

async function listFiles(dir, test) {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile() && test(entry.name)).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** 搬一个文件；目标已存在就跳过（绝不覆盖已经归位的数据）。 */
async function moveFile(from, to, log) {
  try {
    await fsp.access(to);
    log(`      跳过：${path.basename(to)} 已存在`);
    return false;
  } catch {
    // 目标不存在，继续
  }

  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.rename(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    // 跨盘（data 与临时目录不同卷）时退化成复制 + 删除
    await fsp.copyFile(from, to);
    await fsp.unlink(from);
  }
  return true;
}

/**
 * 一次性迁移：把旧版平铺在 `data/` 根下的收藏 JSON、标签组，以及 `.cache/` 根下的
 * 标签缓存，搬进 `data/<uid>/` 与 `.cache/<uid>/`。
 *
 * 只搬不删：目标已有同名文件时跳过。返回 remaining，让调用方决定要不要打
 * legacyMigrated 标记（还剩东西就不能标，下次启动还要再挪一次）。
 */
export async function migrateLegacyData(root, uid, log = () => {}) {
  const dataRoot = path.join(root, 'data');
  const cacheRoot = path.join(root, '.cache');
  const paths = userPaths(root, uid);

  await fsp.mkdir(paths.dataDir, { recursive: true });

  const moved = [];
  for (const name of await listFiles(dataRoot, (n) => LEGACY_DATA_FILE.test(n))) {
    if (await moveFile(path.join(dataRoot, name), path.join(paths.dataDir, name), log)) {
      moved.push(`data/${name}`);
    }
  }
  for (const name of await listFiles(cacheRoot, (n) => LEGACY_CACHE_FILE.test(n))) {
    if (await moveFile(path.join(cacheRoot, name), path.join(paths.cacheDir, name), log)) {
      moved.push(`.cache/${name}`);
    }
  }

  const remaining =
    (await listFiles(dataRoot, (n) => LEGACY_DATA_FILE.test(n))).length +
    (await listFiles(cacheRoot, (n) => LEGACY_CACHE_FILE.test(n))).length;

  return { moved, remaining, dataDir: paths.dataDir };
}
