import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
/** examples/ import the package by its name: here that is src/ */
const alias = { "@percolator/lean": fileURLToPath(new URL("./src/index.ts", import.meta.url)) };
/** The local end-to-end world: real program ELFs in LiteSVM. `LEAN_ELF_DIR=<folder with the *.so> pnpm test:e2e` */
export default defineConfig({ resolve: { alias }, test: { include: ["test/e2e/**/*.test.ts"], testTimeout: 600_000, hookTimeout: 120_000 } });
