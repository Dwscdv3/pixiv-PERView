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

export class AiError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Gemma 4 的免费层经常撞到「high demand」的 503，隔一两秒再试往往就好了。
 * 只对可重试的上游状态退避，参数错、key 错这类问题直接抛 —— 重试只是白等。
 */
async function withTransientRetry(task, attempts = 3) {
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
      await sleep(1500 * (attempt + 1));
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
 * 要求模型只回 JSON，是因为标题和简介要分别落到两个字段里 —— 让它自由发挥，
 * 解析就得靠猜（「标题：xxx」这种格式一旦变化就崩）。
 */
export function buildTranslatePrompt({ title, description, targetLang }) {
  const lang = String(targetLang || '简体中文').trim();
  const payload = JSON.stringify({ title: String(title ?? ''), description: String(description ?? '') });

  return [
    `把下面的 Pixiv 作品标题和简介翻译成${lang}。`,
    '',
    '要求：',
    '1. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释。格式：{"title":"…","description":"…"}',
    '2. 保留人名、角色名、作品名等专有名词的原文；必要时可在括号里附译名。',
    '3. 拟声词、颜文字、符号原样保留，不要翻译成文字描述。',
    '4. 简介里的换行要保留；原文为空字符串时，译文也给空字符串。',
    '5. 原文已经是目标语言时，原样返回，不要改写。',
    '',
    '原文：',
    payload,
  ].join('\n');
}

/** 模型偶尔会裹一层 ```json，或者前后带一句话 —— 这里只负责把 JSON 抠出来。 */
export function parseTranslation(rawText) {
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
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
        const description = typeof parsed.description === 'string' ? parsed.description.trim() : '';
        if (title || description) return { title, description };
      }
    } catch {
      /* 换下一种抠法 */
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
 */
export async function translateWithGoogle({
  apiKey,
  model = 'gemma-4-31b-it',
  targetLang = '简体中文',
  baseUrl = '',
  proxy = '',
  title,
  description,
}) {
  if (!apiKey) throw new AiError('还没有配置 API Key（配置面板 → AI）');

  const truncated = String(description ?? '').slice(0, MAX_DESCRIPTION_CHARS);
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
        contents: buildTranslatePrompt({ title, description: truncated, targetLang }),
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
    throw new AiError(`调用 Google AI 失败：${message}`);
  }

  const text = typeof response?.text === 'string' ? response.text : '';
  const parsed = parseTranslation(text);

  return {
    ...parsed,
    model,
    // 原文超长时译文只覆盖前半段，标记一下，界面可以提示
    truncated: String(description ?? '').length > MAX_DESCRIPTION_CHARS,
  };
}
