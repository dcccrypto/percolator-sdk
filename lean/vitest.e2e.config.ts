import { defineConfig } from "vitest/config";
/** The local end-to-end world: real program ELFs in LiteSVM. `LEAN_ELF_DIR=<folder with the *.so> pnpm test:e2e` */
export default defineConfig({ test: { include: ["test/e2e/**/*.test.ts"], testTimeout: 600_000, hookTimeout: 120_000 } });
