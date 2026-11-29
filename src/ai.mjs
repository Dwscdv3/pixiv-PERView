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
 * LLM 翻译：目前只接 Google AI Studio（官方 SDK @google/genai）。
 *
 * 为什么只留一家：翻译是这个工具里唯一的联网 AI 能力，多接一家就多一套 key、
 * 一套错误语义、一套限额说明，收益却只是「换一家可能更便宜」。等真有需要再拆。
 *
 * 模型默认 gemma-4-31b-it —— Gemma 4 的 31B 指令版，Google 官方托管在 Gemini API 上，
 * 免费层级可用，翻译这种任务够用。
 */
import { GoogleGenAI } from '@google/genai';
import { httpsRequest } from './http.mjs';

/** 简介可能几千字，超长截断：翻不完的部分留着原文，别把整条请求顶爆。 */
export const MAX_DESCRIPTION_CHARS = 4000;

/** 段数上限。再多就并进最后一段，免得模型输出被 maxOutputTokens 截断。 */
export const MAX_PARAGRAPHS = 60;

export class AiError extends Error {}

/**
 * 把简介切成段落。
 *
 * 优先按空行切（作者真的分段）；整篇没有空行时退化成按单换行切，
 * 否则「一首诗」会被当成一个巨大段落，译文的段落对不上原文。
 *
 * 前端也有一份同样的切分（viewer/app.js 的 splitParagraphs）——
 * 那边负责把原文和译文按段穿插，必须与这里切出同样的结果，改一处要改两处。
 */
export function splitParagraphs(text) {
  const raw = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];

  let parts = raw.split(/\n\s*\n/).map((piece) => piece.trim()).filter(Boolean);
  if (parts.length === 1 && raw.includes('\n')) {
    parts = raw.split('\n').map((piece) => piece.trim()).filter(Boolean);
  }

  if (parts.length > MAX_PARAGRAPHS) {
    const merged = parts.slice(0, MAX_PARAGRAPHS - 1);
    merged.push(parts.slice(MAX_PARAGRAPHS - 1).join('\n'));
    parts = merged;
  }

  return parts;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Gemma 4 的免费层经常撞到「high demand」的 503，隔一两秒再试往往就好了。
 * 只对可重试的上游状态退避，参数错、key 错这类问题直接抛 —— 重试只是白等。
 */
async function withTransientRetry(task, attempts = 4) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await task();
    } catch (err) {
      lastError = err;
      const retryable = /high demand|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED|\b(429|500|503)\b/i.test(
        String(err?.message ?? ''),
      );
      if (!retryable || attempt === attempts - 1) throw err;
      await sleep(2000 * (attempt + 1));
    }
  }
  throw lastError;
}

/**
 * 给官方 SDK 换一个走代理的 fetch。
 *
 * Node 自带的 fetch（undici）不认 HTTPS_PROXY，而 Google API 在国内基本必须走代理。
 * SDK 的 httpOptions.fetch 正好留了口子，于是直接接上项目里那套 httpsRequest ——
 * 它已经处理了 CONNECT 隧道、gzip/br 解压和超时，没必要为这一个请求再引入 undici。
 */
function proxyFetch(proxy) {
  return async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input);
    const method = String(init.method ?? 'GET').toUpperCase();

    const headers = {};
    const raw = init.headers;
    if (raw) {
      if (typeof raw.forEach === 'function' && !Array.isArray(raw)) {
        raw.forEach((value, key) => {
          headers[key] = value;
        });
      } else if (Array.isArray(raw)) {
        for (const [key, value] of raw) headers[key] = value;
      } else {
        Object.assign(headers, raw);
      }
    }

    let body = init.body ?? null;
    if (body !== null && typeof body !== 'string' && !Buffer.isBuffer(body)) body = String(body);

    const res = await httpsRequest(url, { method, headers, body, proxy, timeoutMs: 180000 });

    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(res.headers ?? {})) {
      if (value == null) continue;
      if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, String(item));
      else responseHeaders.set(key, String(value));
    }

    return new Response(res.body ?? '', { status: res.status, headers: responseHeaders });
  };
}

/**
 * 拼提示词。
 *
 * 输入输出都走结构化的 JSON，而不是「把标题和简介拼成一段自然语言」：
 * - 简介本来就有段落，纯文本进去模型很可能自己合并/换行，回来就对不上原文，
 *   界面上没法把原文与译文逐段穿插，只能上下各贴一大块。
 * - 要求它按「同条数、同顺序」返回段落数组，条数一致就是天然的对齐，
 *   不需要再发一次请求去拆段落 —— 一条作品始终只花一次调用。
 */
export function buildTranslatePrompt({ title, paragraphs, targetLang, extra = '' }) {
  const lang = String(targetLang || '简体中文').trim();
  const list = Array.isArray(paragraphs) ? paragraphs : [];
  const payload = JSON.stringify({ title: String(title ?? ''), paragraphs: list }, null, 1);

  const lines = [
    `把下面 Pixiv 作品的标题和简介逐段翻译成${lang}。`,
    '',
    '输入是一个 JSON 对象：title 是作品标题，paragraphs 是按顺序切好的简介段落。',
    '',
    '要求：',
    '1. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释。',
    '   格式：{"title":"…","paragraphs":["…","…"]}',
    `2. paragraphs 必须有 ${list.length} 条，顺序与输入一一对应；不要合并、拆分或增删段落。`,
    '3. 保留人名、角色名、作品名等专有名词的原文；必要时可在括号里附译名。',
    '4. 拟声词、颜文字、符号原样保留，不要翻译成文字描述。',
    '5. 原文已经是目标语言时，原样返回，不要改写。',
    '6. paragraphs 为空数组时，输出也给空数组。',
  ];

  // 用户在「编辑」里追加的提示词：放在通用要求之后、原文之前，
  // 并标明优先级，否则模型容易把它当成又一条并列规则而忽略冲突。
  const hint = String(extra ?? '').trim();
  if (hint) {
    lines.push('', '额外要求（使用者指定，与上面冲突时以本条为准）：', hint);
  }

  lines.push('', '输入：', payload);
  return lines.join('\n');
}

/**
 * 模型偶尔会裹一层 ```json，或者前后带一句话 —— 这里只负责把 JSON 抠出来。
 *
 * @param {string} rawText
 * @param {number} [expected] 输入段落数；给定时一并算出条数是否对得上
 */
export function parseTranslation(rawText, expected = null) {
  const text = String(rawText ?? '').trim();
  if (!text) throw new AiError('模型返回了空内容');

  const unfenced = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  const candidates = [unfenced];
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(unfenced.slice(start, end + 1));

  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;

    const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';

    let paragraphs;
    if (Array.isArray(parsed.paragraphs)) {
      // 逐条保留位置：空串也留着，否则对齐会整体错位
      paragraphs = parsed.paragraphs.map((piece) => (typeof piece === 'string' ? piece.trim() : ''));
    } else if (typeof parsed.description === 'string') {
      // 旧格式（整段 description）也认，老版本存下的译文还能续上
      paragraphs = splitParagraphs(parsed.description);
    } else {
      paragraphs = [];
    }

    if (title || paragraphs.some(Boolean)) {
      const aligned = Number.isFinite(expected) ? paragraphs.length === expected : null;
      return { title, paragraphs, aligned };
    }
  }

  throw new AiError(`模型没有返回可解析的 JSON：${text.slice(0, 120)}`);
}

/**
 * 调 Google AI Studio 翻译一条作品。
 *
 * @param {object} options
 * @param {string} options.apiKey
 * @param {string} [options.model]
 * @param {string} [options.targetLang]
 * @param {string} [options.baseUrl]  自定义接口地址（一般留空）
 * @param {string} options.title
 * @param {string} options.description
 * @param {string} [options.extra]  用户追加的提示词（「编辑」按钮），只影响这一次
 */
export async function translateWithGoogle({
  apiKey,
  model = 'gemma-4-31b-it',
  targetLang = '简体中文',
  baseUrl = '',
  proxy = '',
  title,
  description,
  extra = '',
}) {
  if (!apiKey) throw new AiError('还没有配置 API Key（配置面板 → AI）');

  const full = String(description ?? '');
  const truncated = full.length > MAX_DESCRIPTION_CHARS;
  const paragraphs = splitParagraphs(truncated ? full.slice(0, MAX_DESCRIPTION_CHARS) : full);

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      ...(baseUrl ? { baseUrl } : {}),
      // 有代理就走代理；没有就用 SDK 自带的 fetch
      ...(proxy ? { fetch: proxyFetch(proxy) } : {}),
    },
  });

  let response;
  try {
    // Gemma 4 默认会走一段「思考」，翻译这种活它只会白白多花十几秒和一堆 token。
    // 只对 gemma* 打开 minimal；换成 Gemini 时不能带这个字段（那边用的是 thinkingBudget）。
    const config = { temperature: 0.2, maxOutputTokens: 4096 };
    if (/^gemma/i.test(model)) config.thinkingConfig = { thinkingLevel: 'MINIMAL' };

    response = await withTransientRetry(() =>
      ai.models.generateContent({
        model,
        contents: buildTranslatePrompt({ title, paragraphs, targetLang, extra }),
        config,
      }),
    );
  } catch (err) {
    // SDK 把上游错误包成一整串 JSON，直接甩给用户看不清，抠出里面的 message
    let message = err.message;
    try {
      const parsed = JSON.parse(err.message);
      message = parsed?.error?.message ?? message;
    } catch {
      /* 不是 JSON 就原样用 */
    }
    if (/high demand|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED|\b(429|500|503)\b/i.test(message)) {
      message += '（Gemma 免费层高峰期经常限流，过一会儿点「重翻」再试；也可以在配置里换成 gemini-2.5-flash）';
    }
    throw new AiError(`调用 Google AI 失败：${message}`);
  }

  const text = typeof response?.text === 'string' ? response.text : '';
  const parsed = parseTranslation(text, paragraphs.length);

  return {
    title: parsed.title,
    // 存成「空行分段」的纯文本：data/ 里字段还是字符串，读回来按同样规则切就能对齐
    description: parsed.paragraphs.join('\n\n'),
    paragraphs: parsed.paragraphs,
    // 段数对不上说明模型没守规矩，界面只好退成「原文一段、译文一段」的排法
    aligned: parsed.paragraphs.length === paragraphs.length,
    model,
    truncated,
  };
}
