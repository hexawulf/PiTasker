import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("dotenv ignore rules", () => {
  it("ignores dotenv variants while keeping the example template visible", () => {
    for (const file of [".env", ".env.test", ".env.local"]) {
      const result = spawnSync("git", ["check-ignore", "--no-index", "--quiet", file], { encoding: "utf8" });
      expect(result.status, `${file} should be ignored`).toBe(0);
    }

    const example = spawnSync("git", ["check-ignore", "--no-index", "--quiet", ".env.example"], { encoding: "utf8" });
    expect(example.status, ".env.example should remain visible").toBe(1);
  });
});
