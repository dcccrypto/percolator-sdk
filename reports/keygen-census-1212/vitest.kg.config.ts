import { defineConfig, mergeConfig } from "vitest/config";
import base from "../vitest.config";

export default mergeConfig(
  base,
  defineConfig({
    root: new URL("..", import.meta.url).pathname,
    test: { setupFiles: [new URL("./setup.ts", import.meta.url).pathname] },
  }),
);
