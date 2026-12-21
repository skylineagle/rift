param(
  [Parameter(Mandatory)][string]$Action,
  [int]$ProcessId = 0,
  [string]$Path = '',
  [int]$X = 0,
  [int]$Y = 0,
  [int]$Width = 0,
  [int]$Height = 0,
  [int]$Frames = 0,
  [int]$IntervalMs = 0
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;

public static class Desktop
{
    const uint GetClientAreaAnimation = 0x1042;
    const uint SetClientAreaAnimation = 0x1043;
    const uint UpdateAndBroadcast = 3;
    const int ChannelTolerance = 24;

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool ReadFlag(uint action, uint param, out int value, uint flags);
    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool WriteFlag(uint action, uint param, IntPtr value, uint flags);

    public static void Prepare() { SetProcessDPIAware(); }

    public static bool ClientAnimations()
    {
        int value;
        ReadFlag(GetClientAreaAnimation, 0, out value, 0);
        return value != 0;
    }

    public static void SetAnimations(bool enabled)
    {
        WriteFlag(SetClientAreaAnimation, 0, new IntPtr(enabled ? 1 : 0), UpdateAndBroadcast);
    }

    public static void Click(int x, int y)
    {
        SetCursorPos(x, y);
        Thread.Sleep(80);
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
        Thread.Sleep(60);
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    }

    public static Bitmap Capture(int x, int y, int width, int height)
    {
        Bitmap bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
        using (Graphics graphics = Graphics.FromImage(bitmap)) graphics.CopyFromScreen(x, y, 0, 0, bitmap.Size);
        return bitmap;
    }

    public static void Save(string path, int x, int y, int width, int height)
    {
        using (Bitmap bitmap = Capture(x, y, width, height)) bitmap.Save(path, ImageFormat.Png);
    }

    static byte[] Pixels(Bitmap bitmap)
    {
        BitmapData data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        byte[] bytes = new byte[data.Stride * bitmap.Height];
        Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
        bitmap.UnlockBits(data);
        return bytes;
    }

    public static int[] ChangedPixels(int x, int y, int width, int height, int frames, int intervalMs)
    {
        int[] changes = new int[frames - 1];
        byte[] previous = null;
        for (int frame = 0; frame < frames; frame++)
        {
            byte[] current;
            using (Bitmap bitmap = Capture(x, y, width, height)) current = Pixels(bitmap);
            if (previous != null)
            {
                int changed = 0;
                for (int offset = 0; offset < current.Length; offset += 4)
                {
                    if (Math.Abs(current[offset] - previous[offset]) > ChannelTolerance
                        || Math.Abs(current[offset + 1] - previous[offset + 1]) > ChannelTolerance
                        || Math.Abs(current[offset + 2] - previous[offset + 2]) > ChannelTolerance) changed++;
                }
                changes[frame - 1] = changed;
            }
            previous = current;
            Thread.Sleep(intervalMs);
        }
        return changes;
    }
}
'@

[Desktop]::Prepare()

function Write-Json($value) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $value -Compress -Depth 4)) }

function Get-AppWindow {
  $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $ProcessId)
  $window = [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, $condition)
  if (-not $window) { throw "No top-level window for process $ProcessId" }
  $window
}

function Get-Rows($element, $depth) {
  $rect = $element.Current.BoundingRectangle
  $visible = -not [double]::IsInfinity($rect.X)
  [pscustomobject]@{
    depth = $depth
    controlType = $element.Current.ControlType.ProgrammaticName
    name = $element.Current.Name
    automationId = $element.Current.AutomationId
    x = if ($visible) { [int]$rect.X } else { 0 }
    y = if ($visible) { [int]$rect.Y } else { 0 }
    width = if ($visible) { [int]$rect.Width } else { 0 }
    height = if ($visible) { [int]$rect.Height } else { 0 }
    enabled = $element.Current.IsEnabled
    offscreen = $element.Current.IsOffscreen
  }
  if ($depth -ge 36 -or $element.Current.Name -eq "Logs" -or $element.Current.Name -eq "Logger") { return }
  $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
  for ($child = $walker.GetFirstChild($element); $child; $child = $walker.GetNextSibling($child)) { Get-Rows $child ($depth + 1) }
}

switch ($Action) {
  'set-animations' {
    $before = [Desktop]::ClientAnimations()
    [Desktop]::SetAnimations($env:RIFT_MOTION -ne 'reduced')
    Write-Json @{ before = $before; after = [Desktop]::ClientAnimations() }
  }
  'tree' { Write-Json @(Get-Rows (Get-AppWindow) 0) }
  'click' { [Desktop]::Click($X, $Y); Write-Json @{ clicked = $true } }
  'screenshot' {
    Add-Type -AssemblyName System.Windows.Forms
    $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    [Desktop]::Save($Path, $screen.X, $screen.Y, $screen.Width, $screen.Height)
    Write-Json @{ path = $Path }
  }
  'region' { [Desktop]::Save($Path, $X, $Y, $Width, $Height); Write-Json @{ path = $Path } }
  'contrast' {
    $image = [Desktop]::Capture($X, $Y, $Width, $Height)
    $values = foreach ($i in 2..($Width-3)) {
      foreach ($j in 2..($Height-3)) {
        $pixel = $image.GetPixel($i, $j)
        0.2126 * $pixel.R + 0.7152 * $pixel.G + 0.0722 * $pixel.B
      }
    }
    $range = $values | Measure-Object -Minimum -Maximum
    Write-Json ($range.Maximum - $range.Minimum)
  }
  'changes' { Write-Json @([Desktop]::ChangedPixels($X, $Y, $Width, $Height, $Frames, $IntervalMs)) }
  default { throw "Unknown action $Action" }
}
