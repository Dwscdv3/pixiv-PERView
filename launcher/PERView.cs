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

/*
 * PERView 托盘启动器（PLAN 11.4）。
 *
 * 职责卡死在四件事上，别往里加业务逻辑：
 *   1. 起 node（server/server.mjs），接管 stdout / stderr / stdin
 *   2. 从 stdout 里认 [launch] url= 这一行握手，拿到真实地址（端口可能因占用 +1，不许自己拼）
 *   3. 托盘三个动作：打开前端 / 查看标准输出 / 退出
 *   4. 退出时往 stdin 写 shutdown，等 [launch] bye；30 秒还没 bye 才 Kill
 *
 * 浏览器用哪种（edge-app / default / chrome-app / none）由 node 按 config.json 的 launch.browser
 * 自己打开，这里不传 --no-open、也不重复实现一份 —— 一个配置只有一个读法。
 * 用户双击 exe 就该看到界面，托盘只是「关掉窗口后还能找回来 + 能看日志 + 能干净退出」。
 *
 * 编译：仓库根目录双击 build-launcher.cmd（需要系统自带的 .NET Framework 4.x）。
 */

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace PERView
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            // 单实例：双击两次不该起两个服务
            bool createdNew;
            using (var mutex = new Mutex(true, @"Local\PERViewLauncher", out createdNew))
            {
                if (!createdNew)
                {
                    MessageBox.Show(
                        "色廊 已经在运行了，看系统托盘。",
                        "色廊",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                // 让 UI 线程的漏网异常走 ThreadException（记日志），而不是直接弹崩溃框
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);

                using (var app = new LauncherContext())
                {
                    app.Start();
                    Application.Run(app);
                }
            }
        }
    }

    internal sealed class LauncherContext : ApplicationContext
    {
        private const string HandshakePrefix = "[launch] url=";
        private const string BrowserPrefix = "[launch] browser=";
        private const string MaximizePrefix = "[launch] maximize=";
        private const string OpeningPrefix = "[launch] opening=app";
        private const string ByeLine = "[launch] bye";
        private const int MaxLogLines = 2000;
        private const int ShutdownTimeoutSeconds = 30;

        // ── Win32：把应用窗口最大化 ────────────────────────────
        // Chromium 的 --start-maximized 对 --app 窗口无效（2026-12-09 实测，传了也白传），
        // 只能在窗口出来之后自己调 ShowWindow。识别方式按标题：
        //   类名 Chrome_WidgetWin_1（Chromium 的顶层窗口都是这个类）+ 标题以「色廊」开头。
        // 已经最大化的跳过，免得把用户自己缩小的窗口又强行弹大。
        private const int SW_MAXIMIZE = 3;
        private const string AppWindowClass = "Chrome_WidgetWin_1";
        private const string AppWindowTitle = "色廊";

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsZoomed(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        private readonly string baseDir;
        private readonly string logPath;
        private readonly List<string> logLines = new List<string>();
        private readonly object logLock = new object();
        // 不能在这里取：那时 Application.Run 还没跑，Current 往往是 null。
        // 等 Start() 里建完控件再取，取不到就自己装一个 WinForms 的。
        private SynchronizationContext ui;

        private NotifyIcon tray;
        private ToolStripMenuItem openItem;
        private ToolStripMenuItem logItem;
        private ToolStripMenuItem restartItem;
        private ToolStripMenuItem exitItem;
        private LogForm logForm;
        private Process node;
        // 上一代进程：只留引用，绝不 Dispose —— 它的异步读回调可能还在收尾，
        // 释放掉再回调会抛 ObjectDisposedException，把整个启动器带走。
        private Process retired;

        // 事件处理器固定下来，重启时才能从旧进程上摘掉
        private DataReceivedEventHandler stdoutHandler;
        private DataReceivedEventHandler stderrHandler;
        private EventHandler exitedHandler;

        private string url;
        // 打开方式跟 node 保持一致：启动时和配置改动时都会收到 [launch] browser= 这行
        private string browserMode = "edge-app";
        // 应用窗口要不要最大化：同样靠 [launch] maximize= 这行同步，默认跟 config 的默认值一致
        private bool maximizeWindow = true;
        // 等窗口出现的轮询（窗口不是 spawn 完就有，浏览器建顶层窗口要几百毫秒）。
        // 必须是 WinForms 的 Timer：要在 UI 线程的消息循环里跑，System.Threading.Timer 会在
        // 自己的线程上回调，那个线程没有消息泵，Tick 根本不会来。
        private System.Windows.Forms.Timer maximizeTimer;
        private int maximizeTries;
        private bool stopping;
        // 点了「重启」：等 node 退干净再拉起一个新的，别和「退出」混在一起
        private bool restartPending;
        private bool ready;

        public LauncherContext()
        {
            baseDir = AppDomain.CurrentDomain.BaseDirectory;
            logPath = Path.Combine(baseDir, "logs", "viewer.log");
        }

        public void Start()
        {
            Directory.CreateDirectory(Path.Combine(baseDir, "logs"));

            // 任何线程上的漏网异常都先记进日志，别让托盘无声消失
            stdoutHandler = (s, e) => { if (e.Data != null) SafeLine(e.Data); };
            stderrHandler = (s, e) => { if (e.Data != null) SafeLine(e.Data); };
            exitedHandler = (s, e) => SafeExited();

            Application.ThreadException += (s, e) => AppendLog("[launcher] UI 线程异常：" + e.Exception);
            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
                AppendLog("[launcher] 未捕获异常：" + e.ExceptionObject);

            openItem = new ToolStripMenuItem("打开前端", null, (s, e) => OpenFrontEnd()) { Enabled = false };
            logItem = new ToolStripMenuItem("查看标准输出", null, (s, e) => ShowLog());
            restartItem = new ToolStripMenuItem("重启后端", null, (s, e) => Restart());
            exitItem = new ToolStripMenuItem("退出", null, (s, e) => Shutdown());

            var menu = new ContextMenuStrip();
            menu.Items.Add(openItem);
            menu.Items.Add(logItem);
            menu.Items.Add(restartItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            tray = new NotifyIcon
            {
                Icon = TrayIcons.Starting,
                Text = "色廊 启动中…",
                ContextMenuStrip = menu,
                Visible = true,
            };
            tray.DoubleClick += (s, e) => OpenFrontEnd();

            // 控件建完，这时候线程上应该有 WinForms 的同步上下文了
            ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

            // 托盘图标就是状态灯：橙色启动中、绿色就绪、红色异常
            StartNode();
        }

        /// <summary>
        /// 起后端。openBrowser=false 用于「重启」：前端窗口已经开着，再开一个就是重复的。
        /// 首次启动仍然让 node 按 launch.browser 自己打开。
        /// </summary>
        private void StartNode(bool openBrowser = true)
        {
            var psi = new ProcessStartInfo
            {
                FileName = "node",
                Arguments = openBrowser ? "server\\server.mjs" : "server\\server.mjs --no-open",
                WorkingDirectory = baseDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };

            node = new Process { StartInfo = psi, EnableRaisingEvents = true };
            node.OutputDataReceived += stdoutHandler;
            node.ErrorDataReceived += stderrHandler;
            node.Exited += exitedHandler;

            try
            {
                node.Start();
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] 启动 node 失败：" + ex.Message);
                Fail("找不到 Node.js，或者 PATH 里没有它。装好 Node.js 20+ 再试。");
                return;
            }

            node.BeginOutputReadLine();
            node.BeginErrorReadLine();
            AppendLog("[launcher] 已启动 node，等待握手…");
        }

        /// <summary>旧进程退场：先摘监听、再取消异步读，绝不 Dispose（原因见 Restart 分支）。</summary>
        private void RetireProcess(Process old)
        {
            if (old == null) return;
            try
            {
                old.OutputDataReceived -= stdoutHandler;
                old.ErrorDataReceived -= stderrHandler;
                old.Exited -= exitedHandler;
            }
            catch
            {
                /* 已经释放也无所谓 */
            }

            try { old.CancelOutputRead(); } catch { /* 已结束 */ }
            try { old.CancelErrorRead(); } catch { /* 已结束 */ }

            // 保留引用：异步读回调可能还在收尾，对象被回收/释放会抛异常
            retired = old;
        }

        private void SafeLine(string line)
        {
            try
            {
                OnLine(line);
            }
            catch (Exception ex)
            {
                // IO 线程上抛异常会直接带走进程，这里必须兜住
                AppendLog("[launcher] 处理输出出错：" + ex.Message);
            }
        }

        private void SafeExited()
        {
            try
            {
                OnNodeExited();
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] 处理退出事件出错：" + ex.Message);
            }
        }

        private void OnLine(string line)
        {
            AppendLog(line);

            if (line.StartsWith(BrowserPrefix, StringComparison.Ordinal))
            {
                // 面板里改了打开方式：下一行就会到，下次点「打开前端」按新方式走
                var mode = line.Substring(BrowserPrefix.Length).Trim();
                if (mode.Length > 0) browserMode = mode;
                return;
            }

            if (line.StartsWith(MaximizePrefix, StringComparison.Ordinal))
            {
                // 只认 0 / 1 两种写法，别的（空串、乱码）当没收到，保持原值
                var flag = line.Substring(MaximizePrefix.Length).Trim();
                if (flag == "0") maximizeWindow = false;
                else if (flag == "1") maximizeWindow = true;
                return;
            }

            if (line.StartsWith(OpeningPrefix, StringComparison.Ordinal))
            {
                // node 正要 spawn 浏览器。状态行（browser / maximize）都在这行之前发完了，
                // 所以这时候 maximizeWindow 已经是配置里的真值，不用怕用错默认值。
                Post(ScheduleMaximizeAppWindow);
                return;
            }

            if (!ready && line.StartsWith(HandshakePrefix, StringComparison.Ordinal))
            {
                url = line.Substring(HandshakePrefix.Length).Trim();
                ready = true;
                Post(() =>
                {
                    openItem.Enabled = true;
                    restartItem.Enabled = true;
                    tray.Icon = TrayIcons.Running;
                    tray.Text = "色廊 运行中";
                    tray.ShowBalloonTip(3000, "色廊", "已就绪：" + url, ToolTipIcon.Info);
                });
            }
        }

        private void OnNodeExited()
        {
            var code = -1;
            try { code = node.ExitCode; } catch { /* 进程已释放 */ }

            Post(() =>
            {
                ready = false;
                openItem.Enabled = false;

                if (stopping)
                {
                    AppendLog("[launcher] node 已退出（码 " + code + "），启动器结束");
                    DisposeTray();
                    ExitThread();
                    return;
                }

                if (restartPending)
                {
                    // 重启：旧进程先摘监听再退场（不 Dispose），然后起新的；
                    // 重启不再自动开浏览器，已经开着的窗口会自己重连。
                    restartPending = false;
                    AppendLog("[launcher] 后端已退出（码 " + code + "），重新启动");
                    var old = node;
                    tray.Icon = TrayIcons.Starting;
                    tray.Text = "色廊 启动中…";
                    restartItem.Enabled = false;
                    RetireProcess(old);
                    StartNode(false);
                    return;
                }

                AppendLog("[launcher] node 意外退出（码 " + code + "）");
                // 挂了也还能点重启，不用整个启动器一起重开
                restartItem.Enabled = true;

                // 3 = 后端自己的单实例锁没抢到（server/instance-lock.mjs）。
                // 具体是谁在跑写在上面那几行日志里，这里只说该怎么办。
                if (code == 3)
                {
                    Fail("色廊 的后端已经在别处运行了。先在系统托盘里退出那个实例，再启动这个。");
                    return;
                }

                Fail("后端已退出（码 " + code + "）。点「查看标准输出」看最后几行，或右键重启后端。");
            });
        }

        /// <summary>
        /// 找一次「色廊」的应用窗口并最大化。返回 true 表示这轮可以收工了 ——
        /// 要么刚最大化完，要么它本来就是最大化的（用户自己缩小后不该被强行放大）。
        /// </summary>
        private bool MaximizeAppWindowOnce()
        {
            var done = false;
            EnumWindows(
                (hWnd, lParam) =>
                {
                    if (!IsWindowVisible(hWnd)) return true;

                    var cls = new StringBuilder(64);
                    if (GetClassName(hWnd, cls, cls.Capacity) == 0) return true;
                    if (cls.ToString() != AppWindowClass) return true;

                    var title = new StringBuilder(256);
                    if (GetWindowText(hWnd, title, title.Capacity) == 0) return true;
                    if (!title.ToString().StartsWith(AppWindowTitle, StringComparison.Ordinal)) return true;

                    if (!IsZoomed(hWnd))
                    {
                        ShowWindow(hWnd, SW_MAXIMIZE);
                        AppendLog("[launcher] 应用窗口已最大化（" + title + "）");
                    }
                    done = true;
                    return false; // 目标找到了，不用继续枚举
                },
                IntPtr.Zero);
            return done;
        }

        /// <summary>
        /// 安排一次「把应用窗口最大化」：窗口不是 Process.Start 完就有的，浏览器建顶层窗口要几百
        /// 毫秒，所以每 250ms 试一次，最多 10 秒。重复调用只是重新计时，不会叠出多个轮询。
        /// 必须在 UI 线程上调（Timer 依赖消息循环）。
        /// </summary>
        private void ScheduleMaximizeAppWindow()
        {
            if (!maximizeWindow) return;
            if (browserMode != "edge-app" && browserMode != "chrome-app") return;

            if (maximizeTimer == null)
            {
                maximizeTimer = new System.Windows.Forms.Timer { Interval = 250 };
                maximizeTimer.Tick += (s, e) =>
                {
                    maximizeTries++;
                    if (MaximizeAppWindowOnce()) maximizeTimer.Stop();
                    else if (maximizeTries >= 40)
                    {
                        maximizeTimer.Stop();
                        // 认不出来就记一笔：标题或类名跟预期不一样时，这行是唯一线索
                        AppendLog("[launcher] 10 秒内没等到应用窗口，窗口未最大化");
                    }
                };
            }
            maximizeTries = 0;
            maximizeTimer.Start();
        }

        /// <summary>
        /// 「打开前端」和双击托盘走同一套逻辑：按 launch.browser 决定用应用窗口还是默认浏览器，
        /// 与启动时 node 的打开方式保持一致。找不到对应浏览器时退回默认浏览器。
        /// </summary>
        private void OpenFrontEnd()
        {
            if (string.IsNullOrEmpty(url)) return;

            try
            {
                if (browserMode == "edge-app" || browserMode == "chrome-app")
                {
                    var exe = browserMode == "chrome-app" ? FindChrome() : FindEdge();
                    if (exe != null)
                    {
                        // 参数与 server/server.mjs 的 buildAppArgs 一一对应（顺序也一样），
                        // 一边改了另一边要跟着改：启动时由 node 打开、托盘这里有一份自己的拼法。
                        // 别加 --start-maximized：Chromium 对 --app 窗口直接忽略，最大化靠下面的
                        // ScheduleMaximizeAppWindow。
                        var psi = new ProcessStartInfo(exe, "--app=" + url + " --window-size=1500,950");
                        psi.UseShellExecute = false;
                        Process.Start(psi);
                        ScheduleMaximizeAppWindow();
                        return;
                    }
                    AppendLog("[launcher] 没找到 " + (browserMode == "chrome-app" ? "Chrome" : "Edge") + "，改用默认浏览器");
                }

                Process.Start(url);
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] 打开浏览器失败：" + ex.Message);
            }
        }

        private static string FindEdge()
        {
            var candidates = new[]
            {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            };
            foreach (var p in candidates)
            {
                if (File.Exists(p)) return p;
            }
            return null;
        }

        private static string FindChrome()
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var candidates = new[]
            {
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                Path.Combine(local, @"Google\Chrome\Application\chrome.exe"),
            };
            foreach (var p in candidates)
            {
                if (File.Exists(p)) return p;
            }
            return null;
        }

        private void ShowLog()
        {
            if (logForm == null || logForm.IsDisposed)
            {
                logForm = new LogForm();
                logForm.FormClosing += (s, e) =>
                {
                    // 关窗口只是藏起来，日志缓冲继续留着
                    e.Cancel = true;
                    logForm.Hide();
                };
                lock (logLock) logForm.SetText(string.Join(Environment.NewLine, logLines.ToArray()));
            }

            logForm.Show();
            logForm.BringToFront();
        }

        /// <summary>
        /// 退出：先让后端优雅收尾（stdin shutdown → 等 [launch] bye），收尾完再关启动器。
        /// </summary>
        private void Shutdown()
        {
            if (stopping) return;
            stopping = true;
            exitItem.Enabled = false;
            restartItem.Enabled = false;
            openItem.Enabled = false;
            tray.Text = "色廊 正在退出…";
            AppendLog("[launcher] 请求退出");

            if (node == null || node.HasExited)
            {
                DisposeTray();
                ExitThread();
                return;
            }

            RequestNodeStop();
        }

        /// <summary>
        /// 重启后端：只换 node 进程，启动器（托盘图标、日志窗口）不动。
        /// 走和退出同一套优雅收尾，Exited 事件里看到 restartPending 就重新拉起。
        /// </summary>
        private void Restart()
        {
            if (stopping || restartPending) return;

            if (node == null || node.HasExited)
            {
                // 上次已经挂了：直接起一个新的，不用等；窗口没开的话手动点「打开前端」
                ready = false;
                openItem.Enabled = false;
                restartItem.Enabled = false;
                tray.Icon = TrayIcons.Starting;
                tray.Text = "色廊 启动中…";
                StartNode(false);
                return;
            }

            restartPending = true;
            openItem.Enabled = false;
            restartItem.Enabled = false;
            tray.Icon = TrayIcons.Starting;
            tray.Text = "色廊 正在重启…";
            AppendLog("[launcher] 请求重启后端");
            RequestNodeStop();
        }

        /// <summary>
        /// 往 stdin 写 shutdown，并在后台等它退出；30 秒还没退才兜底 Kill。
        /// 正常路径不该出现 Kill —— 那是 node 侧优雅退出失效的信号。
        /// </summary>
        private void RequestNodeStop()
        {
            // 必须抓住当前这个进程：重启时 node 字段很快会被新进程覆盖，
            // 后台线程如果每次现读字段，守的会是新进程（永远不超时，也杀不到旧的）。
            var target = node;

            try
            {
                // 契约见 PLAN 11.5：stdin 一行 shutdown，node 收尾后打印 [launch] bye
                target.StandardInput.WriteLine("shutdown");
                target.StandardInput.Flush();
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] 发送退出指令失败：" + ex.Message);
            }

            var worker = new Thread(() =>
            {
                var deadline = DateTime.UtcNow.AddSeconds(ShutdownTimeoutSeconds);
                while (DateTime.UtcNow < deadline && target != null && !target.HasExited) Thread.Sleep(100);

                if (target != null && !target.HasExited)
                {
                    AppendLog("[launcher] 等 bye 超时，强制结束 node");
                    try { target.Kill(); } catch { /* 已经退了 */ }
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void Fail(string message)
        {
            tray.Icon = TrayIcons.Failed;
            tray.Text = "色廊 异常";
            // 后端挂了也要能点「重启后端」救回来，不用整个启动器重开
            restartItem.Enabled = true;
            tray.ShowBalloonTip(5000, "色廊", message, ToolTipIcon.Error);
        }

        private void DisposeTray()
        {
            if (tray == null) return;
            tray.Visible = false;
            tray.Dispose();
            tray = null;
        }

        private void Post(Action action)
        {
            if (ui != null) ui.Post(_ => action(), null);
            else action();
        }

        private void AppendLog(string line)
        {
            // 环形缓冲 + 落盘。落盘失败不影响运行（目录被占用之类）
            lock (logLock)
            {
                logLines.Add(line);
                if (logLines.Count > MaxLogLines) logLines.RemoveRange(0, logLines.Count - MaxLogLines);

                if (logForm != null && !logForm.IsDisposed)
                {
                    Post(() => { if (logForm != null && !logForm.IsDisposed) logForm.Append(line); });
                }

                try
                {
                    File.AppendAllText(logPath, line + Environment.NewLine, Encoding.UTF8);
                }
                catch
                {
                    // 忽略
                }
            }
        }
    }

    /// <summary>只读日志窗：跟着 stdout 滚，不抢焦点。</summary>
    internal sealed class LogForm : Form
    {
        private readonly TextBox box;

        public LogForm()
        {
            Text = "色廊 标准输出";
            Width = 900;
            Height = 520;
            StartPosition = FormStartPosition.CenterScreen;
            MinimizeBox = false;
            ShowInTaskbar = true;

            box = new TextBox
            {
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Both,
                WordWrap = false,
                Dock = DockStyle.Fill,
                BackColor = Color.FromArgb(24, 26, 31),
                ForeColor = Color.FromArgb(214, 222, 235),
                BorderStyle = BorderStyle.None,
                Font = new Font("Consolas", 9f),
            };
            Controls.Add(box);
        }

        public void SetText(string text)
        {
            box.Text = text;
            box.SelectionStart = box.TextLength;
            box.ScrollToCaret();
        }

        public void Append(string line)
        {
            box.AppendText(line + Environment.NewLine);
        }
    }

    /// <summary>三个状态图标，进程生命周期内只画一次（避免重复 GetHicon 泄漏）。</summary>
    internal static class TrayIcons
    {
        public static readonly Icon Starting = Make(Color.FromArgb(224, 161, 0));
        public static readonly Icon Running = Make(Color.FromArgb(63, 185, 80));
        public static readonly Icon Failed = Make(Color.FromArgb(217, 83, 79));

        private static Icon Make(Color color)
        {
            using (var bmp = new Bitmap(32, 32))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.Clear(Color.Transparent);
                    using (var brush = new SolidBrush(color))
                    {
                        g.FillEllipse(brush, 2, 2, 28, 28);
                    }
                    using (var pen = new Pen(Color.FromArgb(150, 255, 255, 255), 2f))
                    {
                        g.DrawEllipse(pen, 3, 3, 26, 26);
                    }
                }

                return Icon.FromHandle(bmp.GetHicon());
            }
        }
    }
}
