import { availableParallelism } from "node:os";
import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { boundedNumber } from "@/lib/args";
import { CliError, prettyArg, printSuccess, printTextLine } from "@/lib/json-output";
import { privacyStatus, setupPrivacy } from "@/lib/privacy/assets";
import { readPrivacyInput, readPrivacyJsonl } from "@/lib/privacy/input";
import { PrivacyCategory, redactSpans } from "@/lib/privacy/redaction";
import { PrivacyWorker } from "@/lib/privacy/worker";

const timeoutArg = {
	type: "number" as const,
	default: 120,
	parse: boundedNumber("timeout", { min: 1, max: 3600, integer: true }),
	description: "Timeout in seconds for model loading or one classification",
};

const setup = define({
	name: "setup",
	description: "Install the local privacy runtime and download verified model weights",
	args: {
		precision: {
			type: "enum",
			choices: ["f16", "q8"],
			default: "f16",
			description: "F16 reference model (2.82 GB) or smaller Q8 model (1.64 GB)",
		},
		model: { type: "string", description: "Use an existing pinned GGUF file instead of downloading it" },
		runtime: { type: "string", description: "Use an existing compatible yello-privacy executable" },
		timeout: timeoutArg,
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		const precision = values.precision === "q8" ? "q8" : "f16";
		const result = await setupPrivacy(precision, values.model, values.runtime, values.timeout * 1000);

		if (values.pretty)
			console.log(`Local privacy filtering is ready (${precision}). Run yello privacy redact < input.txt`);
		else printSuccess("privacy.setup", result);
	},
});

const status = define({
	name: "status",
	description: "Inspect the local privacy runtime and model without downloading anything",
	args: { verify: { type: "boolean", description: "Recheck the entire model's SHA-256 checksum" }, pretty: prettyArg },
	run: async ({ values }) => {
		const result = await privacyStatus(values.verify);

		if (values.pretty)
			console.log(
				result.ready
					? `Local privacy filtering is ready (${result.settings?.precision}).`
					: "Local privacy filtering is not ready. Run yello privacy setup.",
			);
		else printSuccess("privacy.status", result);
	},
});

function selectedCategories(value?: string) {
	if (!value) return PrivacyCategory.options;
	const result = PrivacyCategory.array().safeParse(value.split(",").map((part) => part.trim()));

	if (!result.success)
		throw new CliError(
			`Categories must be a comma-separated list of: ${PrivacyCategory.options.join(", ")}.`,
			"invalid_arguments",
		);

	return result.data;
}

const redact = define({
	name: "redact",
	description: "Redact UTF-8 stdin locally; write only redacted text to stdout",
	examples: `$ yello privacy redact < message.txt
$ yello privacy redact --json < message.txt
$ yello privacy redact --jsonl < messages.jsonl`,
	args: {
		json: { type: "boolean", description: "Return JSON with redacted text and span metadata" },
		jsonl: { type: "boolean", description: 'Process one {"text":"..."} object per line using one loaded model' },
		categories: {
			type: "string",
			description: `Categories to redact (default: ${PrivacyCategory.options.join(",")})`,
		},
		threshold: {
			type: "number",
			default: 0.5,
			parse: boundedNumber("threshold", { min: 0, max: 1 }),
			description: "Minimum entity confidence",
		},
		threads: {
			type: "number",
			default: Math.min(4, availableParallelism()),
			parse: boundedNumber("threads", { min: 1, max: 256, integer: true }),
			description: "CPU worker threads",
		},
		timeout: timeoutArg,
	},
	run: async ({ values }) => {
		const categories = selectedCategories(values.categories);

		if (values.json && values.jsonl) throw new CliError("Choose --json or --jsonl.", "invalid_arguments");

		if (process.stdin.isTTY) throw new CliError("Pipe UTF-8 text into privacy redact.", "invalid_arguments");
		const state = await privacyStatus();

		if (!state.ready || !state.settings)
			throw new CliError("Local privacy filtering is not ready. Run yello privacy setup.", "privacy_not_ready");

		const worker = new PrivacyWorker(
			state.runtimePath,
			state.settings.modelPath,
			values.threshold,
			values.threads,
			values.timeout * 1000,
		);

		try {
			await worker.ready();

			if (values.jsonl) {
				for await (const text of readPrivacyJsonl(Bun.stdin.stream())) {
					await printTextLine(JSON.stringify(redactSpans(text, await worker.classify(text), categories)));
				}
			} else {
				const text = await readPrivacyInput(Bun.stdin.stream());
				const result = redactSpans(text, await worker.classify(text), categories);

				if (values.json) await printTextLine(JSON.stringify(result));
				else process.stdout.write(result.text);
			}
		} finally {
			await worker.close();
		}
	},
});

export default defineGroup({
	name: "privacy",
	description: "Set up and run local privacy filtering",
	commands: [setup, status, redact],
});
