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
 * Dollery 托盘启动器（PLAN 11.4）。
 *
 * 职责卡死在四件事上，别往里加业务逻辑：
 *   1. 起 node（viewer/server.mjs），接管 stdout / stderr / stdin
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
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace Dollery
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            // 单实例：双击两次不该起两个服务
            bool createdNew;
            using (var mutex = new Mutex(true, @"Local\DolleryLauncher", out createdNew))
            {
                if (!createdNew)
                {
                    MessageBox.Show(
                        "Dollery 已经在运行了，看系统托盘。",
                        "Dollery",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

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
        private const string ByeLine = "[launch] bye";
        private const int MaxLogLines = 2000;
        private const int ShutdownTimeoutSeconds = 30;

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
        private ToolStripMenuItem exitItem;
        private LogForm logForm;
        private Process node;

        private string url;
        // 打开方式跟 node 保持一致：启动时和配置改动时都会收到 [launch] browser= 这行
        private string browserMode = "edge-app";
        private bool stopping;
        private bool ready;

        public LauncherContext()
        {
            baseDir = AppDomain.CurrentDomain.BaseDirectory;
            logPath = Path.Combine(baseDir, "logs", "viewer.log");
        }

        public void Start()
        {
            Directory.CreateDirectory(Path.Combine(baseDir, "logs"));

            openItem = new ToolStripMenuItem("打开前端", null, (s, e) => OpenFrontEnd()) { Enabled = false };
            logItem = new ToolStripMenuItem("查看标准输出", null, (s, e) => ShowLog());
            exitItem = new ToolStripMenuItem("退出", null, (s, e) => Shutdown());

            var menu = new ContextMenuStrip();
            menu.Items.Add(openItem);
            menu.Items.Add(logItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            tray = new NotifyIcon
            {
                Icon = TrayIcons.Starting,
                Text = "Dollery 启动中…",
                ContextMenuStrip = menu,
                Visible = true,
            };
            tray.DoubleClick += (s, e) => OpenFrontEnd();

            // 控件建完，这时候线程上应该有 WinForms 的同步上下文了
            ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

            // 托盘图标就是状态灯：橙色启动中、绿色就绪、红色异常
            StartNode();
        }

        private void StartNode()
        {
            var psi = new ProcessStartInfo
            {
                FileName = "node",
                // 不传 --no-open：node 自己按 launch.browser 打开前端，
                // 双击 exe 就该看到界面，而不是先去找托盘图标
                Arguments = "viewer\\server.mjs",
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
            node.OutputDataReceived += (s, e) => { if (e.Data != null) OnLine(e.Data); };
            node.ErrorDataReceived += (s, e) => { if (e.Data != null) OnLine(e.Data); };
            node.Exited += (s, e) => OnNodeExited();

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

            if (!ready && line.StartsWith(HandshakePrefix, StringComparison.Ordinal))
            {
                url = line.Substring(HandshakePrefix.Length).Trim();
                ready = true;
                Post(() =>
                {
                    openItem.Enabled = true;
                    tray.Icon = TrayIcons.Running;
                    tray.Text = "Dollery 运行中";
                    tray.ShowBalloonTip(3000, "Dollery", "已就绪：" + url, ToolTipIcon.Info);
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

                AppendLog("[launcher] node 意外退出（码 " + code + "）");
                Fail("后端已退出（码 " + code + "）。点「查看标准输出」看最后几行。");
            });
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
                        var psi = new ProcessStartInfo(exe, "--app=" + url + " --window-size=1500,950");
                        psi.UseShellExecute = false;
                        Process.Start(psi);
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

        private void Shutdown()
        {
            if (stopping) return;
            stopping = true;
            exitItem.Enabled = false;
            openItem.Enabled = false;
            tray.Text = "Dollery 正在退出…";
            AppendLog("[launcher] 请求退出");

            // UI 线程不能卡 30 秒，等 bye 放到后台线程
            var worker = new Thread(() =>
            {
                try
                {
                    if (node != null && !node.HasExited)
                    {
                        // 契约见 PLAN 11.5：stdin 一行 shutdown，node 收尾后打印 [launch] bye
                        node.StandardInput.WriteLine("shutdown");
                        node.StandardInput.Flush();
                    }

                    var deadline = DateTime.UtcNow.AddSeconds(ShutdownTimeoutSeconds);
                    while (DateTime.UtcNow < deadline && node != null && !node.HasExited)
                    {
                        Thread.Sleep(100);
                    }

                    if (node != null && !node.HasExited)
                    {
                        // 正常路径不该走到这里：真到超时才兜底硬杀
                        AppendLog("[launcher] 等 bye 超时，强制结束 node");
                        node.Kill();
                    }
                }
                catch (Exception ex)
                {
                    AppendLog("[launcher] 退出时出错：" + ex.Message);
                }

                Post(() =>
                {
                    DisposeTray();
                    ExitThread();
                });
            });

            worker.IsBackground = true;
            worker.Start();
        }

        private void Fail(string message)
        {
            tray.Icon = TrayIcons.Failed;
            tray.Text = "Dollery 异常";
            tray.ShowBalloonTip(5000, "Dollery", message, ToolTipIcon.Error);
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
            Text = "Dollery 标准输出";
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
