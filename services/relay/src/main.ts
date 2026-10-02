import { AttemptManager } from "./attempts";
import { browserRunner } from "./browser";
import { loadConfig } from "./config";
import { Logger, stdoutSink } from "./logger";
import { createRelayServer } from "./server";

const log = new Logger(stdoutSink);

let config;
try {
  config = loadConfig();
} catch (error) {
  log.error("config.invalid", { reason: error instanceof Error ? error.message : "unknown" });
  process.exit(1);
}

const manager = new AttemptManager(
  browserRunner({
    channel: config.channel,
    headless: config.headless,
    wwwroot: config.wwwroot,
    idpOrigins: config.idpOrigins,
    timing: config.timing,
    traceProofs: config.traceProofs,
  }),
  log,
  config.limits,
);
const server = createRelayServer(manager, config.secret, log);
server.listen(config.port, config.host, () => {
  log.info("relay.listening", { host: config.host, port: config.port, moodle: config.wwwroot, channel: config.channel || "chromium", traceProofs: config.traceProofs });
});

function shutdown(signal: string): void {
  log.info("relay.shutdown", { signal });
  manager.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
