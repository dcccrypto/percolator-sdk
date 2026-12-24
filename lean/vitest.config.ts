import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
/** examples/ import the package by its name: here that is src/ */
const alias = { "@percolator/lean": fileURLToPath(new URL("./src/index.ts", import.meta.url)) };
export default defineConfig({ resolve: { alias }, test: { include: ["test/unit/**/*.test.ts"], testTimeout: 20_000 } });
