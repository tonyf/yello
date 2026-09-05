import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import init from "./init.json";

const binary = Bun.which(process.env.S2LITE_BIN || "s2");
if (!binary) throw new Error("Install S2 CLI 0.42.7 or set S2LITE_BIN to its executable path. See docs/s2-lite.md.");

const dataRoot = resolve(process.env.S2LITE_DATA_DIR || join(import.meta.dir, "..", "..", ".data", "s2-lite"));
await mkdir(dataRoot, { recursive: true });
const spec = structuredClone(init);
spec.basins[0].name = process.env.S2_BASIN || spec.basins[0].name;
const initPath = join(dataRoot, "init.json");
await writeFile(initPath, JSON.stringify(spec));

const child = Bun.spawn(
	[
		binary,
		"lite",
		"--local-root",
		join(dataRoot, "db"),
		"--init-file",
		initPath,
		"--port",
		process.env.PORT || "8080",
		"--no-cors",
	],
	{ stdin: "inherit", stdout: "inherit", stderr: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
process.exit(await child.exited);
