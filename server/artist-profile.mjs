/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ensureArtist, inTransaction, updateArtist } from '../src/db.mjs';

/** 只取 UID，始终通过 pixiv 客户端查资料，不直接请求用户粘贴的链接。 */
export function artistIdFromInput(input) {
  if (typeof input !== 'string' || input.length > 1024) return null;
  const value = input.trim();
  if (/^[1-9]\d{0,15}$/.test(value)) return value;
  const url = URL.parse(value);
  if (!url || !/^https?:$/.test(url.protocol) || !/^(?:www\.)?pixiv\.net$/.test(url.hostname)) return null;
  return url.pathname.match(/^\/(?:[a-z]{2}\/)?users\/([1-9]\d{0,15})(?:\/|$)/i)?.[1] ?? null;
}

/** full=1 才有简介与联系方式。缺失的社交链接写空串。 */
export function artistProfileFields(body) {
  const name = String(body?.name ?? '').trim();
  const link = (key) => String(body?.social?.[key]?.url ?? '');
  return {
    ...(name ? { name } : {}),
    bio: String(body?.comment ?? ''),
    webpage: String(body?.webpage ?? '').trim(),
    twitter: link('twitter'),
    instagram: link('instagram'),
    pawoo: link('pawoo'),
    profile_at: new Date().toISOString(),
  };
}

export async function addArtist(input, { db, client, guard, getArtists, current }) {
  const id = artistIdFromInput(input);
  if (!id) throw Object.assign(new Error('请输入有效的作者 UID 或 pixiv 主页链接'), { status: 400 });
  function checkAccount() {
    if (!current()) throw Object.assign(new Error('账号已变更，请重新添加'), { status: 409 });
  }
  function existing() {
    const row = getArtists().get(id);
    return row && { added: false, artist_id: id, name: row.name || '#' + id };
  }
  checkAccount();
  const known = existing();
  if (known) return known;

  await guard.assertAllowed();
  checkAccount();
  let body;
  try {
    body = await client.ajax('/ajax/user/' + id, { full: 1, lang: 'zh' }, { fast: true });
  } finally {
    await guard.bump({ requests: 1 });
    checkAccount();
  }
  // 等待期间，同步关注可能已替换整份作者索引，或另一个窗口已添加此人。
  const addedElsewhere = existing();
  if (addedElsewhere) return addedElsewhere;
  if (String(body?.userId) !== id || typeof body.name !== 'string' || !body.name.trim()) {
    throw Object.assign(new Error('未能核实作者资料，请检查 UID'), { status: 502 });
  }
  const fields = artistProfileFields(body);
  inTransaction(db, () => {
    ensureArtist(db, id, fields.name);
    updateArtist(db, id, fields);
  });
  getArtists().set(id, { artist_id: id, ...fields, avatar: '', cursor: '', last_sync: '', next_check_at: '' });
  return { added: true, artist_id: id, name: fields.name };
}
