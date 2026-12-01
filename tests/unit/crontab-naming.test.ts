import { describe, expect, it } from "vitest";
import { nameForJob } from "@shared/name";

const name = (command: string, schedule = "0 * * * *", jobName?: string) => nameForJob({ command, schedule, name: jobName });

describe("nameForJob", () => {
  it("keeps a PiTasker name from the marker", () => {
    expect(name("/home/user/bin/a.sh", "0 * * * *", "Nightly report")).toBe("Nightly report");
  });

  it("uses the script file name of a plain line", () => {
    expect(name("/home/user/bin/duckdns/duck.sh >> /home/user/logs/duckdns.log 2>&1")).toBe("duck.sh");
  });

  it("skips leading environment assignments", () => {
    expect(name("TZ=Europe/Berlin LANG=C /home/user/bin/nightreport.sh >> /home/user/logs/w.log 2>&1")).toBe("nightreport.sh");
  });

  it("skips interpreters and their flags", () => {
    expect(name("/usr/bin/bash /home/user/bin/fail2ban-status.sh >> /home/user/logs/f.log 2>&1")).toBe("fail2ban-status.sh");
    expect(name("/usr/bin/env python3 -u /home/user/bin/sweep.py --mail")).toBe("sweep.py");
  });

  it("skips wrapper options together with their values", () => {
    expect(name("nice -n 10 /home/user/bin/job.sh")).toBe("job.sh");
    expect(name("/usr/bin/ionice -c 3 nice -n 19 /home/user/bin/backup.sh >> /tmp/b.log")).toBe("backup.sh");
    expect(name("timeout 5m /home/user/bin/sync.sh")).toBe("sync.sh");
    expect(name("timeout -s KILL 30 /usr/bin/bash /home/user/bin/sync.sh")).toBe("sync.sh");
    expect(name("nice -n10 /home/user/bin/job.sh")).toBe("job.sh");
  });

  it("skips kuma-push-run.sh and its monitor up to --", () => {
    expect(name("/home/user/bin/kuma-push-run.sh duckdns -- /home/user/bin/duckdns/duck.sh >> /home/user/logs/d.log 2>&1")).toBe("duck.sh");
    expect(name("TZ=Europe/Berlin /home/user/bin/kuma-push-run.sh nightreport -- /home/user/bin/nightreport.sh")).toBe("nightreport.sh");
  });

  it("falls back to the first word when nothing else is left", () => {
    expect(name("/home/user/bin/kuma-push-run.sh pa-x")).toBe("kuma-push-run.sh");
    expect(name("bash >> /tmp/x.log")).toBe("bash");
  });

  it("marks @reboot lines", () => {
    expect(name("/home/user/bin/start.sh", "@reboot")).toBe("start.sh (boot)");
  });
});
