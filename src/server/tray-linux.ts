import { spawn, type ChildProcess } from "node:child_process"
import dbus from "@particle/dbus-next"

const { Interface } = dbus.interface
const { Variant, Message } = dbus
const watcher = "org.kde.StatusNotifierWatcher"
const layout = "(ia{sv}av)"
const labels = ["Catchapage", "Open Catchapage", "Hide tray icon"]

function camera(size: number) {
  // StatusNotifierItem expects network-order ARGB pixels.
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size
      const v = (y + 0.5) / size
      const lens = Math.hypot(u - 0.5, v - 0.54)
      const body =
        u > 0.05 && u < 0.95 && v < 0.86 && (v > 0.24 || (v > 0.12 && u > 0.3 && u < 0.7))
      if (body)
        pixels.writeUInt32BE(
          lens < 0.24 && lens > 0.13 ? 0xff19211b : 0xffc1ee89,
          (y * size + x) * 4,
        )
    }
  }
  return [size, size, pixels]
}

class Item extends Interface {
  Category = "ApplicationStatus"
  Id = "catchapage"
  Title = "Catchapage"
  Status = "Active"
  IconName = ""
  IconPixmap = [16, 22, 32, 48].map(camera)
  ToolTip = ["", [], "Catchapage", "Running in the background"]
  Menu = "/Menu"
  ItemIsMenu = false
  Activate() {
    console.log("open")
  }
  SecondaryActivate() {
    this.Activate()
  }
  ContextMenu() {}
}

const properties = (types: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(types).map(([key, signature]) => [key, { signature, access: "read" as const }]),
  )
Item.configureMembers({
  properties: properties({
    Category: "s",
    Id: "s",
    Title: "s",
    Status: "s",
    IconName: "s",
    IconPixmap: "a(iiay)",
    ToolTip: "(sa(iiay)ss)",
    Menu: "o",
    ItemIsMenu: "b",
  }),
  methods: {
    Activate: { inSignature: "ii" },
    SecondaryActivate: { inSignature: "ii" },
    ContextMenu: { inSignature: "ii" },
  },
})

function menuProps(id: number) {
  return id === 0
    ? { "children-display": new Variant("s", "submenu") }
    : {
        label: new Variant("s", labels[id] ?? ""),
        enabled: new Variant("b", true),
        visible: new Variant("b", true),
      }
}

class Menu extends Interface {
  Version = 3
  TextDirection = "ltr"
  Status = "normal"
  IconThemePath = []
  GetLayout(id: number, depth: number) {
    const children =
      id === 0 && depth !== 0 ? [1, 2].map((n) => new Variant(layout, [n, menuProps(n), []])) : []
    return [1, [id, menuProps(id), children]]
  }
  GetGroupProperties(ids: number[]) {
    return (ids.length ? ids : [0, 1, 2]).map((id) => [id, menuProps(id)])
  }
  AboutToShow() {
    return false
  }
  Event(id: number, name: string) {
    if (name === "clicked" && (id === 1 || id === 2)) console.log(id === 1 ? "open" : "hide")
  }
  EventGroup(events: [number, string][]) {
    for (const [id, name] of events) this.Event(id, name)
    return []
  }
}
Menu.configureMembers({
  properties: properties({ Version: "u", TextDirection: "s", Status: "s", IconThemePath: "as" }),
  methods: {
    GetLayout: { inSignature: "iias", outSignature: `u${layout}` },
    GetGroupProperties: { inSignature: "aias", outSignature: "a(ia{sv})" },
    AboutToShow: { inSignature: "i", outSignature: "b" },
    Event: { inSignature: "isvu" },
    EventGroup: { inSignature: "a(isvu)", outSignature: "ai" },
  },
})

// Legacy X11 panels without a StatusNotifierWatcher. GTK handles XEmbed docking.
const xembed = `
import gi, sys
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, GLib
if not Gtk.init_check()[0]: sys.exit(1)
icon = Gtk.StatusIcon.new_from_icon_name("camera-photo")
icon.set_title("Catchapage")
icon.set_tooltip_text("Catchapage")
icon.connect("activate", lambda *_: print("open"))
menu = Gtk.Menu()
for title, action in [("Open Catchapage","open"),("Hide tray icon","hide")]:
    item = Gtk.MenuItem.new_with_label(title)
    item.connect("activate", lambda _, a=action: print(a))
    menu.append(item)
menu.show_all()
icon.connect("popup-menu", lambda _, btn, time: menu.popup(None,None,Gtk.StatusIcon.position_menu,icon,btn,time))
def status(*args):
    print("ready" if icon.is_embedded() else "missing")
icon.connect("notify::embedded", status)
icon.set_visible(True)
status()
GLib.io_add_watch(sys.stdin, GLib.IO_HUP | GLib.IO_ERR, lambda *_: Gtk.main_quit())
Gtk.main()
`

export async function linuxTray() {
  let legacy: ChildProcess | undefined
  let retryAt = 0
  function fallback() {
    if (legacy) return
    console.log("missing")
    if (!process.env.DISPLAY || Date.now() < retryAt) return
    retryAt = Date.now() + 60000
    const child = spawn("python3", ["-I", "-u", "-c", xembed], {
      env: { ...process.env, GDK_BACKEND: "x11" },
      stdio: ["pipe", "pipe", "ignore"],
    })
    legacy = child
    child.stdout.pipe(process.stdout, { end: false })
    child.on("error", () => {})
    child.on("close", () => {
      if (legacy === child) legacy = undefined
    })
  }
  process.stdin.on("end", () => process.exit(0)).resume()
  process.on("exit", () => legacy?.kill())
  const address =
    process.env.DBUS_SESSION_BUS_ADDRESS ??
    (process.env.XDG_RUNTIME_DIR ? `unix:path=${process.env.XDG_RUNTIME_DIR}/bus` : undefined)
  if (!address) return fallback()
  const bus = dbus.sessionBus({ busAddress: address })
  bus.on("error", () => {
    fallback()
    setTimeout(() => process.exit(1), 30000).unref()
  })
  bus.export("/StatusNotifierItem", new Item("org.kde.StatusNotifierItem"))
  bus.export("/Menu", new Menu("com.canonical.dbusmenu"))
  const name = `org.kde.StatusNotifierItem-${process.pid}-1`
  await bus.requestName(name, 4)
  let registered = ""
  async function sync() {
    try {
      const owner = await bus.call(
        new Message({
          destination: "org.freedesktop.DBus",
          path: "/org/freedesktop/DBus",
          interface: "org.freedesktop.DBus",
          member: "GetNameOwner",
          signature: "s",
          body: [watcher],
        }),
      )
      const current = owner?.body[0]
      if (registered !== current) {
        await bus.call(
          new Message({
            destination: watcher,
            path: "/StatusNotifierWatcher",
            interface: watcher,
            member: "RegisterStatusNotifierItem",
            signature: "s",
            body: [name],
          }),
        )
        registered = current
        legacy?.kill()
        legacy = undefined
        console.log("ready")
      }
    } catch {
      registered = ""
      fallback()
    }
    setTimeout(sync, 5000)
  }
  await sync()
}
