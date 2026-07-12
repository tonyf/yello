#!/usr/bin/env bun

type Options = {
	sessions: number;
	heartbeatSeconds: number;
	legacyPollSeconds: number;
	targetUrl: string | null;
};

const options = parseArgs(process.argv.slice(2));
refuseProductionTarget(options.targetUrl);

const leaseRenewalsPerSecond = options.sessions / options.heartbeatSeconds;
const legacyPollingRequestsPerSecond = (options.sessions * 1.5) / options.legacyPollSeconds;
const legacyRedisCommandsPerSecond = legacyPollingRequestsPerSecond * 4;

const result = {
	sessions: options.sessions,
	heartbeatSeconds: options.heartbeatSeconds,
	leaseRenewalsPerSecond,
	legacyPollSeconds: options.legacyPollSeconds,
	legacyPollingRequestsPerSecond,
	legacyRedisCommandsPerSecond,
	targetUrl: options.targetUrl ?? "calculation-only",
};

if (options.heartbeatSeconds <= options.legacyPollSeconds) {
	console.error("Presence load model failed: heartbeat interval must stay above legacy polling cadence.");
	process.exit(1);
}

if (leaseRenewalsPerSecond > 600 && options.sessions === 10_000) {
	console.error("Presence load model failed: 10k sessions should stay near the 500 renewals/sec design target.");
	process.exit(1);
}

console.log(JSON.stringify(result, null, 2));

function parseArgs(args: string[]): Options {
	const options: Options = {
		sessions: 10_000,
		heartbeatSeconds: 20,
		legacyPollSeconds: 5,
		targetUrl: process.env.YELLO_SERVER_URL ?? null,
	};

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const next = args[i + 1];
		if (arg === "--sessions" && next) {
			options.sessions = positiveInt(next, "sessions");
			i++;
		} else if (arg === "--heartbeat-seconds" && next) {
			options.heartbeatSeconds = positiveInt(next, "heartbeat-seconds");
			i++;
		} else if (arg === "--legacy-poll-seconds" && next) {
			options.legacyPollSeconds = positiveInt(next, "legacy-poll-seconds");
			i++;
		} else if (arg === "--target" && next) {
			options.targetUrl = next;
			i++;
		} else if (arg === "--help") {
			console.log(
				[
					"Usage: bun run scripts/presence-load-model.ts [options]",
					"",
					"Options:",
					"  --sessions <n>               Default 10000",
					"  --heartbeat-seconds <n>      Default 20",
					"  --legacy-poll-seconds <n>    Default 5",
					"  --target <url>               Optional local/dev target label",
				].join("\n"),
			);
			process.exit(0);
		}
	}

	return options;
}

function positiveInt(value: string, label: string) {
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		console.error(`Invalid ${label}: expected a positive integer`);
		process.exit(1);
	}
	return parsed;
}

function refuseProductionTarget(targetUrl: string | null) {
	if (!targetUrl) return;
	let parsed: URL;
	try {
		parsed = new URL(targetUrl);
	} catch {
		console.error("Refusing presence load model: target URL is invalid.");
		process.exit(1);
	}

	const hostname = parsed.hostname.toLowerCase();
	const local =
		hostname === "localhost" ||
		hostname === "127.0.0.1" ||
		hostname === "::1" ||
		hostname.endsWith(".localhost") ||
		hostname.endsWith(".test");

	if (!local) {
		console.error("Refusing presence load model against a non-local target.");
		process.exit(1);
	}
}
