// Built in memory by Windows PowerShell on the disposable hosted VM.
// No input, screen reads or capture on the inherited desktop. The private
// desktop contains one borderless color chart and one verified package.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

public sealed class StillcutSurface {
    static readonly Color[] chart = {
        Color.FromArgb(218,49,71), Color.FromArgb(36,186,84), Color.FromArgb(50,96,214),
        Color.FromArgb(248,185,39), Color.FromArgb(180,50,203)
    };

    static void Draw(Graphics g, int w, int h, bool flip) {
        for (int i = 0; i < 4; i++) {
            using (var b = new SolidBrush(chart[i == 3 && flip ? 4 : i]))
                g.FillRectangle(b, i % 2 * (w / 2), i / 2 * (h / 2), (w + 1) / 2, (h + 1) / 2);
        }
    }

    static bool Near(Color c, int i, int tolerance) {
        return Math.Abs(c.R - chart[i].R) <= tolerance &&
               Math.Abs(c.G - chart[i].G) <= tolerance && Math.Abs(c.B - chart[i].B) <= tolerance;
    }

    static void CheckPng(string file) {
        using (var png = new Bitmap(file)) {
            if (png.RawFormat.Guid != ImageFormat.Png.Guid || png.Width != 480 || png.Height != 320)
                throw new Exception("Expected a 480x320 PNG from the area selection.");
            for (int i = 0; i < 4; i++)
                if (!Near(png.GetPixel(i % 2 * 240 + 120, i / 2 * 160 + 80), i, 8))
                    throw new Exception("Wrong color in selected PNG quadrant " + i + ".");
        }
    }

    // Independent software reference, available even without a window station.
    public static void WriteReference(string dir) {
        using (var surface = new Bitmap(800, 600)) {
            for (int i = 0; i < 12; i++) {
                using (var g = Graphics.FromImage(surface)) Draw(g, 800, 600, i >= 6);
                string path = Path.Combine(dir, "frame-" + i.ToString("D2") + ".png");
                using (var crop = surface.Clone(new Rectangle(160, 140, 480, 320), PixelFormat.Format24bppRgb))
                    crop.Save(path, ImageFormat.Png);
                if (i == 0) CheckPng(path);
            }
        }
    }

    public static int CheckFrames(string raw) {
        int frames = 0, amber = 0, violet = 0;
        using (var reader = new BinaryReader(File.OpenRead(raw))) {
            const int size = 160 * 96 * 3;
            while (reader.BaseStream.Position < reader.BaseStream.Length) {
                byte[] data = reader.ReadBytes(size);
                if (data.Length != size) throw new Exception("Truncated decoded frame.");
                frames++;
                for (int i = 0; i < 4; i++) {
                    int p = ((i / 2 * 48 + 24) * 160 + i % 2 * 80 + 40) * 3;
                    Color c = Color.FromArgb(data[p], data[p+1], data[p+2]);
                    if (i < 3 && !Near(c, i, 32)) break;
                    if (i == 3 && Near(c, 3, 32)) amber++;
                    if (i == 3 && Near(c, 4, 32)) violet++;
                }
            }
        }
        if (frames < 10 || amber < 2 || violet < 2 || amber + violet < frames * 0.8)
            throw new Exception("Too few frames or the synthetic color change was missing.");
        return frames;
    }

    readonly string name = "StillcutTest-" + Guid.NewGuid().ToString("N");
    IntPtr desktop, job, window;
    Process app;
    Form form;
    int w, h;
    bool flip;
    string phase = "chart";
    string diagnostic;

    void Phase(string step) {
        phase = step;
        Console.WriteLine("Private Stillcut fixture: " + phase);
    }

    public static string Run(ProcessStartInfo start, string projects, bool video) {
        if (Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT") != "github-hosted" ||
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true" ||
            Environment.GetEnvironmentVariable("GITHUB_EVENT_NAME") != "workflow_dispatch" ||
            Environment.GetEnvironmentVariable("GITHUB_REF") != "refs/heads/" + Environment.GetEnvironmentVariable("DEFAULT_BRANCH") ||
            !Environment.Is64BitProcess || !Environment.Is64BitOperatingSystem)
            throw new Exception("The capture fixture requires a hosted Windows job.");
        if (!Environment.UserInteractive || Process.GetCurrentProcess().SessionId == 0)
            return "no interactive session";
        var host = new StillcutSurface();
        string skip = null;
        Exception failure = null;
        // A new thread has no HWNDs or hooks and can bind to a private desktop.
        var thread = new Thread(delegate() {
            try { skip = host.Exercise(start, projects, video); }
            catch (Exception e) { failure = e; }
        });
        // Avoid an STA's hidden OLE window before SetThreadDesktop. We query
        // UI Automation only on the separate app, never on this form.
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
        thread.Join();
        if (host.desktop != IntPtr.Zero) CloseDesktop(host.desktop);
        if (failure != null) throw failure;
        return skip;
    }

    string Exercise(ProcessStartInfo start, string projects, bool video) {
        IntPtr original = OpenInputDesktop(0, false, 0x101);
        if (original == IntPtr.Zero) return "input desktop unavailable";
        try {
            if (ObjectName(original) != "Default") return "locked or nonstandard window station";
            desktop = CreateDesktop(name, null, IntPtr.Zero, 0, 0x1c7, IntPtr.Zero);
            if (desktop == IntPtr.Zero || !SetThreadDesktop(desktop) ||
                ObjectName(GetThreadDesktop(GetCurrentThreadId())) != name || !SwitchDesktop(desktop))
                return "cannot isolate the input desktop";
            if (!SpinWait.SpinUntil(IsActive, 2000)) return "private desktop did not activate";
            if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero || GetSystemMetrics(80) != 1)
                return "no single DPI-aware synthetic display";
            w = GetSystemMetrics(0);
            h = GetSystemMetrics(1);
            if (w < 800 || h < 600 || w > 3840 || h > 2160) return "unsupported virtual display size";
            using (form = new Form()) {
                form.FormBorderStyle = FormBorderStyle.None;
                form.AutoScaleMode = AutoScaleMode.None;
                form.StartPosition = FormStartPosition.Manual;
                form.ShowInTaskbar = false;
                form.Bounds = new Rectangle(0, 0, w, h);
                form.Paint += delegate(object sender, PaintEventArgs e) { Draw(e.Graphics, w, h, flip); };
                form.Show();
                form.Activate();
                if (!Wait(4000, ChartVisible)) return "the private display cannot render the reference chart";
                Phase("launch installed application");
                StartInstalled(start);
                if (!Wait(45000, WelcomeVisible))
                    throw new Exception("Stillcut setup did not paint the visible blue Get started button.");
                Phase("skip onboarding");
                // Invoke Skip directly. An early Escape may reach the native
                // window before the WebView has focused a setup control.
                if (!Wait(10000, SkipSetup) || !Wait(15000, RecorderReady))
                    throw new Exception("The recorder did not open after setup.");
                Pause(500);
                Phase("open area picker");
                KeysTo(window, 0x11, 0x10, 0x32); // Ctrl+Shift+2
                if (!Wait(18000, AreaVisible)) throw new Exception("Area selector did not render.");
                Phase("select central 480x320 region");
                Pause(400);
                Move(w/2-240, h/2-160);
                Mouse(2);
                Pause(150);
                Move(w/2+240, h/2+160);
                Mouse(4);
                Pause(300);
                Phase("save screenshot");
                KeysTo(window, 0x0d); // Enter commits just the selection.
                CheckPng(Project(projects, "*.png"));
                Phase("verified four-color PNG");
                if (video) {
                    // Saving the PNG can finish while the editor is still
                    // loading. Wait for the new window state before sending
                    // a shortcut, especially on cold ARM64 runners.
                    if (!Wait(30000, EditorReady)) throw new Exception("Screenshot editor did not become ready.");
                    Phase("start recording");
                    KeysTo(window, 0x11, 0x10, 0x36); // Ctrl+Shift+6
                    if (!Wait(15000, ChartVisible)) throw new Exception("Recording did not reveal the chart.");
                    Phase("animate chart");
                    for (int i = 0; i < 10; i++) {
                        flip = !flip;
                        form.Refresh();
                        Pause(420);
                        if (!ChartVisible()) throw new Exception("Synthetic recording lost its isolated surface.");
                    }
                    Phase("stop recording");
                    form.Activate();
                    if (!Wait(2500, delegate { return GetForegroundWindow() == form.Handle && ChartVisible(); }))
                        throw new Exception("The synthetic chart did not gain focus.");
                    KeysTo(form.Handle, 0x11, 0x10, 0x36);
                    Project(projects, "*.mp4");
                }
                if (!Wait(30000, EditorReady))
                    throw new Exception("Editor did not return after capture.");
                uint pid;
                uint ui = GetWindowThreadProcessId(window, out pid);
                if (ui == 0 || pid != app.Id || !PostThreadMessageW(ui, 0x12, UIntPtr.Zero, IntPtr.Zero) ||
                    !app.WaitForExit(15000) || app.ExitCode != 0)
                    throw new Exception("The isolated app did not quit cleanly.");
            }
            return null;
        } finally {
            // End only our job (including an encoder if the test failed)
            // before returning to the runner's desktop.
            try {
                if (job != IntPtr.Zero && (!TerminateJobObject(job, 1) || !SpinWait.SpinUntil(JobEmpty, 5000)))
                    throw new Exception("Could not stop the isolated job.");
                if (IsActive() && !SwitchDesktop(original)) throw new Exception("Could not restore the hosted desktop.");
            } finally {
                if (job != IntPtr.Zero) CloseHandle(job);
                if (app != null) app.Dispose();
                CloseDesktop(original);
            }
        }
    }

    static string ObjectName(IntPtr obj) {
        var nameBuffer = new StringBuilder(256);
        int length;
        return GetUserObjectInformation(obj, 2, nameBuffer, 512, out length) ? nameBuffer.ToString() : "";
    }

    bool IsActive() {
        IntPtr input = OpenInputDesktop(0, false, 1);
        if (input == IntPtr.Zero) return false;
        try { return ObjectName(input) == name; }
        finally { CloseDesktop(input); }
    }

    void RequirePrivate() {
        if (!IsActive() || ObjectName(GetThreadDesktop(GetCurrentThreadId())) != name)
            throw new Exception("Private desktop lost focus. Aborting fixture.");
    }

    bool Wait(int ms, Func<bool> test) {
        var timer = Stopwatch.StartNew();
        do {
            RequirePrivate();
            if (app != null && app.HasExited) {
                if (diagnostic != null && File.Exists(diagnostic)) {
                    // This is the verified package's own stderr inside the
                    // temporary, token-free profile. Never retain the file.
                    using (var file = new FileStream(diagnostic, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                    using (var reader = new StreamReader(file)) {
                        for (int i = 0; i < 8; i++) {
                            string line = reader.ReadLine();
                            if (line == null) break;
                            Console.WriteLine("Stillcut process: " + line.Substring(0, Math.Min(240, line.Length)));
                        }
                    }
                }
                throw new Exception("Stillcut exited during " + phase +
                    " (exit code 0x" + app.ExitCode.ToString("X8") + ").");
            }
            Application.DoEvents();
            if (test()) return true;
            Thread.Sleep(35);
        } while (timer.ElapsedMilliseconds < ms);
        return false;
    }

    void Pause(int ms) { Wait(ms, delegate { return false; }); }

    string Project(string path, string pattern) {
        string file = null;
        if (!Wait(25000, delegate {
            string[] results = Directory.GetFiles(path, pattern);
            if (results.Length != 1) return false;
            file = results[0];
            return new FileInfo(file).Length > 0;
        })) throw new Exception("No completed synthetic " + pattern + " project.");
        return file;
    }

    Color Pixel(IntPtr expected, int x, int y) {
        RequirePrivate();
        if (GetAncestor(WindowFromPoint(new Point(x, y)), 2) != expected) return Color.Empty;
        IntPtr dc = GetDC(IntPtr.Zero);
        if (dc == IntPtr.Zero) return Color.Empty;
        try {
            uint rgb = GetPixel(dc, x, y);
            return Color.FromArgb((int)(rgb & 255), (int)(rgb >> 8 & 255), (int)(rgb >> 16 & 255));
        } finally { ReleaseDC(IntPtr.Zero, dc); }
    }

    bool ChartVisible() {
        if (window != IntPtr.Zero && IsWindowVisible(window) && !IsIconic(window)) return false;
        if (GetForegroundWindow() != form.Handle) form.Activate();
        if (GetForegroundWindow() != form.Handle || form.Bounds != new Rectangle(0, 0, w, h)) return false;
        for (int i = 0; i < 4; i++) {
            Color c = Pixel(form.Handle, w/4 + i%2*(w/2), h/4 + i/2*(h/2));
            if (!Near(c, i == 3 && flip ? 4 : i, 8)) return false;
        }
        return true;
    }

    bool WelcomeVisible() {
        app.Refresh();
        window = app.MainWindowHandle;
        if (window == IntPtr.Zero || GetForegroundWindow() != window) return false;
        try {
            var start = AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.NameProperty, "Get started"));
            if (start == null || start.Current.IsOffscreen || !start.Current.IsEnabled) return false;
            var rect = start.Current.BoundingRectangle;
            if (rect.IsEmpty) return false;
            Color c = Pixel(window, (int)(rect.Left + rect.Width * 0.15), (int)(rect.Top + rect.Height * 0.5));
            return c.R < 90 && c.G > 85 && c.B > 175 && c.B > c.G + 40;
        } catch (ElementNotAvailableException) { return false; }
    }

    bool SkipSetup() {
        if (GetForegroundWindow() != window || !IsWindowVisible(window)) return false;
        try {
            var button = AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants,
                new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                    new PropertyCondition(AutomationElement.NameProperty, "Skip")));
            object action;
            if (button == null || button.Current.IsOffscreen || !button.Current.IsEnabled ||
                !button.TryGetCurrentPattern(InvokePattern.Pattern, out action)) return false;
            ((InvokePattern)action).Invoke();
            return true;
        } catch (ElementNotAvailableException) { return false; }
    }

    bool RecorderReady() {
        if (GetForegroundWindow() != window || !IsWindowVisible(window)) return false;
        try {
            var options = AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.NameProperty, "Screenshot options"));
            return options != null && !options.Current.IsOffscreen && options.Current.IsEnabled;
        } catch (ElementNotAvailableException) { return false; }
    }

    bool AreaVisible() {
        if (GetForegroundWindow() != window) return false;
        try {
            return AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.NameProperty, "Capture area")) != null;
        } catch (ElementNotAvailableException) { return false; }
    }

    bool EditorReady() {
        if (GetForegroundWindow() != window || !IsWindowVisible(window)) return false;
        try {
            var button = AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants,
                new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                    new PropertyCondition(AutomationElement.NameProperty, "Done")));
            return button != null && !button.Current.IsOffscreen && button.Current.IsEnabled;
        } catch (ElementNotAvailableException) { return false; }
    }

    void Move(int x, int y) {
        RequirePrivate();
        if (GetForegroundWindow() != window || GetAncestor(WindowFromPoint(new Point(x, y)), 2) != window ||
            !SetCursorPos(x, y)) throw new Exception("Area selection is outside the verified window.");
        Pause(150);
    }

    void Mouse(uint action) {
        Send(window, new Input[] { new Input { mouse = action } });
    }

    void KeysTo(IntPtr target, params ushort[] keys) {
        var input = new List<Input>();
        foreach (ushort key in keys) input.Add(new Input { kind = 1, code = key });
        for (int i = keys.Length - 1; i >= 0; i--)
            input.Add(new Input { kind = 1, code = keys[i], flags = 2 });
        Send(target, input.ToArray());
    }

    void Send(IntPtr target, Input[] input) {
        RequirePrivate();
        // Verify the exact HWND is on our private desktop. An external
        // process's thread desktop handle may not be readable here.
        bool present = false;
        if (!EnumDesktopWindows(desktop, delegate(IntPtr hwnd, IntPtr param) {
            if (hwnd == target) present = true;
            return true;
        }, IntPtr.Zero) || !present)
            throw new Exception("Target isn't on the fixture desktop during " + phase + ".");
        uint pid;
        uint thread = GetWindowThreadProcessId(target, out pid);
        if (thread == 0 || pid != (target == window ? app.Id : Process.GetCurrentProcess().Id))
            throw new Exception("Unexpected fixture owner during " + phase + ".");
        if (GetForegroundWindow() != target)
            throw new Exception("Fixture lost focus during " + phase + ".");
        if (SendInput((uint)input.Length, input, 40) != input.Length)
            throw new Exception("Fixture input was refused during " + phase + ".");
    }

    void StartInstalled(ProcessStartInfo start) {
        RequirePrivate();
        job = CreateJobObject(IntPtr.Zero, null);
        var limits = new Limits { flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits))))
            throw new Exception("Could not create an isolated job.");
        var si = new Startup { size = Marshal.SizeOf(typeof(Startup)), desktop = "WinSta0\\" + name };
        var entries = new List<string>();
        foreach (string key in start.EnvironmentVariables.Keys) entries.Add(key + "=" + start.EnvironmentVariables[key]);
        entries.Sort(StringComparer.OrdinalIgnoreCase);
        IntPtr env = Marshal.StringToHGlobalUni(String.Join("\0", entries) + "\0");
        ProcessInfo pi;
        try {
            // Only the two fresh fixture files may be inherited. No terminal,
            // workflow handles or standard streams from the runner.
            string scratch = Path.GetDirectoryName(start.EnvironmentVariables["WEBVIEW2_USER_DATA_FOLDER"]);
            diagnostic = Path.Combine(scratch, "startup.log");
            using (var empty = File.Open(Path.Combine(scratch,"stdin"), FileMode.CreateNew,
                FileAccess.ReadWrite, FileShare.Read | FileShare.Inheritable))
            using (var log = File.Open(diagnostic, FileMode.CreateNew, FileAccess.Write,
                FileShare.ReadWrite | FileShare.Inheritable)) {
                si.flags = 0x100; // STARTF_USESTDHANDLES
                si.input = empty.SafeFileHandle.DangerousGetHandle();
                si.output = si.error = log.SafeFileHandle.DangerousGetHandle();
                IntPtr length = IntPtr.Zero;
                InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref length);
                si.attributes = Marshal.AllocHGlobal(length);
                IntPtr files = Marshal.AllocHGlobal(2 * IntPtr.Size);
                bool initialized = false;
                try {
                    Marshal.WriteIntPtr(files, si.input);
                    Marshal.WriteIntPtr(files, IntPtr.Size, si.output);
                    initialized = InitializeProcThreadAttributeList(si.attributes, 1, 0, ref length);
                    if (!initialized || !UpdateProcThreadAttribute(si.attributes, 0, new IntPtr(0x20002),
                        files, new IntPtr(2 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                        throw new Exception("Could not isolate fixture streams.");
                    if (!CreateProcess(start.FileName, new StringBuilder("\"" + start.FileName + "\""),
                        IntPtr.Zero, IntPtr.Zero, true, 0x80404, env, start.WorkingDirectory, ref si, out pi))
                        throw new Exception("Cannot launch Stillcut on the private desktop.");
                } finally {
                    if (initialized) DeleteProcThreadAttributeList(si.attributes);
                    Marshal.FreeHGlobal(si.attributes);
                    Marshal.FreeHGlobal(files);
                }
            }
        } finally { Marshal.FreeHGlobal(env); }
        try {
            if (!AssignProcessToJobObject(job, pi.process)) {
                TerminateProcess(pi.process, 1);
                throw new Exception("Cannot contain the synthetic desktop process tree.");
            }
            app = Process.GetProcessById(pi.pid);
            // Hold a separate Process handle before releasing CreateProcess's
            // handle, so ExitCode remains available after the app has quit.
            if (app.Handle == IntPtr.Zero) throw new Exception("Cannot retain the app process handle.");
            AllowSetForegroundWindow(pi.pid);
            if (ResumeThread(pi.thread) != 1) throw new Exception("Could not start the private desktop process.");
        } finally { CloseHandle(pi.thread); CloseHandle(pi.process); }
    }

    bool JobEmpty() {
        Accounting status;
        return QueryInformationJobObject(job, 1, out status, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero) &&
               status.active == 0;
    }

    // Both permitted architectures use these Win64 INPUT, extended job
    // limits and basic accounting layouts. Only named fields are accessed.
    [StructLayout(LayoutKind.Explicit, Size = 144)] public struct Limits {
        [FieldOffset(16)] public uint flags;
    }
    [StructLayout(LayoutKind.Explicit, Size = 48)] public struct Accounting {
        [FieldOffset(40)] public uint active;
    }
    [StructLayout(LayoutKind.Explicit, Size = 40)] public struct Input {
        [FieldOffset(0)] public uint kind;
        [FieldOffset(8)] public ushort code;
        [FieldOffset(12)] public uint flags;
        [FieldOffset(20)] public uint mouse;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Startup {
        public int size;
        public string reserved, desktop, title;
        public int x, y, width, height, cols, rows, fill, flags;
        public short show, reservedBytes;
        public IntPtr reservedPtr, input, output, error, attributes;
    }
    [StructLayout(LayoutKind.Sequential)] public struct ProcessInfo {
        public IntPtr process, thread;
        public int pid, tid;
    }
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(string n, string dev, IntPtr mode, int flags, int access, IntPtr attrs);
    [DllImport("user32")] static extern IntPtr OpenInputDesktop(int flags, bool inherit, int access);
    [DllImport("user32")] static extern bool CloseDesktop(IntPtr d);
    [DllImport("user32")] static extern bool SetThreadDesktop(IntPtr d);
    delegate bool WindowVisitor(IntPtr hwnd, IntPtr param);
    [DllImport("user32")] static extern bool EnumDesktopWindows(IntPtr d, WindowVisitor visitor, IntPtr param);
    [DllImport("user32")] static extern bool SwitchDesktop(IntPtr d);
    [DllImport("user32")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder buf, int size, out int used);
    [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] static extern int GetSystemMetrics(int index);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32")] static extern bool PostThreadMessageW(uint thread, uint msg, UIntPtr w, IntPtr l);
    [DllImport("user32")] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point pt);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr h, int flags);
    [DllImport("user32")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32")] static extern uint GetPixel(IntPtr dc, int x, int y);
    [DllImport("kernel32")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr sa, string n);
    [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits data, int length);
    [DllImport("kernel32")] static extern bool QueryInformationJobObject(IntPtr job, int type, out Accounting data, int length, IntPtr size);
    [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr job, int code);
    [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process, int code);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32")] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count,
        int flags, ref IntPtr bytes);
    [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32")] static extern bool UpdateProcThreadAttribute(IntPtr list, int flags,
        IntPtr key, IntPtr value, IntPtr bytes, IntPtr previous, IntPtr returned);
    [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern bool CreateProcess(string file, StringBuilder cmd,
        IntPtr pAttrs, IntPtr tAttrs, bool inherit, int flags, IntPtr env, string cwd, ref Startup si, out ProcessInfo pi);
}
