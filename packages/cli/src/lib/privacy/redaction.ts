import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { PRIVACY_PROTOCOL } from "./manifest";

const categories = {
	private_email: "email",
	private_phone: "phone",
	private_person: "person",
	private_address: "address",
	private_date: "date",
	private_url: "url",
	account_number: "account_number",
	secret: "secret",
} as const;

export const PrivacyCategory = z.enum([
	"email",
	"phone",
	"person",
	"address",
	"date",
	"url",
	"account_number",
	"secret",
]);

export type PrivacyCategory = z.infer<typeof PrivacyCategory>;

const Detection = z.object({
	start: z.number().int().nonnegative(),
	end: z.number().int().positive(),
	score: z.number().min(0).max(1),
	label: z.enum([
		"private_email",
		"private_phone",
		"private_person",
		"private_address",
		"private_date",
		"private_url",
		"account_number",
		"secret",
	]),
});

export const PrivacyResponse = z.object({ protocol: z.literal(PRIVACY_PROTOCOL), spans: z.array(Detection) });

export type PrivacyResponse = z.infer<typeof PrivacyResponse>;

function byteBoundary(text: Uint8Array, offset: number) {
	return offset === 0 || offset === text.length || ((text[offset] ?? 0) & 0xc0) !== 0x80;
}

export function redactSpans(text: string, response: PrivacyResponse, selected: readonly PrivacyCategory[]) {
	const bytes = Buffer.from(text, "utf8");
	const spans = [...response.spans].sort((a, b) => a.start - b.start || a.end - b.end);
	const parts: Buffer[] = [];
	const redactions: { start: number; end: number; category: PrivacyCategory; score: number }[] = [];
	let previousEnd = 0;
	let cursor = 0;

	for (const span of spans) {
		if (
			span.start < previousEnd ||
			span.end <= span.start ||
			span.end > bytes.length ||
			!byteBoundary(bytes, span.start) ||
			!byteBoundary(bytes, span.end)
		)
			throw new CliError("Privacy runtime returned invalid spans; no text was emitted.", "privacy_invalid_response");
		previousEnd = span.end;
		const category = categories[span.label];

		if (!selected.includes(category)) continue;
		parts.push(bytes.subarray(cursor, span.start), Buffer.from(`[redacted ${category.replaceAll("_", " ")}]`));
		cursor = span.end;
		redactions.push({ start: span.start, end: span.end, category, score: span.score });
	}

	parts.push(bytes.subarray(cursor));

	return { text: Buffer.concat(parts).toString("utf8"), redactions };
}
