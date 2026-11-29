import { describe, expect, it } from "vitest";
import { redactRunOutput, summarizeOutput } from "../../server/services/taskRunner";

describe("task run output redaction", () => {
  it("redacts credentials from retained stdout and stderr", () => {
    const run = redactRunOutput({ stdout: "API_KEY=demo-value\n", stderr: "password=demo-value\n" });

    expect(run.stdout).toBe("API_KEY=[REDACTED]\n");
    expect(run.stderr).toBe("password=[REDACTED]\n");
    expect(`${run.stdout}${run.stderr}`).not.toContain("demo-value");
  });

  it("redacts credentials from the task summary", () => {
    expect(summarizeOutput({ stdout: "API_KEY=demo-value\n", stderr: "", status: "success", exitCode: 0, signal: null }))
      .toBe("API_KEY=[REDACTED]");
  });
});
