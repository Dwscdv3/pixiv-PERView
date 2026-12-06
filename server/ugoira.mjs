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
 * 动图（ugoira）：把 pixiv 给的帧序列 zip 编码成 AV1 视频。
 *
 * 为什么不是「解出一堆 jpg 直接看」：pixiv 的 zip 没有播放器能直接循环，
 * 而且每帧的停留时间只在 ugoira_meta 里，散着放会丢掉节奏。
 *
 * 容器用 MP4：AV1 + MP4 在 Chrome / Edge / Firefox 都能直接 <video> 播放，
 * 比 WebM 的体积和兼容性都稳一些。
 *
 * 编码器固定 libsvtav1：libaom 在同画质下慢一个数量级，动图几十上百帧，
 * 差异非常明显。ffmpeg 本体需要带 libsvtav1 —— 系统 PATH 里那个很可能没有
 * （比如 ImageMagick 自带的 4.2.3），所以启动时会逐个探测候选，找不到就报一句人话。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import yauzl from 'yauzl';

/** 默认画质：CRF 45。动图帧间冗余大，比静态图更适合压狠一点。 */
export const DEFAULT_CRF = 45;
export const DEFAULT_PRESET = 6;
/** ugoira_meta 拿不到时的兜底帧时长（pixiv 最常见的 100ms）。 */
const FALLBACK_DELAY_MS = 100;
/** 单帧停留时间的安全区间：太短浏览器会当成坏时间戳，太长多半是元数据出错。 */
const MIN_DELAY_MS = 10;
const MAX_DELAY_MS = 2000;

export class UgoiraError extends Error {}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * 跑一个进程并收集输出；非 0 退出就抛，附带 stderr 尾部（ffmpeg 的报错都在那儿）。
 *
 * `onStdout(text)` 是给 `-progress pipe:1` 用的：ffmpeg 会把进度以 key=value 块打到
 * stdout，我们要边跑边读，不能等进程结束才看。
 */
export function runProcess(command, args, { timeoutMs = 10 * 60 * 1000, onStdout } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true });
    } catch (err) {
      reject(new UgoiraError(`无法启动 ${command}：${err.message}`));
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new UgoiraError(`${path.basename(command)} 超时（${Math.round(timeoutMs / 1000)} 秒）`));
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      onStdout?.(text);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new UgoiraError(`无法运行 ${command}：${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new UgoiraError(`${path.basename(command)} 退出码 ${code}：${stderr.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

/**
 * 找一个带 libsvtav1 的 ffmpeg。
 *
 * 顺序：配置里写死的 → 环境变量 → `where/which` 列出的所有 → PATH 里的 `ffmpeg`
 * → 几个常见安装位置。每个都要真跑一次 `-encoders` 确认有 libsvtav1，
 * 否则 encoder 名字对了、跑起来还是报 Unknown encoder。
 */
export async function resolveFfmpeg(configured = '', { timeoutMs = 8000 } = {}) {
  const candidates = [];
  const push = (value) => {
    const trimmed = String(value ?? '').trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };

  push(configured);
  push(process.env.FFMPEG_PATH);

  if (process.platform === 'win32') {
    try {
      const { stdout } = await runProcess('where', ['ffmpeg'], { timeoutMs: 4000 });
      for (const line of stdout.split(/\r?\n/)) push(line);
    } catch {
      /* 没装或不在 PATH */
    }
    // 常见的便携版位置：用户机器上 ffmpeg 6 常常单独放一份，PATH 里反而是 ImageMagick 自带的旧版
    push('C:\\Standalone\\ffmpeg.exe');
    push('C:\\ffmpeg\\bin\\ffmpeg.exe');
  } else {
    try {
      const { stdout } = await runProcess('which', ['-a', 'ffmpeg'], { timeoutMs: 4000 });
      for (const line of stdout.split(/\r?\n/)) push(line);
    } catch {
      /* 忽略 */
    }
    push('/usr/local/bin/ffmpeg');
    push('/opt/homebrew/bin/ffmpeg');
  }
  push('ffmpeg');

  const tried = [];
  for (const candidate of candidates) {
    try {
      const { stdout, stderr } = await runProcess(candidate, ['-hide_banner', '-encoders'], { timeoutMs });
      const listing = `${stdout}\n${stderr}`;
      if (/\blibsvtav1\b/.test(listing)) return { path: candidate, tried };
      tried.push({ path: candidate, reason: '没有 libsvtav1' });
    } catch (err) {
      tried.push({ path: candidate, reason: err.message.slice(0, 120) });
    }
  }

  const detail = tried.map((item) => `${item.path}（${item.reason}）`).join('；');
  throw new UgoiraError(
    `没找到带 libsvtav1 的 ffmpeg。装一个 ffmpeg 6+（gyan.dev 的 full build 即可），` +
      `然后在配置面板「动图」里把 ffmpeg 路径填上。试过：${detail || '（无候选）'}`,
  );
}

/**
 * 解压 zip 里的帧。只取图片，目录项与隐藏文件跳过。
 * 返回按文件名排序后的帧路径（ugoira 的帧名就是 000000.jpg 这种定长序号，排序即顺序）。
 */
export async function extractFrames(zipPath, outDir) {
  await fsp.rm(outDir, { recursive: true, force: true });
  await fsp.mkdir(outDir, { recursive: true });

  const zipfile = await yauzl.openPromise(zipPath, { lazyEntries: true });
  const written = [];

  for await (const entry of zipfile.eachEntry()) {
    if (entry.fileName.endsWith('/')) continue;
    if (/^__MACOSX\//.test(entry.fileName)) continue;

    const base = path.basename(entry.fileName);
    if (!/\.(jpe?g|png|webp|gif|bmp)$/i.test(base)) continue;

    const buffer = await zipfile.openReadStreamPromise(entry);
    const target = path.join(outDir, base);
    await fsp.writeFile(target, buffer);
    written.push(target);
  }

  written.sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'en'));
  if (written.length === 0) throw new UgoiraError('这个 zip 里没有图片帧');
  return written;
}

/**
 * 把 ugoira_meta 的帧时长对齐到实际解出来的帧文件上。
 *
 * 正常情况下 meta.frames 与 zip 里的帧一一对应；对不上（改名、缺帧）时宁可用
 * 统一 100ms，也不要张冠李戴 —— 节奏错了比节奏平更难看。
 */
export function normalizeDelays(metaFrames, frameNames) {
  const byName = new Map();
  for (const frame of Array.isArray(metaFrames) ? metaFrames : []) {
    const name = String(frame?.file ?? '');
    const delay = Number(frame?.delay);
    if (name && Number.isFinite(delay)) byName.set(path.basename(name), delay);
  }

  let matched = 0;
  const delays = frameNames.map((name) => {
    const delay = byName.get(path.basename(name));
    if (Number.isFinite(delay)) {
      matched += 1;
      return clamp(delay, MIN_DELAY_MS, MAX_DELAY_MS);
    }
    return FALLBACK_DELAY_MS;
  });

  const coverage = frameNames.length > 0 ? matched / frameNames.length : 0;
  if (coverage < 0.5) {
    return { delays: frameNames.map(() => FALLBACK_DELAY_MS), coverage, uniform: true };
  }
  return { delays, coverage, uniform: coverage < 1 };
}

/** ffmpeg 的 concat demuxer 用单引号包路径，路径里的单引号要转义。 */
function quoteConcatPath(filePath) {
  return `'${filePath.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

/** 生成 concat 清单：每帧一行 file + duration，最后一帧重复一次以撑住它的时长。 */
export async function writeConcatList(framePaths, delays, listPath) {
  const lines = ['ffconcat version 1.0'];
  for (let i = 0; i < framePaths.length; i += 1) {
    lines.push(`file ${quoteConcatPath(framePaths[i])}`);
    lines.push(`duration ${(delays[i] / 1000).toFixed(3)}`);
  }
  lines.push(`file ${quoteConcatPath(framePaths[framePaths.length - 1])}`);
  await fsp.writeFile(listPath, `${lines.join('\n')}\n`, 'utf8');
}

/**
 * 编码一条动图。
 *
 * 临时帧目录用 `<tmpRoot>/ugoira-<pid>`，编完就删 —— 一个 100 帧的动图解出来
 * 几十 MB，154 个留着不动很快就上 GB。
 */
export async function encodeUgoira({
  pid,
  zipPath,
  meta,
  videoPath,
  posterPath,
  tmpRoot,
  ffmpegPath,
  crf = DEFAULT_CRF,
  preset = DEFAULT_PRESET,
  onProgress = null,
}) {
  if (!fs.existsSync(zipPath)) throw new UgoiraError('还没下载这个动图的 zip');

  const workDir = path.join(tmpRoot, `ugoira-${pid}`);
  const frames = await extractFrames(zipPath, workDir);
  const frameNames = frames.map((file) => path.basename(file));

  const metaFrames = Array.isArray(meta?.frames) ? meta.frames : [];
  const { delays, coverage, uniform } = normalizeDelays(metaFrames, frameNames);
  const durationMs = delays.reduce((sum, value) => sum + value, 0);

  const listPath = path.join(workDir, 'frames.ffconcat');
  await writeConcatList(frames, delays, listPath);

  await fsp.mkdir(path.dirname(videoPath), { recursive: true });
  const tmpVideo = `${videoPath}.tmp.mp4`;

  // 进度按「已编到的时间 / 总时长」算。ffmpeg 的 -progress 会定期吐一块 key=value，
  // out_time_us 是微秒；老版本只给同义但名字叫 out_time_ms 的字段，两个都认。
  // 第一块常带一个 int64 下限的负值，直接丢掉。
  const totalUs = Math.max(1, durationMs * 1000);
  let reported = 0;
  const report = (ratio) => {
    const value = Math.max(0, Math.min(1, ratio));
    if (value <= reported) return;
    reported = value;
    onProgress?.(value);
  };
  onProgress?.(0);

  try {
    await runProcess(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        // 帧时长是逐帧给的，必须走可变帧率；否则 ffmpeg 会把它当成恒定 25fps 重采样
        '-fps_mode',
        'vfr',
        '-vf',
        'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-c:v',
        'libsvtav1',
        '-preset',
        String(preset),
        '-crf',
        String(crf),
        '-pix_fmt',
        'yuv420p',
        // 动画向调优：主观画质优先，别为 PSNR 把细节磨平
        '-svtav1-params',
        'tune=0',
        '-an',
        '-movflags',
        '+faststart',
        // 进度走 stdout（机器可读），stderr 留给报错
        '-progress',
        'pipe:1',
        '-nostats',
        tmpVideo,
      ],
      {
        onStdout: (text) => {
          const matches = text.match(/out_time_(?:us|ms)=(-?\d+)/g);
          if (!matches) return;
          const last = matches[matches.length - 1];
          const us = Number(last.slice(last.indexOf('=') + 1));
          if (!Number.isFinite(us) || us < 0) return;
          // 收尾那一下留给 end 之后统一报 1，避免编码器内部提前跳到 100%
          report(Math.min(0.99, us / totalUs));
        },
      },
    );
  } catch (err) {
    await fsp.rm(tmpVideo, { force: true }).catch(() => {});
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  // 先写 tmp 再改名：中途失败不能留下半截 mp4 被当成「已编码」
  await fsp.rename(tmpVideo, videoPath);
  report(1);
  const stat = await fsp.stat(videoPath);

  // 首帧当封面：网格与面板都用它，省得再解一次视频
  try {
    await fsp.mkdir(path.dirname(posterPath), { recursive: true });
    await runProcess(ffmpegPath, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      posterPath,
    ]);
  } catch {
    // 封面失败不影响视频本身，卡片会退化成占位图
  }

  await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});

  return {
    videoPath,
    posterPath: fs.existsSync(posterPath) ? posterPath : null,
    bytes: stat.size,
    frames: frameNames.length,
    durationMs,
    crf,
    preset,
    // 元数据覆盖不全时界面可以标一句「部分帧按 100ms」
    delaysReliable: !uniform && coverage === 1,
    coverage,
  };
}
