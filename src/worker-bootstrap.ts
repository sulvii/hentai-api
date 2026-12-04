console.log("[worker-bootstrap] Starting Telegram worker", {
  node: process.version,
  platform: process.platform,
  cwd: process.cwd(),
});

import("./telegram.ts")
  .then(() => {
    console.log("[worker-bootstrap] Telegram worker module loaded");
  })
  .catch((error) => {
    console.error("[worker-bootstrap] Telegram worker failed before startup:", error);
    if (error instanceof Error) console.error(error.stack || error.message);
    process.exitCode = 1;
  });
