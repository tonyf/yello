import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { MAX_PRIVACY_INPUT_BYTES } from "./manifest";

function decode(bytes: Uint8Array) {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		throw new CliError("Privacy input must be valid UTF-8.", "privacy_invalid_input");
	}
}

export async function readPrivacyInput(stream: ReadableStream<Uint8Array>) {
	const chunks: Uint8Array[] = [];
	let size = 0;

	for await (const chunk of stream) {
		size += chunk.length;

		if (size > MAX_PRIVACY_INPUT_BYTES) throw new CliError("Privacy input exceeds 1 MiB.", "privacy_input_too_large");
		chunks.push(chunk);
	}

	return decode(Buffer.concat(chunks));
}

function jsonlText(line: Uint8Array) {
	try {
		const parsed = z
			.object({ text: z.string() })
			.strict()
			.parse(JSON.parse(decode(line)));

		const encoded = Buffer.from(parsed.text, "utf8");

		if (encoded.length > MAX_PRIVACY_INPUT_BYTES || encoded.toString("utf8") !== parsed.text)
			throw new Error("Invalid text");

		return parsed.text;
	} catch {
		throw new CliError(
			"Each JSONL input must be an object with valid UTF-8 text of at most 1 MiB.",
			"privacy_invalid_input",
		);
	}
}

export async function* readPrivacyJsonl(stream: ReadableStream<Uint8Array>) {
	let pending = Buffer.alloc(0);
	// JSON can escape each byte as six ASCII characters.
	const maxLine = MAX_PRIVACY_INPUT_BYTES * 6 + 128;

	for await (const chunk of stream) {
		pending = Buffer.concat([pending, chunk]);
		let newline: number;

		while ((newline = pending.indexOf(10)) >= 0) {
			if (newline > maxLine) throw new CliError("Privacy JSONL input is too large.", "privacy_input_too_large");
			yield jsonlText(pending.subarray(0, newline));
			pending = pending.subarray(newline + 1);
		}

		if (pending.length > maxLine) throw new CliError("Privacy JSONL input is too large.", "privacy_input_too_large");
	}

	if (pending.length) yield jsonlText(pending);
}
