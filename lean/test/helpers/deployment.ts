import { readFileSync } from "node:fs";
import { deploymentFromManifest } from "../../src/index.js";
export const localDeployment = () =>
  deploymentFromManifest(JSON.parse(readFileSync(new URL("../fixtures/e2e-local/manifest.public.json", import.meta.url), "utf8")));
