// README screenshots only (npm run screenshots): a neutral host and user name
// for the hub, so the header ("user@host") and the hub's Fleet card never show the
// machine the harness runs on. Loaded with node --require by
// scripts/e2e-server.sh when PITASKER_SCREENSHOT_HOSTNAME is set; never in
// production (the variable is not read anywhere else).
"use strict";
const os = require("os");
const name = process.env.PITASKER_SCREENSHOT_HOSTNAME;
if (name) {
  os.hostname = () => name;
  // the header shows user@host: a neutral user name too (the home directory
  // and uid stay the real ones, so paths and the crontab are unchanged)
  const userInfo = os.userInfo.bind(os);
  os.userInfo = (opts) => ({ ...userInfo(opts), username: process.env.PITASKER_SCREENSHOT_USER || "demo" });
  require("module").syncBuiltinESMExports(); // `import { hostname } from "os"` too
}
