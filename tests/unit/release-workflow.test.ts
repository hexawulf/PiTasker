import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const workflow = fs.readFileSync(path.resolve(".github/workflows/release.yml"), "utf8");

describe("release workflow contract", () => {
  it("runs only for version tags and uses pinned actions without persisted credentials", () => {
    expect(workflow).toContain('tags: ["v*"]');
    const actions = [...workflow.matchAll(/^\s+(?:-\s+)?uses: ([^\s#]+)/gm)].map((match) => match[1]);
    expect(actions.length).toBeGreaterThanOrEqual(3);
    expect(actions.every((action) => /@[0-9a-f]{40}$/.test(action))).toBe(true);
    expect(workflow).toContain("persist-credentials: false");
  });

  it("builds, audits, checksums, and attests the application, agent, and SBOM", () => {
    for (const line of [
      "npm audit --omit=dev --audit-level=high",
      "npm run build",
      "npm sbom --omit=dev --sbom-format=cyclonedx",
      'tar -czf "release/pitasker-${RELEASE_TAG}.tar.gz" dist',
      'cp dist/agent.mjs "release/pitasker-agent-${RELEASE_TAG}.mjs"',
      'sha256sum "pitasker-${RELEASE_TAG}.tar.gz"',
      "uses: actions/attest@",
      "gh release create",
    ]) expect(workflow).toContain(line);
  });

  it("grants only release publication and provenance permissions to its job", () => {
    expect(workflow).toMatch(/permissions:\n\s+contents: write\n\s+id-token: write\n\s+attestations: write/);
    expect(workflow).toContain('test -s release-notes.md');
    expect(workflow).toContain('--title "PiTasker ${version}"');
  });
});
