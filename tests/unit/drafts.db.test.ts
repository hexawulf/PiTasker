import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { storage } from "../../server/storage";
import { hasPg } from "../setup/pg";
import { resetDb, setCrontab, startApp, type Client } from "./helpers/app";

const CURATED_HASH = createHash("sha256").update("x\n").digest("hex");

const doc = {
  lines: [
    { kind: "comment" as const, text: "# name: rot" },
    { kind: "job" as const, text: "5 4 * * * /usr/bin/rot.sh" },
    { kind: "comment" as const, text: "# keep" },
    { kind: "blank" as const, text: "" },
  ],
  trailingNewline: true,
};

let c: Client;
beforeEach(async () => {
  c?.close();
  await resetDb();
  setCrontab("x\n");
  c = await startApp();
});
afterAll(() => {
  c?.close();
});

// The Builder's server side (4.0): one draft per node × owner, validated, auth-only.
describe.skipIf(!hasPg)("drafts routes", () => {
  it("GET before any PUT is a 404", async () => {
    expect((await c.req("GET", "/api/drafts/local/zk")).status).toBe(404);
  });

  it("PUT saves, GET returns, PUT again replaces (upsert)", async () => {
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: CURATED_HASH, doc })).status).toBe(200);
    const got = await c.req("GET", "/api/drafts/local/zk");
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ node: "local", owner: "zk", baseHash: CURATED_HASH, doc });

    const doc2 = { lines: [{ kind: "job" as const, text: "5 4 * * * /usr/bin/rot.sh" }], trailingNewline: false };
    await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: doc2 });
    const again = await c.req("GET", "/api/drafts/local/zk");
    expect(again.body.doc).toEqual(doc2);
    expect(again.body.baseHash).toBe("");
  });

  it("a draft over 1mb saves (B2 review r4 minor 2); a big body without a session is refused before it is parsed", async () => {
    // 600 rows x ~3000 chars ≈ 1.8 MB of JSON: over the app's 100kb parser, under the drafts router's limit
    const big = { lines: Array.from({ length: 600 }, (_, i) => ({ kind: "comment" as const, text: `# ${String(i).padStart(4, "0")} ${"x".repeat(3000)}` })), trailingNewline: true };
    const r = await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: big });
    expect(r.status).toBe(200);
    expect(((await c.req("GET", "/api/drafts/local/zk")).body as { doc: { lines: unknown[] } }).doc.lines).toHaveLength(600);
    const anon = await startApp({ login: false });
    try {
      expect((await anon.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: big })).status).toBe(401);
    } finally {
      anon.close();
    }
  });

  it("the pre-auth JSON limit is 100kb for every route except drafts (B2 review r7 #4)", async () => {
    // a 150kb body to a non-drafts route is refused by the parser (413), the
    // 3.x limit restored; the drafts router parses its own 20mb behind auth
    const anon = await startApp({ login: false });
    try {
      const big = { username: "admin", password: "x".repeat(150 * 1024) };
      expect((await anon.req("POST", "/api/auth/login", big)).status).toBe(413);
    } finally {
      anon.close();
    }
  });

  it("drafts are per node and owner", async () => {
    await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc });
    await c.req("PUT", "/api/drafts/local/root", { baseHash: CURATED_HASH, doc });
    expect((await c.req("GET", "/api/drafts/local/zk")).body.baseHash).toBe("");
    expect((await c.req("GET", "/api/drafts/local/root")).body.baseHash).toBe(CURATED_HASH);
    expect((await c.req("GET", "/api/drafts/other-node/zk")).status).toBe(404);
  });

  it("PUT validates the target, the baseHash and the doc", async () => {
    for (const p of ["/api/drafts/local/nobody", "/api/drafts/../zk", "/api/drafts/Local/zk"]) {
      expect((await c.req("PUT", p, { baseHash: "", doc })).status).toBe(404);
    }
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: "nothex", doc })).status).toBe(400);
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: { lines: [], trailingNewline: "yes" } })).status).toBe(400);
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc, extra: 1 })).status).toBe(400);
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: { lines: [{ kind: "job", text: "" }], trailingNewline: true } })).status).toBe(400);
    // one row is one line: an embedded newline would break "replace line n" output
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: { lines: [{ kind: "job", text: "0 0 * * * x\nSHELL=x" }], trailingNewline: true } })).status).toBe(400);
    // a CRLF crontab's rows carry a single trailing \r: still one line, saves
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: { lines: [{ kind: "job", text: "0 0 * * * x\r" }, { kind: "env", text: "MAILTO=\"\"\r" }], trailingNewline: true } })).status).toBe(200);
    // a \r in the middle is a second line, not a file ending
    expect((await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc: { lines: [{ kind: "job", text: "0 0 * * * x\rmore" }], trailingNewline: true } })).status).toBe(400);
  });

  it("DELETE throws the draft away", async () => {
    await c.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc });
    expect((await c.req("DELETE", "/api/drafts/local/zk")).status).toBe(200);
    expect((await c.req("GET", "/api/drafts/local/zk")).status).toBe(404);
    expect((await c.req("DELETE", "/api/drafts/local/zk")).status).toBe(404);
  });

  it("an unauthenticated caller gets nothing", async () => {
    const anon = await startApp({ login: false });
    expect((await anon.req("GET", "/api/drafts/local/zk")).status).toBe(401);
    expect((await anon.req("PUT", "/api/drafts/local/zk", { baseHash: "", doc })).status).toBe(401);
    expect((await anon.req("DELETE", "/api/drafts/local/zk")).status).toBe(401);
    anon.close();
  });

  it("storage layer: getDraft/saveDraft/deleteDraft round trip", async () => {
    expect(await storage.getDraft("local", "zk")).toBeUndefined();
    await storage.saveDraft("local", "zk", CURATED_HASH, doc);
    const row = await storage.getDraft("local", "zk");
    expect(row).toMatchObject({ node: "local", owner: "zk", baseHash: CURATED_HASH, doc });
    await storage.saveDraft("local", "zk", "", doc);
    expect((await storage.getDraft("local", "zk"))!.baseHash).toBe("");
    expect(await storage.deleteDraft("local", "zk")).toBe(true);
    expect(await storage.deleteDraft("local", "zk")).toBe(false);
    expect(await storage.getDraft("local", "zk")).toBeUndefined();
  });
});
