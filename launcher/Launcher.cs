using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("NodeCraft Launcher")]
[assembly: AssemblyProduct("NodeCraft")]
[assembly: AssemblyDescription("NodeCraft Local Diagram Server Launcher")]
[assembly: AssemblyCompany("NodeCraft")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

internal sealed class Launcher : Form
{
    private const int WM_SETICON = 0x0080;
    private const int ICON_SMALL = 0;
    private const int ICON_BIG = 1;
    private const int SM_CXICON = 11;
    private const int SM_CYICON = 12;
    private const int SM_CXSMICON = 49;
    private const int SM_CYSMICON = 50;
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    // Brand palette
    private static readonly Color BgRoot = Color.FromArgb(15, 23, 42);        // #0F172A
    private static readonly Color BgHeader = Color.FromArgb(20, 30, 52);      // #141E34
    private static readonly Color BgCard = Color.FromArgb(22, 33, 56);        // #162138
    private static readonly Color BgLog = Color.FromArgb(9, 14, 26);          // #090E1A
    private static readonly Color BorderSubtle = Color.FromArgb(42, 56, 82);  // #2A3852
    private static readonly Color TextPrimary = Color.FromArgb(241, 245, 249);// #F1F5F9
    private static readonly Color TextMuted = Color.FromArgb(148, 163, 184);  // #94A3B8
    private static readonly Color TextDim = Color.FromArgb(100, 116, 139);    // #64748B
    private static readonly Color AccentCyan = Color.FromArgb(56, 189, 248);  // #38BDF8
    private static readonly Color AccentBlue = Color.FromArgb(37, 99, 235);   // #2563EB
    private static readonly Color AccentBlueHover = Color.FromArgb(59, 130, 246);
    private static readonly Color AccentEmerald = Color.FromArgb(16, 185, 129);
    private static readonly Color AccentEmeraldDark = Color.FromArgb(5, 150, 105);
    private static readonly Color AccentAmber = Color.FromArgb(245, 158, 11);
    private static readonly Color AccentRose = Color.FromArgb(239, 68, 68);
    private static readonly Color AccentRoseDark = Color.FromArgb(220, 38, 38);

    private readonly string projectRoot = AppDomain.CurrentDomain.BaseDirectory;
    private readonly StatusBadge statusBadge = new StatusBadge();
    private readonly Label metaLabel = new Label
    {
        AutoSize = true,
        ForeColor = TextDim,
        BackColor = Color.Transparent,
        Font = new Font("Segoe UI", 8.5f, FontStyle.Regular)
    };
    private readonly ModernButton open = new ModernButton
    {
        Text = "Open NodeCraft",
        FillColor = AccentBlue,
        HoverColor = AccentBlueHover,
        PressedColor = Color.FromArgb(29, 78, 216),
        BorderColor = Color.FromArgb(96, 165, 250)
    };
    private readonly ModernButton start = new ModernButton
    {
        Text = "Start Server",
        FillColor = Color.FromArgb(15, 118, 110),
        HoverColor = AccentEmeraldDark,
        PressedColor = Color.FromArgb(4, 120, 87),
        BorderColor = Color.FromArgb(52, 211, 153)
    };
    private readonly ModernButton stop = new ModernButton
    {
        Text = "Stop",
        FillColor = Color.FromArgb(153, 27, 27),
        HoverColor = AccentRoseDark,
        PressedColor = Color.FromArgb(127, 29, 29),
        BorderColor = Color.FromArgb(248, 113, 113)
    };
    private readonly ModernButton copyUrl = new ModernButton
    {
        Text = "Copy URL",
        FillColor = Color.FromArgb(30, 41, 59),
        HoverColor = Color.FromArgb(51, 65, 85),
        PressedColor = Color.FromArgb(15, 23, 42),
        BorderColor = BorderSubtle
    };
    private readonly ModernButton clearLog = new ModernButton
    {
        Text = "Clear Logs",
        FillColor = Color.FromArgb(30, 41, 59),
        HoverColor = Color.FromArgb(51, 65, 85),
        PressedColor = Color.FromArgb(15, 23, 42),
        BorderColor = BorderSubtle
    };
    private readonly RichTextBox log = new RichTextBox
    {
        AccessibleName = "Server log",
        Dock = DockStyle.Fill,
        Multiline = true,
        ReadOnly = true,
        DetectUrls = false,
        BorderStyle = BorderStyle.None,
        BackColor = BgLog,
        ForeColor = Color.FromArgb(203, 213, 225),
        ScrollBars = RichTextBoxScrollBars.Vertical,
        WordWrap = true,
        Font = new Font("Consolas", 9.5f)
    };
    private readonly Timer monitor = new Timer { Interval = 200 };
    private readonly Timer copyResetTimer = new Timer { Interval = 1600 };
    private readonly Stopwatch stopTimer = new Stopwatch();

    private Icon smallWindowIcon;
    private Icon largeWindowIcon;
    private Bitmap headerLogoBitmap;
    private Process server;
    private string serverUrl;
    private int currentPort = 3001;
    private bool closing;

    [STAThread]
    private static void Main()
    {
        try { SetCurrentProcessExplicitAppUserModelID("NodeCraft.Launcher"); }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
        try { SetProcessDPIAware(); }
        catch (EntryPointNotFoundException) { }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var launcher = new Launcher())
            Application.Run(launcher);
    }

    private Launcher()
    {
        Text = "NodeCraft Launcher";
        Font = new Font("Segoe UI", 9.5f);
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = BgRoot;
        ForeColor = TextPrimary;
        ClientSize = new Size(680, 430);
        MinimumSize = new Size(540, 350);

        LoadEmbeddedIcons();

        var root = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            BackColor = BgRoot,
            Padding = new Padding(0),
            Margin = new Padding(0),
            ColumnCount = 1,
            RowCount = 3
        };
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

        // 1. Header bar
        var header = new BorderedPanel
        {
            Dock = DockStyle.Fill,
            BackColor = BgHeader,
            BottomBorderColor = BorderSubtle,
            Padding = new Padding(20, 14, 20, 14),
            AutoSize = true
        };
        var headerGrid = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            AutoSize = true,
            BackColor = Color.Transparent,
            ColumnCount = 3,
            RowCount = 1,
            Margin = new Padding(0),
            Padding = new Padding(0)
        };
        headerGrid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        headerGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        headerGrid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

        var logoBox = new PictureBox
        {
            Size = new Size(40, 40),
            SizeMode = PictureBoxSizeMode.Zoom,
            Image = headerLogoBitmap,
            BackColor = Color.Transparent,
            Margin = new Padding(0, 0, 12, 0)
        };

        var titleStack = new TableLayoutPanel
        {
            AutoSize = true,
            BackColor = Color.Transparent,
            ColumnCount = 1,
            RowCount = 2,
            Margin = new Padding(0),
            Padding = new Padding(0),
            Anchor = AnchorStyles.Left
        };
        var titleLbl = new Label
        {
            Text = "NodeCraft",
            AutoSize = true,
            ForeColor = TextPrimary,
            BackColor = Color.Transparent,
            Font = new Font("Segoe UI Semibold", 13.5f, FontStyle.Bold),
            Margin = new Padding(0)
        };
        var subLbl = new Label
        {
            Text = "Local Diagram Server Launcher",
            AutoSize = true,
            ForeColor = TextMuted,
            BackColor = Color.Transparent,
            Font = new Font("Segoe UI", 8.75f),
            Margin = new Padding(0, 1, 0, 0)
        };
        titleStack.Controls.Add(titleLbl, 0, 0);
        titleStack.Controls.Add(subLbl, 0, 1);

        statusBadge.Anchor = AnchorStyles.Right;
        statusBadge.Margin = new Padding(12, 0, 0, 0);

        headerGrid.Controls.Add(logoBox, 0, 0);
        headerGrid.Controls.Add(titleStack, 1, 0);
        headerGrid.Controls.Add(statusBadge, 2, 0);
        header.Controls.Add(headerGrid);

        // 2. Action toolbar
        var toolbar = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            AutoSize = true,
            BackColor = BgRoot,
            Padding = new Padding(20, 14, 20, 10),
            Margin = new Padding(0),
            ColumnCount = 2,
            RowCount = 1
        };
        toolbar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        toolbar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

        var leftActions = new FlowLayoutPanel
        {
            AutoSize = true,
            Dock = DockStyle.Fill,
            WrapContents = false,
            BackColor = Color.Transparent,
            Margin = new Padding(0),
            Padding = new Padding(0)
        };
        open.Margin = new Padding(0, 0, 8, 0);
        start.Margin = new Padding(0, 0, 8, 0);
        stop.Margin = new Padding(0, 0, 8, 0);
        copyUrl.Margin = new Padding(0);
        leftActions.Controls.AddRange(new Control[] { open, start, stop, copyUrl });

        clearLog.Margin = new Padding(8, 0, 0, 0);
        toolbar.Controls.Add(leftActions, 0, 0);
        toolbar.Controls.Add(clearLog, 1, 0);

        // 3. Console card
        var consoleHost = new Panel
        {
            Dock = DockStyle.Fill,
            BackColor = BgRoot,
            Padding = new Padding(20, 2, 20, 20)
        };
        var consoleCard = new RoundedCard
        {
            Dock = DockStyle.Fill,
            BackColor = BgLog,
            CardBorderColor = BorderSubtle,
            Padding = new Padding(1)
        };
        var consoleGrid = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            BackColor = Color.Transparent,
            ColumnCount = 1,
            RowCount = 2,
            Margin = new Padding(0),
            Padding = new Padding(0)
        };
        consoleGrid.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        consoleGrid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

        var consoleHeader = new BorderedPanel
        {
            Dock = DockStyle.Fill,
            AutoSize = true,
            BackColor = BgCard,
            BottomBorderColor = BorderSubtle,
            Padding = new Padding(12, 7, 12, 7)
        };
        var consoleHeaderGrid = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            AutoSize = true,
            BackColor = Color.Transparent,
            ColumnCount = 2,
            RowCount = 1,
            Margin = new Padding(0),
            Padding = new Padding(0)
        };
        consoleHeaderGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        consoleHeaderGrid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var logTitle = new Label
        {
            Text = "SERVER OUTPUT",
            AutoSize = true,
            ForeColor = TextMuted,
            BackColor = Color.Transparent,
            Font = new Font("Segoe UI Semibold", 8f, FontStyle.Bold),
            Anchor = AnchorStyles.Left
        };
        metaLabel.Anchor = AnchorStyles.Right;
        consoleHeaderGrid.Controls.Add(logTitle, 0, 0);
        consoleHeaderGrid.Controls.Add(metaLabel, 1, 0);
        consoleHeader.Controls.Add(consoleHeaderGrid);

        var logPad = new Panel
        {
            Dock = DockStyle.Fill,
            BackColor = BgLog,
            Padding = new Padding(10, 8, 6, 8)
        };
        logPad.Controls.Add(log);

        consoleGrid.Controls.Add(consoleHeader, 0, 0);
        consoleGrid.Controls.Add(logPad, 0, 1);
        consoleCard.Controls.Add(consoleGrid);
        consoleHost.Controls.Add(consoleCard);

        root.Controls.Add(header, 0, 0);
        root.Controls.Add(toolbar, 0, 1);
        root.Controls.Add(consoleHost, 0, 2);
        Controls.Add(root);

        SetStatus("Stopped", StatusTone.Neutral, false);
        Shown += delegate { StartServer(); };
        start.Click += delegate { StartServer(); };
        stop.Click += delegate { StopServer(); };
        open.Click += delegate { OpenNodeCraft(); };
        copyUrl.Click += delegate { CopyServerUrl(); };
        clearLog.Click += delegate { log.Clear(); };
        copyResetTimer.Tick += delegate
        {
            copyResetTimer.Stop();
            copyUrl.Text = "Copy URL";
        };
        monitor.Tick += delegate { CheckServer(); };
    }

    private void LoadEmbeddedIcons()
    {
        try
        {
            var asm = Assembly.GetExecutingAssembly();
            using (var stream = asm.GetManifestResourceStream("nodecraft.ico"))
            {
                if (stream != null)
                {
                    int smW = Math.Max(16, GetSystemMetrics(SM_CXSMICON));
                    int smH = Math.Max(16, GetSystemMetrics(SM_CYSMICON));
                    int lgW = Math.Max(32, GetSystemMetrics(SM_CXICON));
                    int lgH = Math.Max(32, GetSystemMetrics(SM_CYICON));

                    stream.Position = 0;
                    smallWindowIcon = new Icon(stream, smW, smH);
                    stream.Position = 0;
                    largeWindowIcon = new Icon(stream, lgW, lgH);
                    stream.Position = 0;
                    using (var badgeIcon = new Icon(stream, 64, 64))
                    {
                        headerLogoBitmap = badgeIcon.ToBitmap();
                    }
                    Icon = largeWindowIcon;
                    return;
                }
            }
        }
        catch
        {
            // Fall through to executable icon extraction
        }

        try
        {
            var exeIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (exeIcon != null)
            {
                largeWindowIcon = exeIcon;
                smallWindowIcon = new Icon(exeIcon, 16, 16);
                headerLogoBitmap = exeIcon.ToBitmap();
                Icon = largeWindowIcon;
            }
        }
        catch
        {
            // Ignore icon errors cleanly
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);

        if (smallWindowIcon != null)
            SendMessage(Handle, WM_SETICON, new IntPtr(ICON_SMALL), smallWindowIcon.Handle);
        if (largeWindowIcon != null)
            SendMessage(Handle, WM_SETICON, new IntPtr(ICON_BIG), largeWindowIcon.Handle);

        try
        {
            int useDark = 1;
            if (DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref useDark, 4) != 0)
            {
                DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, ref useDark, 4);
            }
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
    }

    private void SetStatus(string message, StatusTone tone, bool ready)
    {
        statusBadge.SetState(message, tone);
        start.Enabled = server == null;
        stop.Enabled = server != null && !stopTimer.IsRunning;
        open.Enabled = ready;
        copyUrl.Enabled = !string.IsNullOrEmpty(serverUrl);

        if (server != null)
        {
            metaLabel.Text = string.Format("PORT {0}  •  PID {1}", currentPort, server.Id);
        }
        else
        {
            metaLabel.Text = string.Format("PORT {0}  •  IDLE", currentPort);
        }
    }

    private static string FormatLogLine(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return raw;
        string cleaned = raw
            .Replace("\uD83D\uDE80", "[READY]")
            .Replace("\u26A0\uFE0F", "[WARN]")
            .Replace("\u26A0", "[WARN]")
            .Replace("\u274C", "[ERROR]")
            .Replace("\u2705", "[OK]")
            .Replace("\uFE0F", "");

        var sb = new StringBuilder(cleaned.Length);
        for (int i = 0; i < cleaned.Length; i++)
        {
            char c = cleaned[i];
            if (!char.IsSurrogate(c))
            {
                sb.Append(c);
            }
        }
        return sb.ToString().TrimStart();
    }

    private void WriteLog(string line)
    {
        if (line == null) return;
        string displayLine = FormatLogLine(line);

        if (log.TextLength > 40000)
        {
            log.ReadOnly = false;
            log.Select(0, 16000);
            log.SelectedText = "";
            log.ReadOnly = true;
        }

        Color lineColor = Color.FromArgb(203, 213, 225);
        string lower = displayLine.ToLowerInvariant();
        if (displayLine.IndexOf("NodeCraft Server running", StringComparison.OrdinalIgnoreCase) >= 0)
        {
            lineColor = AccentEmerald;
        }
        else if (lower.Contains("error") || lower.Contains("failed") || lower.Contains("exception") || lower.Contains("could not"))
        {
            lineColor = Color.FromArgb(248, 113, 113);
        }
        else if (lower.Contains("warn"))
        {
            lineColor = Color.FromArgb(251, 191, 36);
        }

        log.SelectionStart = log.TextLength;
        log.SelectionLength = 0;
        log.SelectionColor = lineColor;
        log.AppendText(displayLine + Environment.NewLine);
        log.SelectionColor = log.ForeColor;
        log.ScrollToCaret();
    }

    private void StartServer()
    {
        if (server != null) return;
        log.Clear();

        if (!File.Exists(Path.Combine(projectRoot, "server", "index.js")) ||
            !File.Exists(Path.Combine(projectRoot, "node_modules", "express", "package.json")) ||
            !File.Exists(Path.Combine(projectRoot, "dist", "index.html")))
        {
            SetStatus("Setup required", StatusTone.Error, false);
            WriteLog("Keep this launcher in the NodeCraft project folder. Run pnpm install and pnpm build there.");
            return;
        }

        var configuredPort = Environment.GetEnvironmentVariable("PORT") ?? "3001";
        int port;
        if (!int.TryParse(configuredPort, out port) || port < 1 || port > 65535)
        {
            SetStatus("Invalid port", StatusTone.Error, false);
            WriteLog("Set PORT to a number from 1 to 65535, or remove it to use 3001.");
            return;
        }

        currentPort = port;
        serverUrl = "http://127.0.0.1:" + port;
        var info = new ProcessStartInfo("node.exe", "server/index.js")
        {
            WorkingDirectory = projectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        info.EnvironmentVariables["PORT"] = port.ToString();
        info.EnvironmentVariables["NODECRAFT_LAUNCHER"] = "1";

        var child = new Process { StartInfo = info };
        child.OutputDataReceived += ReceiveLog;
        child.ErrorDataReceived += ReceiveLog;
        try
        {
            child.Start();
        }
        catch (Win32Exception error)
        {
            child.Dispose();
            serverUrl = null;
            SetStatus("Node.js not found", StatusTone.Error, false);
            WriteLog("Install Node.js 24 and make sure node.exe is on your PATH.");
            WriteLog(error.Message);
            return;
        }

        server = child;
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();
        SetStatus("Starting...", StatusTone.Pending, false);
        WriteLog("Starting NodeCraft server on " + serverUrl + " ...");
        monitor.Start();
    }

    private void ReceiveLog(object sender, DataReceivedEventArgs args)
    {
        if (args.Data == null || IsDisposed || !IsHandleCreated) return;
        try
        {
            BeginInvoke((Action)delegate
            {
                if (sender != server) return;
                WriteLog(args.Data);
                if (!stopTimer.IsRunning && args.Data.EndsWith("NodeCraft Server running on " + serverUrl, StringComparison.Ordinal))
                    SetStatus("Running • " + serverUrl, StatusTone.Running, true);
            });
        }
        catch (ObjectDisposedException) { }
        catch (InvalidOperationException) { }
    }

    private void StopServer()
    {
        if (server == null || stopTimer.IsRunning) return;
        stopTimer.Start();
        SetStatus("Stopping...", StatusTone.Pending, false);
        try
        {
            server.StandardInput.Close();
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        catch (InvalidOperationException) { }
    }

    private void CheckServer()
    {
        if (!server.HasExited)
        {
            // Allow the server's five-second graceful shutdown deadline to finish.
            if (stopTimer.Elapsed.TotalSeconds >= 8)
            {
                try { server.Kill(); }
                catch (InvalidOperationException) { } // It exited just before Kill.
            }
            return;
        }

        // Drain redirected output before resetting the child state.
        server.WaitForExit();
        var child = server;
        monitor.Stop();
        BeginInvoke((Action)delegate
        {
            var exitCode = child.ExitCode;
            child.Dispose();
            server = null;
            stopTimer.Reset();
            if (exitCode == 0)
                SetStatus("Stopped", StatusTone.Neutral, false);
            else
                SetStatus("Exited (code " + exitCode + ")", StatusTone.Error, false);
            if (closing) Close();
        });
    }

    private void OpenNodeCraft()
    {
        if (string.IsNullOrEmpty(serverUrl)) return;
        try { Process.Start(new ProcessStartInfo(serverUrl) { UseShellExecute = true }); }
        catch (Win32Exception error) { WriteLog(error.Message); }
    }

    private void CopyServerUrl()
    {
        if (string.IsNullOrEmpty(serverUrl)) return;
        try
        {
            Clipboard.SetText(serverUrl);
            copyUrl.Text = "Copied!";
            copyResetTimer.Stop();
            copyResetTimer.Start();
        }
        catch (ExternalException error)
        {
            WriteLog("Clipboard unavailable: " + error.Message);
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs args)
    {
        if (server != null)
        {
            args.Cancel = true;
            closing = true;
            StopServer();
        }
        base.OnFormClosing(args);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            monitor.Dispose();
            copyResetTimer.Dispose();
            if (smallWindowIcon != null) smallWindowIcon.Dispose();
            if (largeWindowIcon != null) largeWindowIcon.Dispose();
            if (headerLogoBitmap != null) headerLogoBitmap.Dispose();
        }
        base.Dispose(disposing);
    }

    private enum StatusTone
    {
        Neutral,
        Pending,
        Running,
        Error
    }

    private sealed class StatusBadge : Control
    {
        private string statusText = "Stopped";
        private StatusTone tone = StatusTone.Neutral;

        public StatusBadge()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Font = new Font("Segoe UI Semibold", 9f, FontStyle.Bold);
            Size = new Size(120, 28);
        }

        public void SetState(string text, StatusTone newTone)
        {
            statusText = text;
            tone = newTone;
            using (var g = CreateGraphics())
            {
                var sz = TextRenderer.MeasureText(g, statusText, Font);
                int h = Math.Max(28, sz.Height + 12);
                int w = sz.Width + 36;
                Size = new Size(w, h);
            }
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent != null ? Parent.BackColor : BgHeader);

            Color dotColor = TextDim;
            Color bgColor = Color.FromArgb(30, 41, 59);
            Color borderColor = BorderSubtle;
            Color fgColor = TextMuted;

            if (tone == StatusTone.Running)
            {
                dotColor = AccentEmerald;
                bgColor = Color.FromArgb(6, 78, 59);
                borderColor = Color.FromArgb(16, 185, 129);
                fgColor = Color.FromArgb(209, 250, 229);
            }
            else if (tone == StatusTone.Pending)
            {
                dotColor = AccentAmber;
                bgColor = Color.FromArgb(69, 39, 10);
                borderColor = Color.FromArgb(217, 119, 6);
                fgColor = Color.FromArgb(254, 243, 199);
            }
            else if (tone == StatusTone.Error)
            {
                dotColor = AccentRose;
                bgColor = Color.FromArgb(69, 15, 24);
                borderColor = Color.FromArgb(220, 38, 38);
                fgColor = Color.FromArgb(254, 226, 226);
            }

            var rect = new RectangleF(1f, 1f, Width - 2.5f, Height - 2.5f);
            float radius = rect.Height - 1f;
            using (var path = CreateRoundRect(rect, radius))
            using (var bgBrush = new SolidBrush(bgColor))
            using (var pen = new Pen(borderColor, 1f))
            {
                g.FillPath(bgBrush, path);
                g.DrawPath(pen, path);
            }

            float dotSize = 8f;
            float dotX = 12f;
            float dotY = (Height - dotSize) / 2f;
            using (var dotBrush = new SolidBrush(dotColor))
            {
                g.FillEllipse(dotBrush, dotX, dotY, dotSize, dotSize);
            }

            var textRect = new Rectangle(24, 0, Width - 32, Height);
            TextRenderer.DrawText(g, statusText, Font, textRect, fgColor, TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.NoPadding);
        }
    }

    private sealed class ModernButton : Button
    {
        private bool hovered;
        private bool pressed;

        public Color FillColor { get; set; }
        public Color HoverColor { get; set; }
        public Color PressedColor { get; set; }
        public Color BorderColor { get; set; }

        public ModernButton()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 0;
            Cursor = Cursors.Hand;
            Font = new Font("Segoe UI Semibold", 9.25f, FontStyle.Bold);
            ForeColor = Color.White;
            Padding = new Padding(14, 7, 14, 7);
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            MinimumSize = new Size(88, 34);
        }

        public override Size GetPreferredSize(Size proposedSize)
        {
            var sz = TextRenderer.MeasureText(Text, Font);
            return new Size(Math.Max(MinimumSize.Width, sz.Width + 28), Math.Max(MinimumSize.Height, sz.Height + 14));
        }

        protected override void OnMouseEnter(EventArgs e) { hovered = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hovered = false; pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent != null ? Parent.BackColor : BgRoot);

            Color fill = Enabled ? (pressed ? PressedColor : (hovered ? HoverColor : FillColor)) : Color.FromArgb(24, 34, 54);
            Color border = Enabled ? BorderColor : Color.FromArgb(35, 48, 72);
            Color fg = Enabled ? ForeColor : Color.FromArgb(82, 98, 122);

            var rect = new RectangleF(1f, 1f, Width - 2.5f, Height - 2.5f);
            using (var path = CreateRoundRect(rect, 8f))
            using (var brush = new SolidBrush(fill))
            using (var pen = new Pen(border, 1f))
            {
                g.FillPath(brush, path);
                g.DrawPath(pen, path);
            }

            if (Focused && ShowFocusCues)
            {
                var focusRect = new RectangleF(2.5f, 2.5f, Width - 5.5f, Height - 5.5f);
                using (var fPath = CreateRoundRect(focusRect, 6f))
                using (var fPen = new Pen(AccentCyan, 1f))
                {
                    g.DrawPath(fPen, fPath);
                }
            }

            TextRenderer.DrawText(g, Text, Font, ClientRectangle, fg, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
        }
    }

    private sealed class BorderedPanel : Panel
    {
        public Color BottomBorderColor { get; set; }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (var pen = new Pen(BottomBorderColor, 1f))
            {
                e.Graphics.DrawLine(pen, 0, Height - 1, Width, Height - 1);
            }
        }
    }

    private sealed class RoundedCard : Panel
    {
        public Color CardBorderColor { get; set; }

        public RoundedCard()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (var pen = new Pen(CardBorderColor, 1f))
            {
                e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
            }
        }
    }

    private static GraphicsPath CreateRoundRect(RectangleF bounds, float radius)
    {
        var path = new GraphicsPath();
        float d = Math.Min(radius, Math.Min(bounds.Width, bounds.Height));
        if (d <= 0.5f)
        {
            path.AddRectangle(bounds);
            return path;
        }
        path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
        path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
        path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
        path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
}
