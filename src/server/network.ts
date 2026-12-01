import { lookup, Resolver } from "node:dns/promises"
import { once } from "node:events"
import { Agent, request } from "node:https"
import {
  BlockList,
  createConnection,
  createServer,
  isIP,
  type AddressInfo,
  type Socket,
} from "node:net"
import { connect as tlsConnect } from "node:tls"
import type { DirectNetwork, NetworkPolicy } from "../model.js"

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

export function validateNetwork(network: DirectNetwork) {
  new Resolver().setServers(network.dns)
  const seen = new Set<string>()
  for (const { from, to } of network.hosts) {
    const source = parseHost(from)
    parseHost(to)
    if (seen.has(source)) throw new Error(`Duplicate host mapping: ${source}`)
    seen.add(source)
  }
}

export function trustedTargets(targets: string[]) {
  const parsed = new Set<string>()
  for (const target of targets) {
    const url = URL.parse(target)
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error("Enter trusted targets as HTTP(S) origins, including the port if needed.")
    parsed.add(
      JSON.stringify([
        parseHost(url.hostname),
        Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      ]),
    )
  }
  return parsed
}

const privateV4 = new BlockList()
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  privateV4.addSubnet(ip, bits)
const globalV6 = new BlockList()
globalV6.addSubnet("2000::", 3, "ipv6")
const specialV6 = new BlockList()
for (const [ip, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  specialV6.addSubnet(ip, bits, "ipv6")

export function publicAddress(ip: string) {
  if (isIP(ip) === 4) return !privateV4.check(ip)
  return isIP(ip) === 6 && globalV6.check(ip, "ipv6") && !specialV6.check(ip, "ipv6")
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

type SocksPolicy = Extract<NetworkPolicy, { access: "proxy" }>

function socksAddress(host: string) {
  if (isIP(host) === 4) return Buffer.from([1, ...host.split(".").map(Number)])
  if (isIP(host) === 6) {
    const normalized = new URL(`http://[${host}]`).hostname.slice(1, -1)
    const [start, end] = normalized.split("::")
    const left = start ? start.split(":") : []
    const right = end ? end.split(":") : []
    const groups =
      end === undefined
        ? left
        : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right]
    const address = Buffer.alloc(17)
    address[0] = 4
    groups.forEach((group, index) => {
      address.writeUInt16BE(Number.parseInt(group, 16), index * 2 + 1)
    })
    return address
  }
  const name = Buffer.from(host)
  return Buffer.concat([Buffer.from([3, name.length]), name])
}

// Forward only already validated numeric addresses to the upstream. DNS itself
// uses a separate HTTPS connection through the upstream in proxy-only mode.
async function throughSocks(
  host: string,
  port: number,
  policy: SocksPolicy,
  track: (socket: Socket) => void,
) {
  const endpoint = new URL(policy.proxy)
  const socket = await connect([parseHost(endpoint.hostname)], Number(endpoint.port), track)
  socket.setTimeout(5000, () => socket.destroy(new Error("SOCKS5 negotiation timed out.")))
  try {
    socket.write(Buffer.from([5, 1, 0]))
    if (!(await read(socket, 2)).equals(Buffer.from([5, 0])))
      throw new Error("The proxy rejected the connection.")
    const portBytes = Buffer.alloc(2)
    portBytes.writeUInt16BE(port)
    socket.write(Buffer.concat([Buffer.from([5, 1, 0]), socksAddress(host), portBytes]))
    const [version, status, , type] = await read(socket, 4)
    if (version !== 5 || status !== 0)
      throw new Error("The upstream proxy could not reach the destination.")
    const length = type === 1 ? 4 : type === 4 ? 16 : type === 3 ? (await read(socket, 1))[0] : 0
    if (!length) throw new Error("The upstream proxy returned an invalid address.")
    await read(socket, length + 2)
    socket.setTimeout(0)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

function proxyHttps(
  url: URL,
  policy: SocksPolicy,
  track: (socket: Socket) => void,
): Promise<string> {
  const host = parseHost(url.hostname)
  const port = Number(url.port || 443)
  const agent = new Agent()
  agent.createConnection = (_options, callback) => {
    void throughSocks(host, port, policy, track)
      .then((socket) =>
        callback?.(null, tlsConnect({ socket, host, servername: isIP(host) ? undefined : host })),
      )
      .catch((error: Error) => callback?.(error, undefined as never))
    return undefined
  }
  return new Promise<string>((resolve, reject) => {
    const req = request(
      url,
      {
        agent,
        signal: AbortSignal.timeout(8000),
        headers: { Accept: "application/dns-json, application/json, text/plain" },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy(new Error("The HTTPS service returned an unsuccessful response."))
        }
        let data = ""
        response.setEncoding("utf8")
        response.on("data", (chunk: string) => {
          data += chunk
          if (data.length > 65536) response.destroy(new Error("The HTTPS response is too large."))
        })
        response.once("error", reject)
        response.once("end", () => resolve(data))
      },
    )
    req.once("error", reject)
    req.end()
  }).finally(() => agent.destroy())
}

export async function captureProxy(
  network: DirectNetwork,
  policy?: NetworkPolicy,
  socketPath?: string,
) {
  if (!policy && network.dnsMode === "system" && !network.hosts.length) return null
  const active = new Set<Socket>()
  const mappings = new Map(network.hosts.map(({ from, to }) => [parseHost(from), parseHost(to)]))
  const resolver = new Resolver({ timeout: 2500, tries: 2 })
  if (network.dnsMode === "custom") resolver.setServers(network.dns)
  const failures = new Map<string, string>()
  const targets = policy?.access === "trusted" ? trustedTargets(policy.targets) : undefined
  const ports =
    policy && policy.access !== "trusted" ? new Set(policy.ports ?? [80, 443]) : undefined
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
    if (policy?.access === "proxy") {
      const answers = await Promise.all(
        ["A", "AAAA"].map(async (type) => {
          const url = new URL(policy.resolver)
          url.searchParams.set("name", host)
          url.searchParams.set("type", type)
          const reply = JSON.parse(await proxyHttps(url, policy, track)) as {
            Status?: number
            Answer?: { type: number; data: string }[]
          }
          if (reply.Status !== 0 && reply.Status !== 3)
            throw new Error("The DNS-over-HTTPS resolver failed.")
          return (reply.Answer ?? [])
            .filter((answer) => answer.type === (type === "A" ? 1 : 28))
            .map(({ data }) => data)
        }),
      )
      return answers.flat()
    }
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
    let upstream: Socket | undefined
    let prefix: Buffer | undefined
    const success = Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])
    try {
      if (targets && !targets.has(JSON.stringify([host, port]))) {
        throw new Error("The destination is outside the trusted target list.")
      }
      if (ports && !ports.has(port)) {
        throw new Error("The destination port is outside the network policy.")
      }
      const addresses = await addressesFor(host)
      if (
        policy &&
        policy.access !== "trusted" &&
        (!addresses.length || addresses.some((ip) => !publicAddress(ip)))
      ) {
        throw new Error("The destination has no permitted public address.")
      }
      if (closing || socket.destroyed) return
      if (policy?.httpsOnly) {
        // SOCKS carries a byte stream. Check the initial TLS handshake before
        // opening a connection, including for redirect or browser traffic.
        socket.write(success)
        prefix = await read(socket, 6)
        if (prefix[0] !== 22 || prefix[1] !== 3 || prefix[5] !== 1) {
          throw new Error("This profile requires a TLS connection.")
        }
      }
      if (policy?.access === "proxy") {
        let failure: unknown
        for (const address of addresses) {
          try {
            upstream = await throughSocks(address, port, policy, track)
            break
          } catch (error) {
            failure = error
          }
        }
        if (!upstream) throw failure ?? new Error("No address was found.")
      } else upstream = await connect(addresses, port, track)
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
    if (prefix) upstream.write(prefix)
    else socket.write(success)
    socket.pipe(upstream).pipe(socket)
  }
  const server = createServer((socket) => {
    track(socket)
    socket.setTimeout(10000, () => socket.destroy())
    void forward(socket).catch(() => socket.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])))
  })
  if (socketPath) server.listen(socketPath)
  else server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    url: `socks5://127.0.0.1:${socketPath ? 1080 : (server.address() as AddressInfo).port}`,
    failure: (url: string) => failures.get(parseHost(new URL(url).hostname)),
    async check() {
      if (policy?.access !== "proxy" || !policy.checkUrl) return null
      const url = new URL(policy.checkUrl)
      // The configured endpoint is trusted by the profile owner.
      const response = (await proxyHttps(url, policy, track)).trim()
      const ip = isIP(response) ? response : (JSON.parse(response) as { ip?: string }).ip
      if (typeof ip !== "string" || !isIP(ip))
        throw new Error("The exit check did not return an IP address.")
      return { ip, at: new Date().toISOString() }
    },
    async close() {
      closing = true
      resolver.cancel()
      for (const socket of active) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
