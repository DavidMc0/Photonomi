import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  // GitHub Pages serves a project site under /<repo>/; the deploy workflow sets BASE_PATH.
  base: process.env.BASE_PATH ?? "/",
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        builder: resolve(import.meta.dirname, "index.html"),
        viewer: resolve(import.meta.dirname, "a/index.html"),
        test: resolve(import.meta.dirname, "test/index.html"),
      },
    },
  },
  // Photos dropped in for local testing; keep the dev server's watcher off them.
  server: { watch: { ignored: ["**/test-album/**"] } },
  // Keep the SDK out of dep pre-bundling so its `new URL(..., import.meta.url)` WASM path resolves in dev.
  optimizeDeps: { exclude: ["@withautonomi/ant-browser-sdk"] },
});
