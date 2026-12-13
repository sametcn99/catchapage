// Helpers receive no session information. The only commands crossing stdout
// are ready, open and hide. Their lifetime is tied to the owning process.
const windows = `
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$tray = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$timer = New-Object System.Windows.Forms.Timer
try {
  $tray.Text = "Catchapage"
  $bitmap = New-Object System.Drawing.Bitmap(32,32)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.FillRectangle([System.Drawing.Brushes]::YellowGreen,2,8,28,20)
  $graphics.FillRectangle([System.Drawing.Brushes]::YellowGreen,10,4,12,6)
  $graphics.FillEllipse([System.Drawing.Brushes]::Black,8,10,16,16)
  $graphics.FillEllipse([System.Drawing.Brushes]::YellowGreen,12,14,8,8)
  $tray.Icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
  $graphics.Dispose()
  $bitmap.Dispose()
  $open = $menu.Items.Add("Open Catchapage")
  $open.add_Click({ [Console]::WriteLine("open") })
  $hide = $menu.Items.Add("Hide tray icon")
  $hide.add_Click({ [Console]::WriteLine("hide") })
  $tray.add_MouseClick({ param($sender, $eventArgs)
    if ($eventArgs.Button -eq [System.Windows.Forms.MouseButtons]::Left) { [Console]::WriteLine("open") }
  })
  $tray.ContextMenuStrip = $menu
  $reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput())
  $closed = $reader.ReadLineAsync()
  $timer.Interval = 500
  $timer.add_Tick({ if ($closed.IsCompleted) { [System.Windows.Forms.Application]::ExitThread() } })
  $timer.Start()
  $tray.Visible = $true
  [Console]::WriteLine("ready")
  [System.Windows.Forms.Application]::Run()
} finally {
  $tray.Visible = $false
  $timer.Dispose()
  $tray.Dispose()
  $menu.Dispose()
}
`

const mac = `
ObjC.import("AppKit")
ObjC.bindFunction("getppid", ["int", []])
function send(value) {
  $.NSFileHandle.fileHandleWithStandardOutput.writeData($(value + "\\n").dataUsingEncoding($.NSUTF8StringEncoding))
}
const app = $.NSApplication.sharedApplication
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
ObjC.registerSubclass({
  name:"CatchapageTrayActions",
  methods:{
    "openPage:":{types:["void",["id"]],implementation:function(){send("open")}},
    "hideIcon:":{types:["void",["id"]],implementation:function(){send("hide")}},
    "checkParent:":{types:["void",["id"]],implementation:function(){if ($.getppid() === 1) app.terminate(null)}}
  }
})
const target = $.CatchapageTrayActions.alloc.init
const item = $.NSStatusBar.systemStatusBar.statusItemWithLength($.NSVariableStatusItemLength)
item.button.title = $("CP")
try {
  const camera = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription("camera.fill","Catchapage")
  if (camera && !camera.isNil()) { item.button.image = camera; item.button.title = $("") }
} catch (_) {}
item.button.toolTip = $("Catchapage")
const menu = $.NSMenu.alloc.initWithTitle("Catchapage")
function add(title,action) {
  const entry = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title,action,"")
  entry.target = target
  menu.addItem(entry)
}
add("Open Catchapage","openPage:")
add("Hide tray icon","hideIcon:")
item.menu = menu
$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(2,target,"checkParent:",null,true)
send("ready")
app.run
`

export function nativeTrayCommand(platform: NodeJS.Platform) {
  if (platform === "win32")
    return [
      `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      windows,
    ]
  if (platform === "darwin") return ["/usr/bin/osascript", "-l", "JavaScript", "-e", mac]
  return null
}
