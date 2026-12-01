// Invariant R for the e2e hub (4.0, B3 review r3 #3): the hub process that
// Playwright starts runs with the fake crontab on its PATH, and the fake now
// accepts installs (`crontab FILE`, `crontab -u USER FILE`) so tests can run
// the install snippet. The hub itself must still only READ: every call it
// made in this run (scripts/e2e-server.sh truncates the log at start) must
// be exactly `crontab -l`. The snippet tests run the fake with their own
// environment, so their installs never reach this log.
import fs from "fs";
import path from "path";

export default function globalTeardown() {
  const log = path.resolve(import.meta.dirname, "..", "..", ".e2e", "crontab.log");
  if (!fs.existsSync(log)) throw new Error(`Invariant R check: ${log} is missing (scripts/e2e-server.sh creates it)`);
  const calls = fs.readFileSync(log, "utf8").split("\n").filter((l) => l !== "");
  const bad = calls.filter((l) => l !== "crontab -l");
  if (bad.length > 0) throw new Error(`Invariant R: the e2e hub called crontab with something other than -l:\n${[...new Set(bad)].join("\n")}`);
  console.log(`Invariant R: the e2e hub made ${calls.length} crontab calls, all \`crontab -l\``);
}
