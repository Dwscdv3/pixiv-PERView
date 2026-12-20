/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// node --experimental-vm-modules tools/check-boundaries.mjs [--tracked]
// 只解析静态模块声明，不链接、不求值，尤其不能执行 server.mjs / selftest.mjs。
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

if (!vm.SourceTextModule) {
  throw new Error('请用 node --experimental-vm-modules tools/check-boundaries.mjs');
}

const root = path.resolve(import.meta.dirname, '..');
const rules = new Set([
  'artist-schedule', 'catalog-scope', 'html-text', 'intern', 'magick', 'media-usage', 'placeholder', 'query',
  'queue-order', 'rating', 'record-order', 'series', 'tag-convert', 'tag-index', 'tag-summary', 'time',
].map((name) => 'src/' + name + '.mjs'));
rules.add('web/novel-markup.js');
const entry = 'server/server.mjs';
const tests = 'src/selftest.mjs';
const errors = new Set();
const files = new Set();
const edges = new Map();
const read = (file) => readFileSync(path.join(root, file), 'utf8');

function collect(dir) {
  for (const item of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const file = dir + '/' + item.name;
    if (item.isDirectory()) collect(file);
    if (item.isFile() && /\.(?:js|mjs)$/.test(file)) files.add(file);
  }
}

for (const dir of ['src', 'server', 'web', 'tools', 'test']) collect(dir);
for (const file of [entry, tests, ...rules]) {
  if (!files.has(file)) errors.add('缺少约定模块，若已迁移请同步调整边界清单 ' + file);
}

for (const file of files) {
  const source = read(file);
  const module = new vm.SourceTextModule(source, { identifier: file });
  // Node 22 与后续版本的静态依赖接口不同。
  const deps = module.moduleRequests?.map((request) => request.specifier) ?? module.dependencySpecifiers;
  edges.set(file, []);
  for (const dep of deps) {
    const target = dep.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), dep)) : null;
    const edge = file + ' → ' + (target ?? dep);
    if (rules.has(file) && !rules.has(target)) errors.add('规则模块引入非规则依赖 ' + edge);
    if (file.startsWith('web/') && !target?.startsWith('web/')) errors.add('浏览器跨层依赖 ' + edge);
    if (!target) continue;
    if (!files.has(target)) errors.add('本地模块缺失、大小写不匹配或超出源码目录 ' + edge);
    if (target === entry || target === tests) errors.add('反向导入有副作用的入口 ' + edge);
    if (file.startsWith('src/') && file !== tests && !target.startsWith('src/')) {
      errors.add('src 生产模块反向依赖 ' + edge);
    }
    if (file.startsWith('server/') && !/^(src|server)\//.test(target)) errors.add('服务端跨层依赖 ' + edge);
    edges.get(file).push(target);
  }
}

const visiting = new Set();
const visited = new Set();
function visit(file) {
  if (visiting.has(file)) {
    errors.add('静态循环引用 ' + [...visiting, file].join(' → '));
    return;
  }
  if (visited.has(file)) return;
  visiting.add(file);
  for (const target of edges.get(file) ?? []) visit(target);
  visiting.delete(file);
  visited.add(file);
}
for (const file of files) visit(file);

// 工作树能运行，仍可能因漏交新增模块而在干净检出时失败。
if (process.argv.includes('--tracked')) {
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0'));
  for (const file of files) {
    if (!tracked.has(file)) errors.add('源码尚未进入 Git 索引 ' + file);
  }
}

for (const message of errors) console.error(message);
console.log('已解析', files.size, '个 JS 模块，检查出', errors.size, '个问题');
if (errors.size) process.exitCode = 1;
