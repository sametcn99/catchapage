import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { browserRuntime, systemChromium } from "./runtime.js"

const quote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`

// The browser's network namespace contains only a loopback connection to this
// bridge. The bridge has access to one private host Unix socket.
const bridge = `
  import { createConnection, createServer } from "node:net";
  import { spawn } from "node:child_process";
  const [socket, browser, ...args] = process.argv.slice(1);
  const listener = createServer((client) => {
    const server = createConnection(socket);
    client.on("error", () => server.destroy());
    server.on("error", () => client.destroy());
    client.on("close", () => server.destroy());
    server.on("close", () => client.destroy());
    client.pipe(server).pipe(client);
  });
  listener.listen(1080, "127.0.0.1", () => {
    const child = spawn(browser, args, { stdio: ["ignore", "inherit", "inherit", 3, 4] });
    child.on("error", (error) => { console.error(error.message); process.exit(1); });
    child.on("exit", (code) => process.exit(code ?? 1));
  });
`

export async function isolatedChromium() {
  if (process.platform !== "linux") {
    throw new Error("Proxy-only network isolation requires a Linux worker. No capture was started.")
  }
  const unshare = Bun.which("unshare")
  const ip = Bun.which("ip")
  const pivotRoot = Bun.which("pivot_root")
  const busybox = Bun.which("busybox")
  const setpriv = Bun.which("setpriv")
  if (!unshare || !ip || !setpriv?.startsWith("/usr/") || !(pivotRoot || busybox))
    throw new Error("Proxy-only isolation needs util-linux, iproute2 and pivot_root (or BusyBox).")
  const directory = await mkdtemp(join(tmpdir(), "catchapage-isolation-"))
  const close = () => rm(directory, { recursive: true, force: true })
  try {
    const socket = join(directory, "proxy.sock")
    const launcher = join(directory, "chromium")
    const root = join(directory, "root")
    const setup = join(directory, "setup")
    await mkdir(root, { mode: 0o700 })
    const browser = systemChromium() ?? browserRuntime().chromium.executablePath()
    const launch = [
      "/usr/bin/env",
      "-i",
      "PATH=/usr/bin:/usr/sbin",
      "HOME=/home",
      "TMPDIR=/tmp",
      "XDG_RUNTIME_DIR=/home",
      unshare,
      "--map-current-user",
      "--keep-caps",
      "--net",
      "--pid",
      "--ipc",
      "--mount",
      "--propagation",
      "private",
      "--fork",
      "--kill-child",
      "/bin/sh",
      setup,
    ]
      .map(quote)
      .join(" ")
    await writeFile(
      launcher,
      `#!/bin/sh
exec ${launch} "$@"
`,
      { mode: 0o700 },
    )
    const entry = [
      setpriv,
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--no-new-privs",
      "/usr/bin/env",
      "BUN_BE_BUN=1",
      "/runtime/bun",
      "-e",
      bridge,
      "/bridge.sock",
      systemChromium() ?? "/browser/chrome",
    ]
      .map(quote)
      .join(" ")
    const pivot = pivotRoot ? quote(pivotRoot) : `${quote(busybox ?? "")} pivot_root`
    await writeFile(
      setup,
      `#!/bin/sh
set -eu
root=${quote(root)}
profile=
extension=
for arg in "$@"; do
  case "$arg" in
    --user-data-dir=*) profile=@{arg#*=} ;;
    --load-extension=*) extension=@{arg#*=} ;;
  esac
done
[ -n "$profile" ]
${quote(ip)} link set lo up
mount -t tmpfs -o nodev,nosuid,mode=0755 tmpfs "$root"
mkdir -p "$root/proc" "$root/dev/shm" "$root/tmp" "$root/home" "$root/.old-root"
chmod 700 "$root/home"
chmod 1777 "$root/tmp" "$root/dev/shm"
mount -t proc -o nosuid,nodev,noexec proc "$root/proc"
bind() {
  mkdir -p "$(dirname "$root$2")"
  if [ -d "$1" ]; then mkdir -p "$root$2"; else touch "$root$2"; fi
  mount --bind "$1" "$root$2"
  if [ "$3" = ro ]; then mount -o remount,bind,ro,nosuid "$root$2"; fi
}
bind /usr /usr ro
for lib in /lib /lib64 /etc/fonts /etc/localtime /etc/ssl; do
  if [ -e "$lib" ]; then bind "$lib" "$lib" ro; fi
done
for dev in null zero random urandom; do
  bind "/dev/$dev" "/dev/$dev" rw
done
ln -s usr/bin "$root/bin"
bind ${quote(dirname(browser))} /browser ro
bind ${quote(process.execPath)} /runtime/bun ro
bind ${quote(socket)} /bridge.sock ro
bind "$profile" "$profile" rw
if [ -n "$extension" ]; then bind "$extension" "$extension" rw; fi
cd "$root"
${pivot} . .old-root
cd /
umount --internal-only --no-mtab --no-canonicalize --lazy /.old-root
rmdir /.old-root
exec ${entry} "$@"
`.replaceAll("@{", "$" + "{"),
      { mode: 0o700 },
    )
    return { socket, launcher, close }
  } catch (error) {
    await close()
    throw error
  }
}
