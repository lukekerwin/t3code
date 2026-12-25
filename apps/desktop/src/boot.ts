// The personal fork runs beside the official app with its own data and update policy.
if (require("electron").app.isPackaged) {
  process.env.T3CODE_HOME = require("node:path").join(require("node:os").homedir(), ".t3-personal");
  process.env.T3CODE_DISABLE_AUTO_UPDATE = "true";
}
require("./compileCache.cjs");
require("./main.cjs");
