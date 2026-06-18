import fs from "node:fs"
import fsPromises from "node:fs/promises"
import util from "node:util"

if (typeof (globalThis as any).Bun === "undefined") {
  class NodeFileSink {
    private fd: number | null = null

    constructor(private filePath: string) {}

    start() {
      try {
        this.fd = fs.openSync(this.filePath, "w")
      } catch (err) {
        console.error("Failed to open log file:", err)
      }
    }

    write(chunk: string) {
      if (this.fd === null) {
        this.start()
      }
      if (this.fd !== null) {
        fs.writeSync(this.fd, chunk)
      }
    }

    flush() {
      if (this.fd !== null) {
        fs.fsyncSync(this.fd)
      }
      return 0
    }

    end() {
      if (this.fd !== null) {
        fs.closeSync(this.fd)
        this.fd = null
      }
    }
  }

  class NodeBunFile {
    constructor(private filePath: string) {}

    async exists(): Promise<boolean> {
      try {
        await fsPromises.access(this.filePath)
        return true
      } catch {
        return false
      }
    }

    async text(): Promise<string> {
      return fsPromises.readFile(this.filePath, "utf-8")
    }

    writer() {
      const sink = new NodeFileSink(this.filePath)
      return sink
    }
  }

  ;(globalThis as any).Bun = {
    env: process.env,
    file(filePath: string) {
      return new NodeBunFile(filePath)
    },
    async write(filePath: string, content: string | Uint8Array) {
      await fsPromises.writeFile(filePath, content)
      return typeof content === "string" ? content.length : content.byteLength
    },
    inspect(arg: any, options?: any) {
      return util.inspect(arg, {
        depth: options?.depth === Infinity ? null : options?.depth,
        colors: options?.colors ?? false,
      })
    },
  }
}
