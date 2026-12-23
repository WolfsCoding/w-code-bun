// Adapted from W Code's snapShot.cs and T3 Code's SnapShots. See NOTICE.md.
// Reads JSON lines from stdin and answers on stdout. It never writes a file, and it captures only
// when it is told to or when both chosen modifier keys go down together. It ends with its owner,
// because stdin closes then.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

public sealed class SnapShot : Form {
  const int LongestEdge = 2000, LargestPng = 1000000;

  [StructLayout(LayoutKind.Sequential)]
  struct Rect {
    public int Left, Top, Right, Bottom;
    public Rectangle Box { get { return Rectangle.FromLTRB(Left, Top, Right, Bottom); } }
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Device { public ushort Page, Usage; public uint Flags; public IntPtr Target; }
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern void mouse_event(int flags, int x, int y, int data, IntPtr extra);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out int affinity);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string type, string title);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect bounds);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr target, uint flags);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, int modifiers, int key);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
  [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(ref Device device, int count, int size);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr handle, uint command, byte[] data, ref uint size, uint header);
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern int mciSendString(string command, StringBuilder result, int size, IntPtr callback);

  public sealed class Request {
    public string action, sound;
    /** The left key of the modifier pair to listen for, or 0. The right key follows it. */
    public int pair;
    public bool text, flash;
    /** The window to act on. 0 is the one in front. */
    public long window;
  }

  readonly string folder;
  readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16000000 };
  readonly Timer held = new Timer { Interval = 40 };
  Request options = new Request();
  bool active, typed, busy;
  Overlay overlay;
  Task reading;

  public static void Run(string folder) {
    Console.OutputEncoding = new UTF8Encoding(false);
    Console.InputEncoding = new UTF8Encoding(false);
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    using (var listener = new SnapShot(folder)) {
      listener.Start();
      Application.Run();
    }
  }

  SnapShot(string path) {
    folder = path;
    held.Tick += (s, e) => {
      bool left = GetAsyncKeyState(options.pair) < 0, right = GetAsyncKeyState(options.pair + 1) < 0;
      if (left && right && !active && !typed) { CaptureWindow(GetForegroundWindow()); }
      active = left && right;
      if (!left && !right) { typed = false; held.Stop(); }
    };
  }

  void Start() {
    CreateHandle();
    Send(new { type = "ready" });
    Task.Run(() => {
      string line;
      while ((line = Console.ReadLine()) != null) {
        string input = line;
        BeginInvoke(new Action(() => Act(json.Deserialize<Request>(input))));
      }
      BeginInvoke(new Action(Application.ExitThread));
    });
  }

  void Send(object value) { Console.WriteLine(json.Serialize(value)); }
  void Fail(string message) { Send(new { type = "failed", message }); }

  void Act(Request request) {
    var window = new IntPtr(request.window);
    switch (request.action) {
      case "configure": Configure(request); break;
      case "window": CaptureWindow(request.window == 0 ? GetForegroundWindow() : window); break;
      case "region": CaptureRegion(); break;
      case "play": Play(request.sound); break;
      case "activate": Activate(window); break;
    }
  }

  void Configure(Request next) {
    held.Stop();
    options = next;
    var keyboard = new Device { Page = 1, Usage = 6, Flags = 1 };
    if (next.pair != 0) {
      keyboard.Flags = 0x100;
      keyboard.Target = Handle;
      // Keys that are down now, such as those that chose this pair, have to come up first.
      active = typed = true;
      held.Start();
    }
    bool ok = RegisterRawInputDevices(ref keyboard, 1, Marshal.SizeOf(keyboard));
    if (!ok && next.pair != 0) { Fail("Windows did not let W Code listen for this shortcut. Choose another one."); }
  }

  static void Activate(IntPtr window) {
    if (IsIconic(window)) { ShowWindow(window, 9); }
    // Windows lets only the app with the last input change the front window. This move goes nowhere.
    mouse_event(1, 0, 0, 0, IntPtr.Zero);
    SetForegroundWindow(window);
  }

  void Play(string sound) {
    if (sound != "whoosh" && sound != "click") { return; }
    string path = Path.Combine(folder, "snap-shot-" + sound + ".mp3");
    mciSendString("close snapShot", null, 0, IntPtr.Zero);
    mciSendString("open \"" + path + "\" type mpegvideo alias snapShot", null, 0, IntPtr.Zero);
    mciSendString("play snapShot from 0", null, 0, IntPtr.Zero);
  }

  protected override void WndProc(ref Message message) {
    if (message.Msg == 0x0312 && overlay != null) { overlay.Close(); }
    // Notes only that something was typed while the modifiers were down. No key is kept or sent.
    if (message.Msg == 0xff && options.pair != 0) {
      uint header = (uint)(8 + 2 * IntPtr.Size), size = 64;
      byte[] data = new byte[size];
      if (GetRawInputData(message.LParam, 0x10000003, data, ref size, header) == header + 16 &&
        BitConverter.ToInt32(data, 0) == 1 && (data[header + 2] & 1) == 0) {
        int key = BitConverter.ToUInt16(data, (int)header + 6);
        if (key >= 16 && key <= 18 || key >= 160 && key <= 165) { held.Start(); }
        else if (key != 91 && key != 92 && key != 255 && held.Enabled) { typed = true; }
      }
    }
    base.WndProc(ref message);
  }

  // Shown without taking focus, so the captured app stays as it is.
  class Cover : Form {
    protected Cover(Rectangle bounds) {
      DoubleBuffered = true;
      TopMost = true;
      ShowInTaskbar = false;
      FormBorderStyle = FormBorderStyle.None;
      StartPosition = FormStartPosition.Manual;
      Bounds = bounds;
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
      get {
        var values = base.CreateParams;
        values.ExStyle |= 0x08000080; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
        return values;
      }
    }
  }

  sealed class Flash : Cover {
    Flash(Rectangle bounds) : base(bounds) { BackColor = Color.White; Opacity = 0.08; }
    protected override CreateParams CreateParams {
      get {
        var values = base.CreateParams;
        values.ExStyle |= 0x20; // WS_EX_TRANSPARENT
        return values;
      }
    }
    public static async void On(Rectangle bounds) {
      using (var cue = new Flash(bounds)) {
        cue.Show();
        if (!SystemInformation.IsMenuAnimationEnabled) { await Task.Delay(60); return; }
        var watch = Stopwatch.StartNew();
        while (watch.ElapsedMilliseconds < 180) {
          await Task.Delay(16);
          cue.Opacity = Math.Max(0, 0.08 * (1 - watch.ElapsedMilliseconds / 180.0));
        }
      }
    }
  }

  /** The screen as it was when the shortcut was pressed, to drag a rectangle on. */
  sealed class Overlay : Cover {
    readonly Bitmap screen, dimmed;
    readonly Action<Rectangle> done;
    Point start;
    Rectangle selection;
    bool dragging;

    public Overlay(Rectangle bounds, Bitmap picture, Action<Rectangle> finish) : base(bounds) {
      screen = picture;
      done = finish;
      Text = "SnapShot";
      Cursor = Cursors.Cross;
      dimmed = new Bitmap(picture.Width, picture.Height, PixelFormat.Format32bppPArgb);
      using (var graphics = Graphics.FromImage(dimmed))
      using (var shade = new SolidBrush(Color.FromArgb(110, 0, 0, 0)))
      using (var font = new Font("Segoe UI", 15, GraphicsUnit.Pixel)) {
        graphics.DrawImageUnscaled(picture, 0, 0);
        graphics.FillRectangle(shade, 0, 0, picture.Width, picture.Height);
        foreach (var monitor in Screen.AllScreens) {
          const string hint = "Drag to capture a part of the screen. Esc cancels.";
          var size = graphics.MeasureString(hint, font);
          var at = new RectangleF(monitor.Bounds.X - bounds.X + (monitor.Bounds.Width - size.Width) / 2 - 14,
            monitor.Bounds.Y - bounds.Y + 32, size.Width + 28, size.Height + 16);
          using (var back = new SolidBrush(Color.FromArgb(230, 24, 24, 27))) { graphics.FillRectangle(back, at); }
          graphics.DrawString(hint, font, Brushes.White, at.X + 14, at.Y + 8);
        }
      }
    }
    protected override void OnPaintBackground(PaintEventArgs e) { }
    protected override void OnPaint(PaintEventArgs e) {
      e.Graphics.CompositingMode = CompositingMode.SourceCopy;
      e.Graphics.DrawImage(dimmed, e.ClipRectangle, e.ClipRectangle, GraphicsUnit.Pixel);
      var clear = Rectangle.Intersect(selection, e.ClipRectangle);
      if (clear.Width > 0 && clear.Height > 0) { e.Graphics.DrawImage(screen, clear, clear, GraphicsUnit.Pixel); }
      if (dragging) { e.Graphics.DrawRectangle(Pens.White, selection.X - 1, selection.Y - 1, selection.Width + 1, selection.Height + 1); }
    }
    void Select(Rectangle next) {
      var changed = Rectangle.Union(selection, next);
      selection = next;
      changed.Inflate(3, 3);
      Invalidate(changed);
    }
    protected override void OnMouseDown(MouseEventArgs e) {
      if (e.Button != MouseButtons.Left) { Close(); return; }
      dragging = true;
      start = e.Location;
      Select(new Rectangle(start, Size.Empty));
    }
    protected override void OnMouseMove(MouseEventArgs e) {
      if (!dragging) { return; }
      var box = Rectangle.FromLTRB(Math.Min(start.X, e.X), Math.Min(start.Y, e.Y), Math.Max(start.X, e.X), Math.Max(start.Y, e.Y));
      Select(Rectangle.Intersect(box, ClientRectangle));
    }
    protected override void OnMouseUp(MouseEventArgs e) {
      if (!dragging) { return; }
      dragging = false;
      if (selection.Width < 4 || selection.Height < 4) { Select(Rectangle.Empty); return; }
      done(selection);
      Close();
    }
    protected override void Dispose(bool disposing) {
      if (disposing) { dimmed.Dispose(); screen.Dispose(); }
      base.Dispose(disposing);
    }
  }

  /**
   * What the app tells screen readers. A provider can block for good, so the walk and the wait for
   * it both end, and nothing more is asked while one is stuck. Password fields are left out.
   */
  sealed class Tree {
    readonly Rectangle frame;
    readonly double scale;
    readonly Stopwatch watch = Stopwatch.StartNew();
    int remaining = 29500;
    public bool truncated;
    public Tree(Rectangle bounds, double ratio) { frame = bounds; scale = ratio; }

    static string Limit(string text, int length) {
      return (text.Length > length ? text.Substring(0, length) : text).Trim();
    }
    public object Read(AutomationElement item, int depth) {
      try {
        if (depth > 32 || remaining < 200 || watch.ElapsedMilliseconds > 850) { truncated = true; return null; }
        var info = item.Current;
        if (info.IsPassword || info.IsOffscreen) { return null; }
        var data = new Dictionary<string, object>();
        data["role"] = info.ControlType.ProgrammaticName.Replace("ControlType.", "");
        string name = Limit(info.Name, 1000);
        if (name.Length > 0) { data["name"] = name; }
        object pattern;
        if (item.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
          string value = Limit(((ValuePattern)pattern).Current.Value, 8000);
          if (value.Length > 0 && value != name) { data["value"] = value; }
        }
        if (info.HasKeyboardFocus) { data["focused"] = true; }
        if (!info.IsEnabled) { data["disabled"] = true; }
        var rect = info.BoundingRectangle;
        if (!rect.IsEmpty) {
          var box = Rectangle.Intersect(frame, Rectangle.FromLTRB((int)rect.Left, (int)rect.Top, (int)rect.Right, (int)rect.Bottom));
          if (box.Width > 0 && box.Height > 0) {
            data["bounds"] = new { x = (int)((box.X - frame.X) * scale), y = (int)((box.Y - frame.Y) * scale),
              width = (int)Math.Ceiling(box.Width * scale), height = (int)Math.Ceiling(box.Height * scale) };
          }
        }
        remaining -= new JavaScriptSerializer().Serialize(data).Length + 14;
        if (remaining < 0) { truncated = true; return null; }
        var children = new List<object>();
        var walker = TreeWalker.ControlViewWalker;
        for (var child = walker.GetFirstChild(item); child != null && !truncated; child = walker.GetNextSibling(child)) {
          var entry = Read(child, depth + 1);
          if (entry != null) { children.Add(entry); }
        }
        if (children.Count > 0) { data["children"] = children; }
        return data;
      } catch { return null; }
    }
  }

  sealed class Origin { public string app = "", title = "", icon; }

  static Origin Describe(IntPtr window) {
    var origin = new Origin();
    var title = new StringBuilder(1001);
    GetWindowText(window, title, title.Capacity);
    origin.title = title.ToString();
    // A Store app's window belongs to a host, and the app itself is inside it.
    var inner = FindWindowEx(window, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null);
    int pid;
    GetWindowThreadProcessId(inner == IntPtr.Zero ? window : inner, out pid);
    try {
      using (var process = Process.GetProcessById(pid)) {
        origin.app = process.ProcessName;
        // Windows does not open the program of an elevated app to this one.
        string file = process.MainModule.FileName, name = FileVersionInfo.GetVersionInfo(file).FileDescription;
        if (!string.IsNullOrWhiteSpace(name)) { origin.app = name.Trim(); }
        using (var icon = Icon.ExtractAssociatedIcon(file))
        using (var picture = icon.ToBitmap())
        using (var stream = new MemoryStream()) {
          picture.Save(stream, ImageFormat.Png);
          origin.icon = Convert.ToBase64String(stream.ToArray());
        }
      }
    } catch { }
    return origin;
  }

  static Rectangle Frame(IntPtr window) {
    Rect bounds;
    // The window's rectangle includes the invisible borders it is resized by.
    if (DwmGetWindowAttribute(window, 9, out bounds, Marshal.SizeOf(typeof(Rect))) == 0 || GetWindowRect(window, out bounds)) { return bounds.Box; }
    return Rectangle.Empty;
  }

  static double Ratio(Size size) { return Math.Min(1, (double)LongestEdge / Math.Max(size.Width, size.Height)); }

  void Finish(Bitmap picture, Origin origin, object root, bool truncated) {
    double ratio = Ratio(picture.Size);
    int width = Math.Max(1, (int)Math.Round(picture.Width * ratio)), height = Math.Max(1, (int)Math.Round(picture.Height * ratio));
    using (var scaled = new Bitmap(width, height, PixelFormat.Format24bppRgb))
    using (var stream = new MemoryStream()) {
      using (var graphics = Graphics.FromImage(scaled)) {
        graphics.InterpolationMode = ratio < 1 ? InterpolationMode.HighQualityBicubic : InterpolationMode.NearestNeighbor;
        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        graphics.DrawImage(picture, new Rectangle(0, 0, width, height));
      }
      string kind = "png";
      scaled.Save(stream, ImageFormat.Png);
      if (stream.Length > LargestPng) {
        kind = "jpeg";
        stream.SetLength(0);
        var encoder = ImageCodecInfo.GetImageEncoders().First(item => item.FormatID == ImageFormat.Jpeg.Guid);
        using (var quality = new EncoderParameters(1)) {
          quality.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 88L);
          scaled.Save(stream, encoder, quality);
        }
      }
      Send(new { type = "captured", kind, image = Convert.ToBase64String(stream.ToArray()), width, height,
        origin.app, origin.title, origin.icon, root, truncated });
    }
  }

  async void CaptureWindow(IntPtr window) {
    if (busy) { return; }
    busy = true;
    var chosen = options;
    try {
      Rect outer;
      int affinity;
      if (window == IntPtr.Zero || !GetWindowRect(window, out outer)) { Fail("There is no window to capture."); return; }
      if (GetWindowDisplayAffinity(window, out affinity) && affinity != 0) { Fail("This window does not allow screenshots."); return; }
      if (IsHungAppWindow(window)) { Fail("This window is not responding."); return; }
      var whole = outer.Box;
      var frame = Rectangle.Intersect(Frame(window), whole);
      if (frame.Width < 1 || frame.Height < 1 || (long)whole.Width * whole.Height > 66000000) { Fail("This window cannot be captured."); return; }
      using (var full = new Bitmap(whole.Width, whole.Height, PixelFormat.Format32bppRgb)) {
        using (var graphics = Graphics.FromImage(full)) {
          // The window draws itself, so nothing that lies over it can get into the picture.
          IntPtr target = graphics.GetHdc();
          bool drawn = PrintWindow(window, target, 2);
          graphics.ReleaseHdc(target);
          if (!drawn) { Fail("This window cannot be captured."); return; }
        }
        Play(chosen.sound);
        var tree = new Tree(frame, Ratio(frame.Size));
        Task<object> read = null;
        if (chosen.text && (reading == null || reading.IsCompleted)) {
          reading = read = Task.Run(() => {
            try { return tree.Read(AutomationElement.FromHandle(window), 0); } catch { return null; }
          });
        }
        if (chosen.flash) { Flash.On(frame); }
        var origin = Describe(window);
        object root = read != null && await Task.WhenAny(read, Task.Delay(950)) == read ? read.Result : null;
        frame.Offset(-whole.X, -whole.Y);
        using (var picture = full.Clone(frame, full.PixelFormat)) { Finish(picture, origin, root, tree.truncated); }
      }
    } catch { Fail("This window cannot be captured."); }
    finally { busy = false; }
  }

  /** The windows the user sees, the front one first. Click-through covers of other tools do not count. */
  static List<KeyValuePair<IntPtr, Rectangle>> Windows() {
    var found = new List<KeyValuePair<IntPtr, Rectangle>>();
    EnumWindows((window, data) => {
      int cloaked;
      if (IsWindowVisible(window) && !IsIconic(window) && (GetWindowLong(window, -20) & 0x20) == 0 &&
        !(DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked != 0)) {
        found.Add(new KeyValuePair<IntPtr, Rectangle>(window, Frame(window)));
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  void CaptureRegion() {
    if (busy || overlay != null) { return; }
    try {
      var area = SystemInformation.VirtualScreen;
      var windows = Windows();
      var screen = new Bitmap(area.Width, area.Height, PixelFormat.Format32bppPArgb);
      using (var graphics = Graphics.FromImage(screen)) { graphics.CopyFromScreen(area.Location, Point.Empty, area.Size); }
      overlay = new Overlay(area, screen, part => {
        Play(options.sound);
        var place = part;
        place.Offset(area.Location);
        // Only a region that shows one window and nothing else gets that window's name.
        var front = windows.FirstOrDefault(item => item.Value.IntersectsWith(place));
        var origin = front.Key != IntPtr.Zero && front.Value.Contains(place) ? Describe(front.Key) : new Origin();
        using (var picture = screen.Clone(part, PixelFormat.Format32bppRgb)) { Finish(picture, origin, null, false); }
      });
      overlay.FormClosed += (s, e) => { UnregisterHotKey(Handle, 1); overlay = null; };
      overlay.Show();
      RegisterHotKey(Handle, 1, 0x4000, 27);
    } catch {
      if (overlay != null) { overlay.Close(); }
      Fail("The screen cannot be captured.");
    }
  }
}
