using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OCEditor.Launcher;

internal sealed class MainForm : Form
{
    private const string AppHost = "app.local";
    private const string AppUrl = "https://app.local/index.html";

    private const int WM_NCHITTEST = 0x0084;
    private const int HTCLIENT = 1;
    private const int HTCAPTION = 2;
    private const int HTLEFT = 10;
    private const int HTRIGHT = 11;
    private const int HTTOP = 12;
    private const int HTTOPLEFT = 13;
    private const int HTTOPRIGHT = 14;
    private const int HTBOTTOM = 15;
    private const int HTBOTTOMLEFT = 16;
    private const int HTBOTTOMRIGHT = 17;
    private const int WM_NCLBUTTONDOWN = 0x00A1;

    private const int APPMODEL_ERROR_NO_PACKAGE = 15700;
    private const int ERROR_INSUFFICIENT_BUFFER = 122;

    private string? _userDataFolder;
    private readonly Dictionary<string, SaveTransfer> _saveTransfers = new();

    private sealed class SaveTransfer
    {
        public required FileStream Stream { get; init; }
        public required string TempPath { get; init; }
        public required string FinalPath { get; init; }
        public required string Name { get; init; }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetCurrentPackageFamilyName(ref int packageFamilyNameLength, StringBuilder? packageFamilyName);

    /// <summary>MSIX/Store 安装时返回包家族名；便携版返回 null。</summary>
    private static string? GetPackageFamilyName()
    {
        try
        {
            var length = 0;
            var result = GetCurrentPackageFamilyName(ref length, null);
            if (result != ERROR_INSUFFICIENT_BUFFER || length <= 1) return null;
            var buffer = new StringBuilder(length);
            result = GetCurrentPackageFamilyName(ref length, buffer);
            return result == 0 ? buffer.ToString() : null;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// 商店版必须把 WebView2 数据放在包自己的 LocalState。
    /// 直接写 %LOCALAPPDATA%\OC editor 会被 MSIX 文件虚拟化，
    /// WebView2 子进程看不到同一个目录，表现就是 IndexedDB 打不开、
    /// 世界列表一直报错、重试也没用。
    /// </summary>
    private static string ResolveUserDataFolder()
    {
        var explicitFolder = Environment.GetEnvironmentVariable("OC_EDITOR_USER_DATA")
            ?? Environment.GetEnvironmentVariable("OC_STUDIO_USER_DATA");
        if (!string.IsNullOrWhiteSpace(explicitFolder)) return explicitFolder;

        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var familyName = GetPackageFamilyName();
        if (!string.IsNullOrEmpty(familyName))
        {
            return Path.Combine(localAppData, "Packages", familyName, "LocalState", "OC editor", "WebView2");
        }
        return Path.Combine(localAppData, "OC editor", "WebView2");
    }

    /// <summary>
    /// 上次异常退出可能留下 WebView2 子进程，继续占用同一个 profile，
    /// 下一次启动就会出现 IndexedDB backing store / Unknown Hard Error。
    /// 只结束命令行里明确指向本应用 user-data-dir 的 msedgewebview2 进程。
    /// </summary>
    private static void KillStaleWebViewProcesses(string userDataFolder)
    {
        try
        {
            var escaped = userDataFolder.Replace("'", "''");
            var script =
                "$ErrorActionPreference='SilentlyContinue'; " +
                $"$p='{escaped}'; " +
                "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | " +
                "Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($p,[StringComparison]::OrdinalIgnoreCase) -ge 0 } | " +
                "ForEach-Object { Stop-Process -Id $_.ProcessId -Force }";
            var info = new ProcessStartInfo("powershell.exe")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            info.ArgumentList.Add("-NoProfile");
            info.ArgumentList.Add("-NonInteractive");
            info.ArgumentList.Add("-ExecutionPolicy");
            info.ArgumentList.Add("Bypass");
            info.ArgumentList.Add("-Command");
            info.ArgumentList.Add(script);
            using var process = Process.Start(info);
            if (process is null) return;
            if (!process.WaitForExit(6000))
            {
                try { process.Kill(entireProcessTree: true); } catch { }
            }
            LauncherLog.Write($"stale WebView2 cleanup finished (exit={process.ExitCode})");
        }
        catch (Exception error)
        {
            LauncherLog.Write($"stale WebView2 cleanup failed: {error.Message}");
        }
    }

    /// <summary>
    /// 异常退出可能留下 LevelDB 的残留 LOCK 文件。确认没有本应用 WebView2
    /// 进程后清理这些零字节锁，避免 IndexedDB backing store 打不开。
    /// </summary>
    private static void ClearStaleLevelDbLocks(string userDataFolder)
    {
        var roots = new[]
        {
            Path.Combine(userDataFolder, "EBWebView", "Default", "IndexedDB"),
            Path.Combine(userDataFolder, "EBWebView", "Default", "Local Storage", "leveldb"),
            Path.Combine(userDataFolder, "EBWebView", "Default", "Session Storage"),
        };
        foreach (var root in roots)
        {
            try
            {
                if (!Directory.Exists(root)) continue;
                foreach (var file in Directory.EnumerateFiles(root, "LOCK", SearchOption.AllDirectories))
                {
                    try
                    {
                        File.Delete(file);
                        LauncherLog.Write($"removed stale leveldb lock: {file}");
                    }
                    catch (Exception error)
                    {
                        LauncherLog.Write($"could not remove lock {file}: {error.Message}");
                    }
                }
            }
            catch (Exception error)
            {
                LauncherLog.Write($"scan locks under {root} failed: {error.Message}");
            }
        }
    }
    private static async Task<CoreWebView2Environment> CreateEnvironmentWithRetryAsync(
        string userDataFolder,
        CoreWebView2EnvironmentOptions options)
    {
        try
        {
            return await CoreWebView2Environment.CreateAsync(null, userDataFolder, options);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            throw;
        }
        catch (Exception error)
        {
            LauncherLog.Write($"WebView2 environment first attempt failed: {error}");
            // 先清 LevelDB LOCK；只有 profile 已被占用时才清残留 WebView2 进程。
            ClearStaleLevelDbLocks(userDataFolder);
            KillStaleWebViewProcesses(userDataFolder);
            ClearStaleLevelDbLocks(userDataFolder);
            await Task.Delay(800);
            LauncherLog.Write("retrying WebView2 environment");
            return await CoreWebView2Environment.CreateAsync(null, userDataFolder, options);
        }
    }
    private static void CopyDirectory(string source, string target, bool overwrite)
    {
        var sourceRoot = new DirectoryInfo(source).FullName;
        Directory.CreateDirectory(target);
        foreach (var dir in Directory.GetDirectories(sourceRoot, "*", SearchOption.AllDirectories))
        {
            Directory.CreateDirectory(dir.Replace(sourceRoot, target));
        }
        foreach (var file in Directory.GetFiles(sourceRoot, "*", SearchOption.AllDirectories))
        {
            var destination = file.Replace(sourceRoot, target);
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            File.Copy(file, destination, overwrite);
        }
    }

    /// <summary>
    /// 只看 IndexedDB 的实际字节数，不能只看目录是否存在。
    /// 首次启动会创建一个空的 WebView2 配置目录；旧逻辑因此误判“已有数据”，
    /// 把 %LOCALAPPDATA%\OC Studio 或旧 OC editor 里的真实数据跳过，用户就看到空库。
    /// </summary>
    private static long IndexedDbBytes(string folder)
    {
        try
        {
            var indexedDb = Path.Combine(folder, "EBWebView", "Default", "IndexedDB");
            if (!Directory.Exists(indexedDb)) return 0;
            long total = 0;
            foreach (var file in Directory.EnumerateFiles(indexedDb, "*", SearchOption.AllDirectories))
            {
                try { total += new FileInfo(file).Length; } catch { /* skip locked file */ }
            }
            return total;
        }
        catch
        {
            return 0;
        }
    }

    private static bool HasUsableData(string folder)
    {
        // 空的 WebView2 profile 通常只有几 KB 的 leveldb 文件；真实库远大于此。
        return IndexedDbBytes(folder) >= 32 * 1024;
    }

    private static string DataMarkerPath(string userDataFolder)
    {
        return Path.Combine(userDataFolder, ".oc-data-initialized");
    }

    private static void MigrateLegacyDataIfNeeded(string userDataFolder)
    {
        try
        {
            // 这个 profile 已经成功启动过：即使用户只建了一个很小的世界，也不能再被旧 profile 覆盖。
            if (File.Exists(DataMarkerPath(userDataFolder)))
            {
                LauncherLog.Write("profile initialized marker present; skip legacy migration");
                return;
            }
            var targetBytes = IndexedDbBytes(userDataFolder);
            var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var sources = new List<string>
            {
                Path.Combine(localAppData, "OC editor", "WebView2"),
                Path.Combine(localAppData, "OC Studio", "WebView2"),
            };
            var familyName = GetPackageFamilyName();
            if (!string.IsNullOrEmpty(familyName))
            {
                // 旧版 MSIX 可能被文件虚拟化写到这些位置，也一并迁移。
                sources.Add(Path.Combine(localAppData, "Packages", familyName, "LocalState", "OC Studio", "WebView2"));
                sources.Add(Path.Combine(localAppData, "Packages", familyName, "LocalCache", "Local", "OC editor", "WebView2"));
                sources.Add(Path.Combine(localAppData, "Packages", familyName, "LocalCache", "Local", "OC Studio", "WebView2"));
            }

            string? bestSource = null;
            long bestBytes = 0;
            foreach (var source in sources)
            {
                if (!Directory.Exists(source)) continue;
                if (string.Equals(Path.GetFullPath(source), Path.GetFullPath(userDataFolder), StringComparison.OrdinalIgnoreCase)) continue;
                var bytes = IndexedDbBytes(source);
                LauncherLog.Write($"legacy candidate: {source} ({bytes} bytes)");
                if (bytes > bestBytes)
                {
                    bestBytes = bytes;
                    bestSource = source;
                }
            }

            if (bestSource is null || bestBytes < 64 * 1024)
            {
                LauncherLog.Write($"no usable legacy WebView2 data found (target {targetBytes} bytes)");
                return;
            }

            // 目标里只有空壳（几十 KB 的 leveldb）时迁移；即使目标已经
            // 被首次启动创建过一点 schema，只要远小于旧库也恢复旧库。
            // 目标本身是完整库时绝不覆盖。
            if (targetBytes >= 256 * 1024 && targetBytes * 4 >= bestBytes)
            {
                LauncherLog.Write($"user data already usable: target {targetBytes} bytes, legacy {bestBytes} bytes");
                return;
            }

            var backup = $"{userDataFolder}.before-migration-{DateTime.Now:yyyyMMdd-HHmmss}";
            try
            {
                if (Directory.Exists(userDataFolder))
                {
                    Directory.Move(userDataFolder, backup);
                    LauncherLog.Write($"empty/broken profile backed up to {backup}");
                }
                LauncherLog.Write($"migrating data from {bestSource} to {userDataFolder} ({bestBytes} bytes)");
                CopyDirectory(bestSource, userDataFolder, overwrite: true);
                if (!HasUsableData(userDataFolder))
                {
                    throw new IOException("migration produced no usable IndexedDB data");
                }
                LauncherLog.Write("data migration finished");
            }
            catch (Exception error)
            {
                LauncherLog.Write($"data migration failed: {error}");
                try
                {
                    if (Directory.Exists(userDataFolder) && !HasUsableData(userDataFolder))
                    {
                        Directory.Delete(userDataFolder, recursive: true);
                    }
                    if (!Directory.Exists(userDataFolder) && Directory.Exists(backup))
                    {
                        Directory.Move(backup, userDataFolder);
                        LauncherLog.Write("restored pre-migration profile after failure");
                    }
                }
                catch (Exception restoreError)
                {
                    LauncherLog.Write($"restore after failed migration also failed: {restoreError}");
                }
            }
        }
        catch (Exception error)
        {
            LauncherLog.Write($"data migration check failed: {error}");
        }
    }
    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    private readonly WebView2 _webView = new();
    private readonly Label _loading = new();
    private CoreWebView2Environment? _environment;

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        // Windows 11 DWM 圆角；Windows 10 会安全地忽略。
        var preference = 2; // DWMWCP_ROUND
        _ = DwmSetWindowAttribute(Handle, 33, ref preference, sizeof(int));
    }

    public MainForm()
    {
        Text = "OC editor";
        var workArea = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1920, 1080);
        Width = Math.Clamp((int)(workArea.Width * 0.92), 1100, Math.Max(1100, workArea.Width - 24));
        Height = Math.Clamp((int)(workArea.Height * 0.92), 700, Math.Max(700, workArea.Height - 24));
        MinimumSize = new Size(1100, 700);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.None;
        Padding = new Padding(1);
        BackColor = Color.FromArgb(28, 27, 26);
        ForeColor = Color.FromArgb(227, 223, 216);
        DoubleBuffered = true;

        var iconPath = Path.Combine(AppContext.BaseDirectory, "oceditor.ico");
        if (File.Exists(iconPath))
        {
            Icon = new Icon(iconPath);
        }

        _webView.Dock = DockStyle.Fill;
        _webView.DefaultBackgroundColor = Color.FromArgb(28, 27, 26);
        _webView.AllowExternalDrop = false;
        _webView.Visible = false;

        _loading.Dock = DockStyle.Fill;
        _loading.TextAlign = ContentAlignment.MiddleCenter;
        _loading.Text = "正在启动 OC editor…";
        _loading.Font = new Font("Segoe UI", 12f);
        _loading.BackColor = Color.FromArgb(28, 27, 26);
        _loading.ForeColor = Color.FromArgb(165, 160, 152);

        Controls.Add(_webView);
        Controls.Add(_loading);

        Shown += OnShown;
        Resize += (_, _) =>
        {
            if (WindowState == FormWindowState.Normal)
            {
                MaximizedBounds = Screen.FromControl(this).WorkingArea;
            }
            PostWindowState();
        };
        FormClosed += (_, _) =>
        {
            _webView.Dispose();
        };
    }

    private async void OnShown(object? sender, EventArgs e)
    {
        try
        {
            LauncherLog.Write("MainForm shown");
            MaximizedBounds = Screen.FromControl(this).WorkingArea;
            var wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            if (!File.Exists(Path.Combine(wwwroot, "index.html")))
            {
                ShowFatal("静态资源缺失", $"找不到 wwwroot/index.html：\n{wwwroot}");
                return;
            }

            // WebView2 会把 index.html 缓存在用户数据目录里；安装新版本后同一个 URL
            // 可能仍然加载旧 chunk。用 index.html 的写入时间做 cache-bust。
            var appUrl = $"{AppUrl}?v={File.GetLastWriteTimeUtc(Path.Combine(wwwroot, "index.html")).Ticks}";

            var userDataFolder = ResolveUserDataFolder();
            _userDataFolder = userDataFolder;
            LauncherLog.Write($"user data folder: {userDataFolder} (packaged={GetPackageFamilyName() is not null})");

            // 0.18.1 及更早版本的产品名是 "OC Studio"，数据放在
            // %LOCALAPPDATA%\OC Studio\WebView2。改名后首次启动时把旧数据复制过来，
            // 旧目录保留不动，方便回滚；升级不会丢角色、关系、图片和动画。
            // MSIX 商店版额外迁移到包自己的 LocalState，避免 WebView2 子进程
            // 看不到被文件虚拟化的 %LOCALAPPDATA%\OC editor。
            ClearStaleLevelDbLocks(userDataFolder);
            MigrateLegacyDataIfNeeded(userDataFolder);

            Directory.CreateDirectory(userDataFolder);

            var options = new CoreWebView2EnvironmentOptions
            {
                AreBrowserExtensionsEnabled = false,
                EnableTrackingPrevention = true,
            };

            LauncherLog.Write("creating WebView2 environment");
            _environment = await CreateEnvironmentWithRetryAsync(userDataFolder, options);
            LauncherLog.Write("environment ready; ensuring core");
            await _webView.EnsureCoreWebView2Async(_environment);
            LauncherLog.Write("core ready");

            var core = _webView.CoreWebView2;
            LauncherLog.Write($"webview2 runtime {_environment?.BrowserVersionString ?? "unknown"}");
            core.SetVirtualHostNameToFolderMapping(
                AppHost,
                wwwroot,
                CoreWebView2HostResourceAccessKind.Allow);

            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreBrowserAcceleratorKeysEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            try
            {
                var savesFolder = SaveFolderPath();
                Directory.CreateDirectory(savesFolder);
                core.SetVirtualHostNameToFolderMapping(
                    "saves.local",
                    savesFolder,
                    CoreWebView2HostResourceAccessKind.Allow);
            }
            catch (Exception error)
            {
                // saves 路径不可用时仍要允许应用进入；保存/恢复会给出明确错误。
                LauncherLog.Write($"saves folder mapping skipped: {error.Message}");
            }

            core.Settings.IsWebMessageEnabled = true;

            core.WebMessageReceived += (_, args) => HandleWindowMessage(args.WebMessageAsJson);

            // 离线硬约束：除本地虚拟主机和 WebView 内部 scheme 外，一律拒绝。
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, args) =>
            {
                if (TryServeLatestSave(args)) return;
                if (IsAllowedUri(args.Request.Uri)) return;
                args.Response = _environment!.CreateWebResourceResponse(
                    Stream.Null,
                    403,
                    "Blocked by OC editor offline policy",
                    "Content-Type: text/plain; charset=utf-8");
            };

            core.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                if (Uri.TryCreate(args.Uri, UriKind.Absolute, out var uri) &&
                    uri.Scheme == Uri.UriSchemeHttps &&
                    string.Equals(uri.Host, AppHost, StringComparison.OrdinalIgnoreCase))
                {
                    _webView.Source = uri;
                }
            };

            core.NavigationCompleted += (_, args) =>
            {
                LauncherLog.Write($"navigation completed: success={args.IsSuccess} status={args.WebErrorStatus}");
                _loading.Visible = false;
                _webView.Visible = true;
                _webView.BringToFront();
                try
                {
                    File.WriteAllText(DataMarkerPath(userDataFolder), DateTime.UtcNow.ToString("O"));
                }
                catch (Exception markerError)
                {
                    LauncherLog.Write($"could not write profile marker: {markerError.Message}");
                }
                if (!args.IsSuccess)
                {
                    MessageBox.Show(
                        this,
                        $"页面加载失败：{args.WebErrorStatus}\n\n请确认 out 静态资源完整。",
                        "OC editor",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                }
            };

            core.ProcessFailed += (_, args) =>
            {
                MessageBox.Show(
                    this,
                    $"WebView2 渲染进程异常：{args.ProcessFailedKind}",
                    "OC editor",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            };

            core.DownloadStarting += (_, args) =>
            {
                var suggested = Path.GetFileName(args.ResultFilePath);
                if (string.IsNullOrWhiteSpace(suggested)) suggested = "oc-editor-backup.zip";
                if (suggested.StartsWith("oc-auto-save-", StringComparison.OrdinalIgnoreCase) ||
                    suggested.StartsWith("oc-save-all-", StringComparison.OrdinalIgnoreCase))
                {
                    try
                    {
                        var saves = SaveFolderPath();
                        Directory.CreateDirectory(saves);
                        var finalPath = Path.Combine(saves, suggested);
                        var partPath = finalPath + ".part";
                        try { File.Delete(partPath); } catch { }
                        args.ResultFilePath = partPath;
                        args.Handled = true;
                        var operation = args.DownloadOperation;
                        operation.StateChanged += (_, __) =>
                        {
                            try
                            {
                                if (operation.State == CoreWebView2DownloadState.Completed)
                                {
                                    File.Move(partPath, finalPath, overwrite: true);
                                    PruneSaveFolder();
                                    PostSaveResult(true, suggested, finalPath, null);
                                    LauncherLog.Write($"snapshot completed: {finalPath}");
                                }
                                else if (operation.State == CoreWebView2DownloadState.Interrupted)
                                {
                                    try { File.Delete(partPath); } catch { }
                                    PostSaveResult(false, suggested, null, $"下载中断：{operation.InterruptReason}");
                                    LauncherLog.Write($"snapshot interrupted: {suggested} ({operation.InterruptReason})");
                                }
                            }
                            catch (Exception error)
                            {
                                try { File.Delete(partPath); } catch { }
                                PostSaveResult(false, suggested, null, error.Message);
                                LauncherLog.Write($"snapshot finalize failed: {error.Message}");
                            }
                        };
                        LauncherLog.Write($"snapshot started: {suggested}");
                    }
                    catch (Exception error)
                    {
                        LauncherLog.Write($"auto save failed: {error.Message}");
                        args.Cancel = true;
                    }
                    return;
                }
                using var dialog = new SaveFileDialog
                {
                    Title = "保存文件",
                    FileName = suggested,
                    Filter = "OC editor 文件 (*.ocbak;*.zip;*.json;*.ocmap;*.png;*.jpg;*.jpeg)|*.ocbak;*.zip;*.json;*.ocmap;*.png;*.jpg;*.jpeg|OC editor 分类备份 (*.ocbak)|*.ocbak|所有文件 (*.*)|*.*",
                    AddExtension = true,
                    OverwritePrompt = true,
                };
                if (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    args.ResultFilePath = dialog.FileName;
                }
                else
                {
                    args.Cancel = true;
                }
            };

            LauncherLog.Write($"navigating to {appUrl}");
            _webView.Source = new Uri(appUrl);
            PostWindowState();
        }
        catch (WebView2RuntimeNotFoundException ex)
        {
            LauncherLog.Write($"WebView2 runtime missing: {ex.Message}");
            ShowWebView2Missing();
        }
        catch (COMException ex) when ((uint)ex.HResult == 0x800700AA)
        {
            LauncherLog.Write($"WebView2 user data folder busy: {ex}");
            ShowFatal(
                "WebView2 数据目录被占用",
                "另一个 OC editor 窗口或残留的 WebView2 进程正在使用数据目录。\n\n" +
                "请关闭所有 OC editor 窗口后重试；如果仍然失败，请重启电脑。\n\n" +
                $"系统信息：{ex.Message}");
        }
        catch (UnauthorizedAccessException ex)
        {
            LauncherLog.Write($"WebView2 user data folder inaccessible: {ex}");
            ShowFatal(
                "无法访问用户数据目录",
                "OC editor 无法写入以下目录：\n" +
                Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "OC editor",
                    "WebView2") +
                "\n\n请检查文件夹权限、磁盘空间，或以当前用户身份重新登录后重试。");
        }
        catch (Exception ex)
        {
            LauncherLog.Write($"fatal in MainForm: {ex}");
            ShowFatal("启动失败", ex.ToString());
        }
    }

    private void ShowWebView2Missing()
    {
        var answer = MessageBox.Show(
            "OC editor 需要 Microsoft Edge WebView2 Runtime。\n\n" +
            "Windows 11 通常已内置；Windows 10 可能需要单独安装。\n" +
            "是否打开微软官方下载页面？（安装完成后重新打开 OC editor 即可）",
            "缺少 WebView2 Runtime",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning);
        if (answer != DialogResult.Yes) return;
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = "https://go.microsoft.com/fwlink/p/?LinkId=2124703",
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            LauncherLog.Write($"open WebView2 download page failed: {ex.Message}");
        }
    }

    private string SaveFolderPath()
    {
        var parent = Path.GetDirectoryName(_userDataFolder ?? string.Empty);
        if (string.IsNullOrWhiteSpace(parent))
        {
            parent = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "OC editor");
        }
        return Path.Combine(parent, "saves");
    }

    private void OpenSaveFolder()
    {
        try
        {
            var folder = SaveFolderPath();
            Directory.CreateDirectory(folder);
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{folder}\"",
                UseShellExecute = true,
            });
        }
        catch (Exception error)
        {
            LauncherLog.Write($"open save folder failed: {error.Message}");
        }
    }

    private void OpenDataFolder()
    {
        try
        {
            var saves = SaveFolderPath();
            var folder = Path.GetDirectoryName(saves) ?? saves;
            Directory.CreateDirectory(folder);
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{folder}\"",
                UseShellExecute = true,
            });
        }
        catch (Exception error)
        {
            LauncherLog.Write($"open data folder failed: {error.Message}");
        }
    }

    private void PostSaveResult(bool ok, string name, string? path, string? error)
    {
        try
        {
            _webView.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(new
            {
                type = "oc-save-result",
                ok,
                name,
                path,
                error,
            }));
        }
        catch (Exception writeError)
        {
            LauncherLog.Write($"post save result failed: {writeError.Message}");
        }
    }

    private bool TryServeLatestSave(CoreWebView2WebResourceRequestedEventArgs args)
    {
        try
        {
            if (!Uri.TryCreate(args.Request.Uri, UriKind.Absolute, out var uri)) return false;
            if (!string.Equals(uri.AbsolutePath, "/__latest-save.zip", StringComparison.Ordinal)) return false;
            var folder = SaveFolderPath();
            var latest = Directory.Exists(folder)
                ? Directory.GetFiles(folder, "oc-*.zip")
                    .Select(path => new FileInfo(path))
                    .OrderByDescending(file => file.LastWriteTimeUtc)
                    .FirstOrDefault()
                : null;
            if (latest is null || _environment is null)
            {
                args.Response = _environment?.CreateWebResourceResponse(
                    Stream.Null, 404, "Not Found", "Content-Type: text/plain\r\nCache-Control: no-store")!;
                return true;
            }
            var stream = File.OpenRead(latest.FullName);
            args.Response = _environment.CreateWebResourceResponse(
                stream,
                200,
                "OK",
                "Content-Type: application/zip\r\nCache-Control: no-store");
            LauncherLog.Write($"serving latest save: {latest.FullName}");
            return true;
        }
        catch (Exception error)
        {
            LauncherLog.Write($"serve latest save failed: {error.Message}");
            return false;
        }
    }
    private void PruneSaveFolder()
    {
        try
        {
            var folder = SaveFolderPath();
            if (!Directory.Exists(folder)) return;
            var files = Directory.EnumerateFiles(folder, "oc-*.zip")
                .Select(path => new FileInfo(path))
                .OrderByDescending(file => file.LastWriteTimeUtc)
                .Skip(30)
                .ToArray();
            foreach (var file in files)
            {
                try { file.Delete(); } catch { }
            }
            // 崩溃可能留下未完成的 .part；只清理超过一小时的残片，避免删掉正在写的文件。
            foreach (var part in Directory.EnumerateFiles(folder, "oc-*.zip.part"))
            {
                try
                {
                    var info = new FileInfo(part);
                    if (DateTime.UtcNow - info.LastWriteTimeUtc > TimeSpan.FromHours(1)) info.Delete();
                }
                catch { }
            }
        }
        catch (Exception error)
        {
            LauncherLog.Write($"prune save folder failed: {error.Message}");
        }
    }

    private static string? StringProperty(JsonElement root, string name)
    {
        return root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;
    }

    private void BeginSaveTransfer(JsonElement root)
    {
        var requestId = StringProperty(root, "requestId");
        var name = StringProperty(root, "name");
        if (string.IsNullOrWhiteSpace(requestId) || string.IsNullOrWhiteSpace(name))
        {
            PostSaveResult(false, name ?? "unknown", null, "保存请求缺少文件名");
            return;
        }
        if (Path.GetFileName(name) != name ||
            !(name.StartsWith("oc-auto-save-", StringComparison.OrdinalIgnoreCase) ||
              name.StartsWith("oc-save-all-", StringComparison.OrdinalIgnoreCase)) ||
            !name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
        {
            PostSaveResult(false, name, null, "保存文件名无效");
            return;
        }
        try
        {
            var target = StringProperty(root, "target");
            string finalPath;
            if (string.Equals(target, "dialog", StringComparison.OrdinalIgnoreCase))
            {
                using var dialog = new SaveFileDialog
                {
                    Title = "导出 OC editor 备份",
                    FileName = name,
                    Filter = "OC editor ZIP 备份 (*.zip)|*.zip|所有文件 (*.*)|*.*",
                    InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    AddExtension = true,
                    OverwritePrompt = true,
                };
                if (dialog.ShowDialog() != DialogResult.OK)
                {
                    PostSaveResult(false, name, null, "用户取消了保存");
                    return;
                }
                finalPath = dialog.FileName;
            }
            else
            {
                var folder = SaveFolderPath();
                Directory.CreateDirectory(folder);
                finalPath = Path.Combine(folder, name);
            }
            var tempPath = finalPath + ".part";
            try { File.Delete(tempPath); } catch { }
            var stream = new FileStream(
                tempPath,
                FileMode.Create,
                FileAccess.Write,
                FileShare.None,
                64 * 1024,
                FileOptions.SequentialScan);
            _saveTransfers[requestId] = new SaveTransfer
            {
                Stream = stream,
                TempPath = tempPath,
                FinalPath = finalPath,
                Name = name,
            };
            LauncherLog.Write($"direct save started: {name}");
        }
        catch (Exception error)
        {
            PostSaveResult(false, name, null, error.Message);
            LauncherLog.Write($"direct save begin failed: {error.Message}");
        }
    }

    private void WriteSaveChunk(JsonElement root)
    {
        var requestId = StringProperty(root, "requestId");
        var data = StringProperty(root, "data");
        if (requestId is null || data is null || !_saveTransfers.TryGetValue(requestId, out var transfer))
        {
            PostSaveResult(false, "unknown", null, "保存会话不存在或已中断");
            return;
        }
        try
        {
            var bytes = Convert.FromBase64String(data);
            transfer.Stream.Write(bytes, 0, bytes.Length);
        }
        catch (Exception error)
        {
            AbortSaveTransfer(requestId, error.Message);
        }
    }

    private void EndSaveTransfer(JsonElement root)
    {
        var requestId = StringProperty(root, "requestId");
        if (requestId is null || !_saveTransfers.TryGetValue(requestId, out var transfer))
        {
            PostSaveResult(false, "unknown", null, "保存会话不存在");
            return;
        }
        _saveTransfers.Remove(requestId);
        try
        {
            transfer.Stream.Flush(flushToDisk: true);
            transfer.Stream.Dispose();
            File.Move(transfer.TempPath, transfer.FinalPath, overwrite: true);
            PruneSaveFolder();
            PostSaveResult(true, transfer.Name, transfer.FinalPath, null);
            LauncherLog.Write($"direct save completed: {transfer.FinalPath}");
        }
        catch (Exception error)
        {
            try { transfer.Stream.Dispose(); } catch { }
            try { File.Delete(transfer.TempPath); } catch { }
            PostSaveResult(false, transfer.Name, null, error.Message);
            LauncherLog.Write($"direct save end failed: {error.Message}");
        }
    }

    private void AbortSaveTransfer(string requestId, string errorMessage)
    {
        if (!_saveTransfers.Remove(requestId, out var transfer)) return;
        try { transfer.Stream.Dispose(); } catch { }
        try { File.Delete(transfer.TempPath); } catch { }
        PostSaveResult(false, transfer.Name, null, errorMessage);
        LauncherLog.Write($"direct save aborted: {errorMessage}");
    }

    private void HandleWindowMessage(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (!root.TryGetProperty("type", out var type) ||
                !root.TryGetProperty("action", out var actionElement))
            {
                return;
            }
            if (type.GetString() == "oc-save")
            {
                var action = actionElement.GetString();
                if (action == "begin")
                {
                    BeginSaveTransfer(root);
                }
                else if (action == "chunk")
                {
                    WriteSaveChunk(root);
                }
                else if (action == "end")
                {
                    EndSaveTransfer(root);
                }
                else if (action == "open")
                {
                    OpenSaveFolder();
                }
                else if (action == "open-data")
                {
                    OpenDataFolder();
                }
                else if (action == "latest")
                {
                    var folder = SaveFolderPath();
                    var latest = Directory.Exists(folder)
                        ? Directory.GetFiles(folder, "oc-*.zip")
                            .Select(path => new FileInfo(path))
                            .OrderByDescending(file => file.LastWriteTimeUtc)
                            .FirstOrDefault()
                        : null;
                    _webView.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(new
                    {
                        type = "oc-latest-save",
                        name = latest?.Name,
                        path = latest?.FullName,
                    }));
                }
                else if (action == "path")

                {
                    _webView.CoreWebView2?.PostWebMessageAsJson(
                        JsonSerializer.Serialize(new
                        {
                            type = "oc-save-folder",
                            path = SaveFolderPath(),
                        }));
                }
                return;
            }
            if (type.GetString() != "oc-window")
            {
                return;
            }

            switch (actionElement.GetString())
            {
                case "drag":
                    ReleaseCapture();
                    SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
                    break;
                case "minimize":
                    WindowState = FormWindowState.Minimized;
                    break;
                case "toggleMaximize":
                    WindowState = WindowState == FormWindowState.Maximized
                        ? FormWindowState.Normal
                        : FormWindowState.Maximized;
                    PostWindowState();
                    break;
                case "close":
                    Close();
                    break;
                case "state":
                    PostWindowState();
                    break;
            }
        }
        catch (Exception ex)
        {
            LauncherLog.Write($"window message error: {ex.Message}");
        }
    }

    private void PostWindowState()
    {
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null) return;
            var maximized = WindowState == FormWindowState.Maximized ? "true" : "false";
            core.PostWebMessageAsJson(
                $"{{\"type\":\"oc-window-state\",\"maximized\":{maximized}}}");
        }
        catch
        {
            // 初始化早期 CoreWebView2 尚不可用。
        }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCHITTEST && WindowState == FormWindowState.Normal)
        {
            base.WndProc(ref m);
            if ((int)m.Result == HTCLIENT)
            {
                var screenX = (short)((long)m.LParam & 0xFFFF);
                var screenY = (short)(((long)m.LParam >> 16) & 0xFFFF);
                var point = PointToClient(new Point(screenX, screenY));
                const int grip = 7;
                var left = point.X <= grip;
                var right = point.X >= ClientSize.Width - grip;
                var top = point.Y <= grip;
                var bottom = point.Y >= ClientSize.Height - grip;

                if (top && left) m.Result = (IntPtr)HTTOPLEFT;
                else if (top && right) m.Result = (IntPtr)HTTOPRIGHT;
                else if (bottom && left) m.Result = (IntPtr)HTBOTTOMLEFT;
                else if (bottom && right) m.Result = (IntPtr)HTBOTTOMRIGHT;
                else if (left) m.Result = (IntPtr)HTLEFT;
                else if (right) m.Result = (IntPtr)HTRIGHT;
                else if (top) m.Result = (IntPtr)HTTOP;
                else if (bottom) m.Result = (IntPtr)HTBOTTOM;
            }
            return;
        }

        base.WndProc(ref m);
    }

    private static bool IsAllowedUri(string uriText)
    {
        if (string.IsNullOrWhiteSpace(uriText)) return false;
        if (!Uri.TryCreate(uriText, UriKind.Absolute, out var uri)) return false;
        if (uri.Scheme is "data" or "blob" or "about" or "devtools") return true;
        if (string.Equals(uri.Host, "saves.local", StringComparison.OrdinalIgnoreCase)) return true;
        return string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
            && string.Equals(uri.Host, AppHost, StringComparison.OrdinalIgnoreCase);
    }

    private void ShowFatal(string title, string message)
    {
        _loading.Visible = false;
        MessageBox.Show(this, message, title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }
}
