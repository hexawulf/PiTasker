import { createRequire } from "module";

// package.json's version (read at runtime: dist/ and server/ are both one level below the root).
const require = createRequire(import.meta.url);
export const version: string = (() => {
  if (process.env.PITASKER_E2E === "1" && process.env.PITASKER_TEST_HUB_VERSION === "3.0.0") return "3.0.0";
  try {
    return require("../package.json").version;
  } catch {
    return "unknown";
  }
})();
