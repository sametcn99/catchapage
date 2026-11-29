import { defineConfig } from "vite"

export default defineConfig({
  envDir: false,
  build: { outDir: "dist/web", emptyOutDir: true },
})
