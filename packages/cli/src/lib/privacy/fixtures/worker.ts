import { PRIVACY_RUNTIME_VERSION } from "../manifest";

if (process.argv[2] === "--version") {
	console.log(PRIVACY_RUNTIME_VERSION);
	process.exit(0);
}

const mode = process.argv[2];

if (process.env.PF_DUMP_TAPS || process.env.TEST_PRIVATE_CREDENTIAL) process.exit(10);

if (mode === "crash") process.exit(1);

if (mode === "slow-ready") await Bun.sleep(60_000);

process.stdout.write('{"protocol":1,');

await Bun.sleep(2);

process.stdout.write('"ready":true}\n');

if (mode === "blocked-input") await Bun.sleep(60_000);

let pending = Buffer.alloc(0);

let count = 0;

for await (const chunk of Bun.stdin.stream()) {
	pending = Buffer.concat([pending, chunk]);

	while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32LE()) {
		const length = pending.readUInt32LE();
		const text = pending.subarray(4, 4 + length);
		pending = pending.subarray(4 + length);
		count += 1;

		if (mode === "invalid-json") {
			process.stdout.write("bad-secret-sentinel\n");
			continue;
		}

		if (mode === "truncated") {
			process.stdout.write('{"protocol":');
			process.exit(1);
		}

		if (mode === "slow-response") await Bun.sleep(60_000);
		const start = text.indexOf("<secret>");
		const spans = start < 0 ? [] : [{ start, end: start + 8, label: "secret", score: 1 / count }];
		process.stdout.write(JSON.stringify({ protocol: 1, spans }) + "\n");
	}
}
