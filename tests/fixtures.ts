import { createServer, type RequestListener } from "node:http"
import type { AddressInfo } from "node:net"
import { setTimeout as delay } from "node:timers/promises"

export async function fixture(handler: RequestListener) {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

export async function until<T>(
  check: () => Promise<T> | T,
  limit = 15000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + limit
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await delay(150)
  }
  throw new Error("Condition did not become true in time")
}
