import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// `--mode antnet` builds the copy published on Antnet (see antnet/README.md): root base
// path, its own output folder, and a preview server that enforces Antnet's content policy.
export default defineConfig(({ mode }) => {
  const antnet = mode === "antnet";
  const csp = antnet ? readFileSync(resolve(import.meta.dirname, "antnet/csp.txt"), "utf8").trim() : "";
  return {
  // GitHub Pages serves a project site under /<repo>/; the deploy workflow sets BASE_PATH.
  base: antnet ? "/" : (process.env.BASE_PATH ?? "/"),
  build: {
    outDir: antnet ? "dist-antnet" : "dist",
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
  preview: antnet ? { headers: { "Content-Security-Policy": csp } } : {},
  };
});
