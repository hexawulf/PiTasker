import { describe, expect, it } from "vitest";
import { parseCronJournal, redirectTarget } from "../../server/services/cronSeen";

describe("redirectTarget", () => {
  it.each([
    ["/home/user/bin/x >> /home/user/logs/x.log 2>&1", "/home/user/logs/x.log"],
    ["/home/user/bin/x > /tmp/out.txt", "/tmp/out.txt"],
    ["/home/user/bin/x >/dev/null 2>&1", null],
    ["/home/user/bin/x 2>> /home/user/logs/err.log", null],
    ["/home/user/bin/x > /home/user/logs/r-$(date +\\%F).log", null],
    ["/home/user/bin/x", null],
  ])("%s", (cmd, file) => expect(redirectTarget(cmd)).toBe(file));
});

describe("parseCronJournal", () => {
  it("keeps the newest start per command for this user", () => {
    const lines = [
      { MESSAGE: "(zk) CMD (/home/user/bin/a >> /x.log 2>&1)", __REALTIME_TIMESTAMP: "1759200000000000" },
      { MESSAGE: "(zk) CMD (/home/user/bin/a >> /x.log 2>&1)", __REALTIME_TIMESTAMP: "1759200300000000" },
      { MESSAGE: "(root) CMD (/usr/bin/other)", __REALTIME_TIMESTAMP: "1759200300000000" },
      { MESSAGE: "pam_unix(cron:session): session opened", __REALTIME_TIMESTAMP: "1" },
    ].map((x) => JSON.stringify(x)).join("\n");
    const m = parseCronJournal(lines + "\nnot json\n", "zk");
    expect([...m.entries()]).toEqual([["/home/user/bin/a >> /x.log 2>&1", 1759200300000]]);
  });
});

