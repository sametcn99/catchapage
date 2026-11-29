import { lookup, Resolver } from "node:dns/promises"
import { once } from "node:events"
import { createConnection, createServer, isIP, type AddressInfo, type Socket } from "node:net"
import type { Profile } from "../model.js"

type Network = Profile["network"]

function parseHost(value: string): string {
  const host = value
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase()
  if (isIP(host)) return host
  if (!/^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(host) || host.length > 253) {
    throw new Error(`Invalid hostname: ${value}`)
  }
  return host
}

export function validateNetwork(network: Network) {
  new Resolver().setServers(network.dns)
  const seen = new Set<string>()
  for (const { from, to } of network.hosts) {
    const source = parseHost(from)
    parseHost(to)
    if (seen.has(source)) throw new Error(`Duplicate host mapping: ${source}`)
    seen.add(source)
  }
}

async function read(socket: Socket, length: number): Promise<Buffer> {
  if (socket.destroyed) throw new Error("The proxy connection closed.")
  const bytes = socket.read(length) as Buffer | null
  if (bytes) return bytes
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.off("readable", readable)
      socket.off("close", closed)
    }
    const readable = () => {
      const result = socket.read(length) as Buffer | null
      if (!result) return
      cleanup()
      resolve(result)
    }
    const closed = () => {
      cleanup()
      reject(new Error("The proxy connection closed."))
    }
    socket.on("readable", readable)
    socket.once("close", closed)
  })
}

async function destination(socket: Socket) {
  const [version, methods] = await read(socket, 2)
  if (version !== 5 || !methods || !(await read(socket, methods)).includes(0)) {
    throw new Error("Invalid SOCKS5 connection.")
  }
  socket.write(Buffer.from([5, 0]))
  const [requestVersion, command, reserved, addressType] = await read(socket, 4)
  if (requestVersion !== 5 || command !== 1 || reserved !== 0)
    throw new Error("Invalid SOCKS5 request.")
  let host: string
  switch (addressType) {
    case 1:
      host = [...(await read(socket, 4))].join(".")
      break
    case 3: {
      const [length] = await read(socket, 1)
      if (!length) throw new Error("Missing hostname.")
      host = (await read(socket, length)).toString("ascii")
      break
    }
    case 4: {
      const bytes = await read(socket, 16)
      host = Array.from({ length: 8 }, (_, index) =>
        bytes.readUInt16BE(index * 2).toString(16),
      ).join(":")
      break
    }
    default:
      throw new Error("Unsupported SOCKS5 address.")
  }
  return { host: parseHost(host), port: (await read(socket, 2)).readUInt16BE() }
}

async function connect(addresses: string[], port: number, track: (socket: Socket) => void) {
  let lastError: unknown
  for (const host of addresses) {
    const upstream = createConnection({ host, port })
    track(upstream)
    upstream.setTimeout(3000, () => upstream.destroy(new Error("The connection timed out.")))
    try {
      await once(upstream, "connect")
      upstream.setTimeout(0)
      return upstream
    } catch (error) {
      lastError = error
      upstream.destroy()
    }
  }
  throw lastError ?? new Error("No address was found.")
}

export async function captureProxy(network: Network) {
  if (network.dnsMode === "system" && !network.hosts.length) return null
  const active = new Set<Socket>()
  const mappings = new Map(network.hosts.map(({ from, to }) => [parseHost(from), parseHost(to)]))
  const resolver = new Resolver({ timeout: 2500, tries: 2 })
  if (network.dnsMode === "custom") resolver.setServers(network.dns)
  const failures = new Map<string, string>()
  let closing = false

  const track = (socket: Socket) => {
    if (closing) {
      socket.destroy()
      return
    }
    active.add(socket)
    socket.on("error", () => socket.destroy())
    socket.once("close", () => active.delete(socket))
  }
  const addressesFor = async (original: string) => {
    const host = mappings.get(original) ?? original
    if (isIP(host)) return [host]
    if (network.dnsMode === "system")
      return (await lookup(host, { all: true })).map(({ address }) => address)
    const records = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)])
    const addresses = records.flatMap((result) =>
      result.status === "fulfilled" ? result.value : [],
    )
    if (!addresses.length) throw new Error(`No answer from the custom DNS servers: ${host}`)
    return addresses
  }
  const forward = async (socket: Socket) => {
    const { host, port } = await destination(socket)
    let upstream: Socket
    try {
      const addresses = await addressesFor(host)
      if (closing || socket.destroyed) return
      upstream = await connect(addresses, port, track)
    } catch (error) {
      if (failures.size < 200)
        failures.set(host, error instanceof Error ? error.message : String(error))
      throw error
    }
    if (socket.destroyed) {
      upstream.destroy()
      return
    }
    socket.setTimeout(0)
    socket.once("close", () => upstream.destroy())
    upstream.once("close", () => socket.destroy())
    socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
    socket.pipe(upstream).pipe(socket)
  }
  const server = createServer((socket) => {
    track(socket)
    socket.setTimeout(10000, () => socket.destroy())
    void forward(socket).catch(() => socket.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    url: `socks5://127.0.0.1:${(server.address() as AddressInfo).port}`,
    failure: (url: string) => failures.get(parseHost(new URL(url).hostname)),
    async close() {
      closing = true
      resolver.cancel()
      for (const socket of active) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
