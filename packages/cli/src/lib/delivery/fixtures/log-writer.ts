import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME_TEST_POLL_MS } from "../constants";

const directory = process.env.YELLO_CONFIG_DIR;
if (!directory) throw new Error("Missing fixture directory");
process.stdout.write("before", () => writeFileSync(join(directory, "log-ready"), "ready"));
const timer = setInterval(() => {
	if (!existsSync(join(directory, "log-release"))) return;
	clearInterval(timer);
	process.stdout.write("after", () => writeFileSync(join(directory, "log-done"), "done"));
}, RUNTIME_TEST_POLL_MS);
