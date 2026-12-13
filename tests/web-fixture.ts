import { spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { until } from "./fixtures.js"

export const mainFile = fileURLToPath(new URL("../dist/server/main.js", import.meta.url))

export async function web(
  dataDir: string,
  portable?: { executable: string; cwd: string; env: NodeJS.ProcessEnv },
  port = 0,
) {
  const child = spawn(
    portable?.executable ?? process.execPath,
    [
      ...(portable ? [] : ["--no-env-file", mainFile]),
      "--no-open",
      "--port",
      String(port),
      "--data-dir",
      dataDir,
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      cwd: portable?.cwd,
      env: portable?.env,
    },
  )
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", (part) => {
    stdout += part
  })
  child.stderr.setEncoding("utf8").on("data", (part) => {
    stderr += part
  })
  const exit = once(child, "exit")
  const stop = async () => {
    if (child.exitCode === null) child.kill()
    await exit
  }
  let link: string
  try {
    link = await until(() => {
      const launch = /Catchapage: (http:\/\/127\.0\.0\.1:\d+\/#access=[a-f\d]+)/.exec(stdout)?.[1]
      if (!launch && child.exitCode !== null) throw new Error(`Web server exited: ${stderr}`)
      return launch
    })
  } catch (error) {
    await stop()
    throw error
  }
  return { link, origin: new URL(link).origin, stop }
}

export async function session(server: { origin: string; link: string }) {
  const token = new URLSearchParams(new URL(server.link).hash.slice(1)).get("access")
  const bootstrap = await fetch(`${server.origin}/api/session`, {
    method: "POST",
    headers: { origin: server.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  })
  const { token: sessionToken } = (await bootstrap.json()) as { token?: string }
  if (!bootstrap.ok || !sessionToken) throw new Error("Could not establish a local test session.")
  return async (path: string, method = "GET", data?: unknown) => {
    const headers = new Headers({ origin: server.origin, Authorization: `Bearer ${sessionToken}` })
    if (data !== undefined) headers.set("Content-Type", "application/json")
    return fetch(`${server.origin}/api${path}`, {
      method,
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
    })
  }
}
