/**
 * 单实例锁：同一台机器上只允许一个后端进程。
 *
 * 为什么必须有：两个进程同时开着会写同一份 data/PERView.db、同一批
 * images/ 文件、同一份 viewer-settings.json —— 排队任务会互相覆盖，
 * SQLite 也会互相抢写锁。这些都不是「偶发小问题」，是会真丢数据的。
 *
 * 做法：抢一个命名管道（Windows）或 unix socket（其它平台）的监听权。
 *   - 管道/socket 只能被一个进程 listen，抢不到就是 EADDRINUSE，天然原子；
 *   - 进程一死，系统自动回收，不会留下需要手动清理的死锁文件
 *     （unix socket 文件会残留，所以下面有「先确认没人应答再删」的处理）。
 *
 * 抢到的那个顺便在连接上回一行 JSON（pid / 端口 / 启动时间），
 * 后来的人就能说出「谁在跑、跑在哪个端口」，而不是只报一句「已被占用」。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_LOCK_NAME = 'PERView-backend';

/** 锁的位置。Windows 用命名管道，其它平台用临时目录下的 socket 文件。 */
export function lockTarget(name = DEFAULT_LOCK_NAME, { platform = process.platform } = {}) {
  return platform === 'win32'
    ? `\\\\.\\pipe\\${name}`
    : path.join(os.tmpdir(), `${name}.sock`);
}

/** 问一下已经在跑的那个：你是谁。拿不到、或对方不说话，都返回 null。 */
function askWhoIsThere(target, timeoutMs = 700) {
  return new Promise((resolve) => {
    let buf = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(value);
    };

    const sock = net.connect(target);
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
    });
    sock.on('end', () => {
      clearTimeout(timer);
      try {
        finish(JSON.parse(buf));
      } catch {
        finish(null);
      }
    });
    sock.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
  });
}

/**
 * 抢锁。
 *
 * 返回 { ok: true, setPort, close } 或 { ok: false, info }。
 * info 可能为 null（对方占着名字却不按我们的协议回话）。
 */
export async function acquireInstanceLock({
  name = DEFAULT_LOCK_NAME,
  platform = process.platform,
  startedAt = new Date().toISOString(),
} = {}) {
  const target = lockTarget(name, { platform });
  const info = { pid: process.pid, port: null, startedAt };

  const tryListen = () =>
    new Promise((resolve) => {
      const server = net.createServer((socket) => {
        // 只回一行身份，不做任何业务：这是个锁，不是接口
        socket.on('error', () => {});
        socket.end(JSON.stringify(info) + '\n');
      });
      server.once('error', (err) => resolve({ err, server }));
      server.listen(target, () => resolve({ ok: true, server }));
    });

  let attempt = await tryListen();

  // unix socket 会在崩溃后留下文件：先确认没人应答，再删了重试一次
  if (!attempt.ok && attempt.err?.code === 'EADDRINUSE' && platform !== 'win32') {
    const alive = await askWhoIsThere(target);
    if (!alive) {
      try {
        fs.unlinkSync(target);
      } catch {
        /* 别人先删了也无所谓 */
      }
      attempt = await tryListen();
    } else {
      return { ok: false, info: alive };
    }
  }

  if (!attempt.ok) {
    if (attempt.err?.code === 'EADDRINUSE') {
      return { ok: false, info: await askWhoIsThere(target) };
    }
    throw attempt.err;
  }

  const server = attempt.server;
  // 监听建立之后再有 error（管道被系统回收之类）不该把整个服务带走
  server.on('error', (err) => console.warn(`  [单实例] 锁监听出错：${err.message}`));
  return {
    ok: true,
    info,
    setPort(port) {
      info.port = Number(port) || null;
    },
    close() {
      server.close();
      if (platform !== 'win32') {
        try {
          fs.unlinkSync(target);
        } catch {
          /* 已经没了 */
        }
      }
    },
  };
}

/** 给用户看的提示。info 来自另一个实例的自述，可能为 null。 */
export function formatBusyMessage(info) {
  const who = info?.pid
    ? `PID ${info.pid}${info.port ? `，http://127.0.0.1:${info.port}` : ''}`
    : '另一个进程';
  const started = info?.startedAt ? `，启动于 ${info.startedAt}` : '';
  return [
    '',
    `色廊 的后端已经在运行了（${who}${started}）。`,
    '  同时开两个实例会抢同一份数据库和图片目录，写盘会互相踩，所以这次直接退出。',
    '  要用新的这个：先在托盘菜单里「退出」，确认没有残留的 node 进程，再启动。',
    '',
  ].join('\n');
}
