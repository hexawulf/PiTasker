import { describe, expect, it } from "vitest";
import { nameForJob } from "../../server/crontab/naming";

const name = (command: string, schedule = "0 * * * *", jobName?: string) => nameForJob({ command, schedule, name: jobName });

describe("nameForJob", () => {
  it("keeps a PiTasker name from the marker", () => {
    expect(name("/home/zk/bin/a.sh", "0 * * * *", "Nightly report")).toBe("Nightly report");
  });

  it("uses the script file name of a plain line", () => {
    expect(name("/home/zk/bin/duckdns/duck.sh >> /home/zk/logs/duckdns.log 2>&1")).toBe("duck.sh");
  });

  it("skips leading environment assignments", () => {
    expect(name("TZ=Asia/Taipei LANG=C /home/zk/bin/wulfreport.sh >> /home/zk/logs/w.log 2>&1")).toBe("wulfreport.sh");
  });

  it("skips interpreters and their flags", () => {
    expect(name("/usr/bin/bash /home/zk/bin/fail2ban-status.sh >> /home/zk/logs/f.log 2>&1")).toBe("fail2ban-status.sh");
    expect(name("/usr/bin/env python3 -u /home/zk/bin/sweep.py --mail")).toBe("sweep.py");
  });

  it("skips wrapper options together with their values", () => {
    expect(name("nice -n 10 /home/zk/bin/job.sh")).toBe("job.sh");
    expect(name("/usr/bin/ionice -c 3 nice -n 19 /home/zk/bin/backup.sh >> /tmp/b.log")).toBe("backup.sh");
    expect(name("timeout 5m /home/zk/bin/sync.sh")).toBe("sync.sh");
    expect(name("timeout -s KILL 30 /usr/bin/bash /home/zk/bin/sync.sh")).toBe("sync.sh");
    expect(name("nice -n10 /home/zk/bin/job.sh")).toBe("job.sh");
  });

  it("skips kuma-push-run.sh and its monitor up to --", () => {
    expect(name("/home/zk/bin/kuma-push-run.sh pa-duckdns -- /home/zk/bin/duckdns/duck.sh >> /home/zk/logs/d.log 2>&1")).toBe("duck.sh");
    expect(name("TZ=Asia/Taipei /home/zk/bin/kuma-push-run.sh pa-wulfreport -- /home/zk/bin/wulfreport.sh")).toBe("wulfreport.sh");
  });

  it("falls back to the first word when nothing else is left", () => {
    expect(name("/home/zk/bin/kuma-push-run.sh pa-x")).toBe("kuma-push-run.sh");
    expect(name("bash >> /tmp/x.log")).toBe("bash");
  });

  it("marks @reboot lines", () => {
    expect(name("/home/zk/bin/start.sh", "@reboot")).toBe("start.sh (boot)");
  });
});
