// README screenshots only (npm run screenshots): a neutral host name for the
// hub, so the header ("user@host") and the hub's Fleet card never show the
// machine the harness runs on. Loaded with node --require by
// scripts/e2e-server.sh when PITASKER_SCREENSHOT_HOSTNAME is set; never in
// production (the variable is not read anywhere else).
"use strict";
const os = require("os");
const name = process.env.PITASKER_SCREENSHOT_HOSTNAME;
if (name) {
  os.hostname = () => name;
  require("module").syncBuiltinESMExports(); // `import { hostname } from "os"` too
}
