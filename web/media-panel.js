/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 只返回存储面板的标题和 HTML。刷新、点击确认与实际任务都在 app.js。
function createMediaPanel(TRASH_ICON) {
  const units = ['KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    if (bytes < 1024) return `${Math.trunc(bytes)} B`;
    // 同 Windows StrFormatByteSizeW：从 KB 起满 1000 就换单位，仍按 1024 换算。
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    const digits = value < 10 ? 2 : value < 100 ? 1 : 0;
    const scale = 10 ** digits;
    const truncated = Math.trunc(value * scale) / scale;
    return `${truncated.toFixed(digits)} ${units[unit]}`;
  }

  /**
   * 数据库行尾那枚「整理」图标：两条向内收的箭头（`><`），表示把散在空闲页里的东西挤到一起。
   * 不用垃圾桶 —— 它不删任何数据。
   *
   * 2026-12-09 从「上下↕」换成「左右↔」：横向箭头在 13px 下更像「压紧」，也不容易和排序箭头混。
   * 两个箭头顶端留 0.6 的缝（7.7 / 8.3）：真让顶尖相接，缩到 13px 会糊成一个实心菱形。
   */
  const VACUUM_ICON =
    '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M1.4 7.2h2.6V5.4L7.7 8l-3.7 2.6V8.8H1.4zM14.6 7.2h-2.6V5.4L8.3 8l3.7 2.6V8.8h2.6z"/></svg>';
  /* 表格样的一行：色点 / 名称 / 文件数 / 压缩率 / 总大小 / 操作。
   * 列宽写在 CSS 的 grid-template-columns 里，所有行共用同一套 —— 这是「对齐」的唯一来源；
   * 列标题不显示，靠名字自己说明。 */
  const num = (value) => Number(value || 0).toLocaleString('zh-CN');

  /* 压缩率：压缩后 ÷ 原始，一位小数。样本没覆盖到全部压缩档就加 ~ ——
   * 原图那行的数字是「磁盘上还剩几张」，清完原图会掉到 0，拿它当判据就不准了，
   * 所以按「量过的样本」和「压缩档总数」比。 */
  const ratioOf = (ratio, sample, total) => {
    if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '';
    return `${sample === total ? '' : '~'}${(ratio * 100).toFixed(1)}%`;
  };

  const row = ({ name, files, ratio = '', size, act = '', color = '', title = '', dim = false }) =>
    `<div class="dl-media-row${dim ? ' dim' : ''}"${title ? ` title="${title}"` : ''}>` +
    (color
      ? `<i class="dl-media-dot" style="background:${color}"></i>`
      : '<i class="dl-media-dot blank"></i>') +
    `<span class="dl-name${ratio ? '' : ' wide'}">${name}</span>` +
    (ratio ? `<span class="dl-num dl-ratio">${ratio}</span>` : '') +
    `<span class="dl-num">${files}</span>` +
    `<span class="dl-num">${size}</span>` +
    `<span class="dl-media-act">${act}</span></div>`;
  const clean = (kind, title, enabled) =>
    `<button class="dl-media-clean" data-clean="${kind}" title="${title}"${enabled ? '' : ' disabled'}>${TRASH_ICON}</button>`;
  // 分区标题；split 在标题上方画分隔线（第一个分区不需要）
  const sub = (name, split = false) =>
    `<div class="dl-media-sub${split ? ' split' : ''}">${name}</div>`;
  function databaseRow(db) {
    /* 数据库行的 tooltip。预估回收量来自服务端扫 dbstat 算的真实内容体积 ——
     * 比「空闲页数」准得多：删掉的行常常只让页半空，整页进 freelist 的只是少数。
     * 估算不可用（老后端 / 没编 DBSTAT）时退回原来的空闲页说法。 */
    const dbEstKnown = typeof db.estimatedReclaim === 'number';
    const dbReclaimHint = dbEstKnown
      ? Number(db.estimatedReclaim) > 0
        ? `；VACUUM 预计回收约 ${formatBytes(db.estimatedReclaim)}（重建后约 ${formatBytes(db.estimatedAfter)}）`
        : '；VACUUM 现在回收不到东西'
      : db.freePages
        ? '，VACUUM 能把这些空页还回来'
        : '，VACUUM 现在回收不到东西';
    const dbTitle =
      `data/PERView.db（含 WAL / SHM 三个文件）` +
      (db.pages ? `；共 ${db.pages} 页，空闲页 ${db.freePages ?? 0}` : '') +
      (db.pages ? dbReclaimHint : '');

    /* 数据库行尾那枚「整理」按钮。判据是**预计回收量**而不是空闲页数：
     * 删掉的行往往只让页半空，整页进 freelist 的只是一小部分，光看 freelist
     * 会把「能省 60 MB」误判成「没东西可收」。
     * 预计省不出 1 MB 就压暗 —— 重写一遍整个库要占满主线程好几秒，不值。 */
    const dbReclaim = Number(db.estimatedReclaim) || 0;
    const dbVacuumEnabled = dbReclaim >= 1024 * 1024;
    const dbVacuumBtn =
      `<button class="dl-media-vacuum" data-vacuum="1" title="${
        dbVacuumEnabled
          ? `重写整个库以回收空闲页，预计能省出约 ${formatBytes(dbReclaim)}；期间界面会停住几秒`
          : '没有值得回收的空间（不足 1 MB），VACUUM 只会白重写一遍'
      }"${dbVacuumEnabled ? '' : ' disabled'}>${VACUUM_ICON}</button>`;
    return row({
      name: '数据库',
      // files 是后加的字段：老后端没这个值就先留空，别在格子里写个 0
      files: db.files ? num(db.files) : '',
      size: formatBytes(db.bytes ?? 0),
      color: 'var(--seg-db)',
      act: dbVacuumBtn,
      title: dbTitle,
    });
  }

  function cleanupRows(quality, orphan) {
    const groups = [quality.redundantMain, quality.redundantCover, quality.redundantThumbs];
    const redundantFiles = groups.reduce((sum, group) => sum + (group?.files ?? 0), 0);
    const redundantBytes = groups.reduce((sum, group) => sum + (group?.bytes ?? 0), 0);
    const rows = [
      row({
        name: '低质量旧版本',
        files: num(redundantFiles),
        size: formatBytes(redundantBytes),
        dim: redundantFiles === 0,
        act: clean(
          'cleanup-low-quality',
          '每个页面/封面只保留最高质量的主图与缩略图，删除更低版本；不会删唯一一份',
          redundantFiles > 0,
        ),
        title: '同一页同时有多档质量时只有最高档会被显示；这里是可清理的旧档（主图 + 封面 + 缩略图）',
      }),
    ];
    // 这两行与主表有重叠，不再重复计入总字节数。
    if (orphan) {
      rows.push(
        row({
          name: '所有账号均未收藏的作品',
          // files 是后加的字段：老后端没这个值就先留空，别在格子里写个 0
          files: orphan.files ? num(orphan.files) : '',
          size: formatBytes(orphan.bytes ?? 0),
          act: clean(
            'cleanup-unbookmarked',
            '删除这些作品的本地文件：原图、压缩版、缩略图、动图包与视频、小说文本与封面，无法撤销',
            (orphan.works ?? 0) > 0,
          ),
          title: `${orphan.works ?? 0} 件作品 / ${orphan.pages ?? 0} 页，保留有历史收藏或标为失效的作品，仅删除本次预览中的文件`,
        }),
      );
    }
    return [sub('可清理项', true), ...rows];
  }

  function imageRows(info, animated) {
    const original = animated ? info.zips : info.originals;
    const compressed = animated ? info.videos : info.compressed;
    const cleaned = info.cleanedOriginals;
    const unit = animated ? 'files' : 'pages';
    const estimated = Number(animated ? cleaned?.estimatedFiles : cleaned?.estimatedPages) || 0;
    const count = original?.[unit] ?? 0;
    const total = compressed?.[unit] ?? 0;
    const sample = info.ratioPages ?? 0;
    const cleanButton = animated
      ? clean('cleanup-ugoira', '删除「已经有视频」的动图 zip，视频保留、照样能看，无法撤销', count > 0)
      : clean('cleanup', '删除「已有压缩版」的页的原图，压缩版保留，无法撤销', count > 0);
    let cleanedTitle = animated
      ? '这些作品的 zip 已经清掉了；体积是当初那包 zip 的大小'
      : '这些页的原图下载过、压缩后清掉了；体积是当初扔掉的量';
    if (estimated > 0) {
      cleanedTitle += animated
        ? `。其中 ${num(estimated)} 包还没记过大小，按已有 zip 与视频的比例估算`
        : `。其中 ${num(estimated)} 页还没量过精确大小，按已量过的平均压缩率估算 —— 跑完「补原图大小」后会变成精确值`;
    }
    const basis = animated ? '组已编码的动图' : '页记录下来的原图大小';
    return [
      sub(animated ? '动图' : '插画·漫画', animated),
      row({
        name: '原图', files: num(count), size: formatBytes(original?.bytes ?? 0), act: cleanButton,
        color: animated ? 'var(--seg-ugoira)' : 'var(--seg-orig)',
        title: animated ? '' : '磁盘上现存的原图。压缩率用的是下载时记进库的大小，清掉也不会让比例失真',
      }),
      row({
        name: '已清理的原图', files: num(cleaned?.[unit] ?? 0), dim: true, title: cleanedTitle,
        size: (estimated > 0 ? '~' : '') + formatBytes(cleaned?.bytes ?? 0),
      }),
      row({
        name: '压缩', files: num(total), size: formatBytes(compressed?.bytes ?? 0),
        color: animated ? 'var(--seg-video)' : 'var(--seg-avif)',
        ratio: ratioOf(info.ratio, sample, total),
        title: info.ratio == null ? '' : `压缩后占原图的 ${(info.ratio * 100).toFixed(1)}%，基于 ${sample} ${basis}`,
      }),
    ];
  }

  return function render(stats) {
    const still = stats.static ?? {};
    const animated = stats.ugoira ?? {};

    const ugoiraBytes = animated.zips?.bytes ?? 0;
    const videoBytes = animated.videos?.bytes ?? 0;
    const thumbBytes = stats.thumbs?.bytes ?? 0;
    const novelTextBytes = stats.novels?.bytes ?? 0;
    const novelCoverBytes = stats.novels?.covers?.bytes ?? 0;
    const illustrationBytes = stats.novels?.illustrations?.bytes ?? 0;
    const novelBytes = novelTextBytes + novelCoverBytes + illustrationBytes;
    const db = stats.database ?? {};
    const quality = stats.quality ?? {};
    /* 堆叠条：分段顺序和下面的行完全一致，颜色在各行行首再点一次。
     * 段宽用 flex 按字节数分，几十 MB 的小说会细成一条缝 —— 给个 2px 下限别让它消失。 */
    const segs = [
      { name: '插画原图', bytes: still.originals?.bytes ?? 0, color: 'var(--seg-orig)' },
      { name: '插画压缩', bytes: still.compressed?.bytes ?? 0, color: 'var(--seg-avif)' },
      { name: '动图原图', bytes: ugoiraBytes, color: 'var(--seg-ugoira)' },
      { name: '动图压缩', bytes: videoBytes, color: 'var(--seg-video)' },
      { name: '小说', bytes: novelBytes, color: 'var(--seg-novel)' },
      { name: '缩略图', bytes: thumbBytes, color: 'var(--seg-thumb)' },
      { name: '数据库', bytes: db.bytes ?? 0, color: 'var(--seg-db)' },
    ];
    const total = segs.reduce((acc, seg) => acc + seg.bytes, 0);
    const title = total > 0 ? `共 ${formatBytes(total)}` : '';
    const bar =
      total > 0
        ? '<div class="dl-media-bar">' +
          segs
            .filter((seg) => seg.bytes > 0)
            .map(
              (seg) =>
                `<i style="flex:${seg.bytes} 0 0;background:${seg.color}" title="${seg.name} ${formatBytes(seg.bytes)}"></i>`,
            )
            .join('') +
          '</div>'
        : '';
    const lines = [
      bar,
      ...imageRows(still, false),
      ...imageRows(animated, true),
      sub('小说', true),
      row({
        name: '文本',
        files: num(stats.novels?.files ?? 0),
        size: formatBytes(novelTextBytes),
        color: 'var(--seg-novel)',
      }),
      row({
        name: '封面',
        files: num(stats.novels?.covers?.files ?? 0),
        size: formatBytes(novelCoverBytes),
        color: 'var(--seg-novel)',
        title: '小说封面：跟随「保留原图」选项存原图或 AVIF；缩略图在下面那行一起算',
      }),
      row({
        name: '上传插图',
        files: num(stats.novels?.illustrations?.files ?? 0),
        size: formatBytes(illustrationBytes),
        color: 'var(--seg-novel)',
        title: '小说内手动补取的上传插图，跨账号共享，未纳入批量清理。引用作品的图片计入插画',
      }),
      // 缩略图与数据库不归上面任何一类：缩略图是跨分类的派生档，库是元数据本身
      sub('其他', true),
      row({
        name: '缩略图',
        files: num(stats.thumbs?.files ?? 0),
        size: formatBytes(thumbBytes),
        color: 'var(--seg-thumb)',
        title: '作品缩略图与动图海报，删掉会在浏览时按需重建；作者头像缓存不算在这里',
      }),
      databaseRow(db),
      ...cleanupRows(quality, stats.unbookmarked),
    ];
    return { title, html: lines.join('') };
  };
}
