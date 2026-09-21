import { z } from "zod";
import { PII_CATEGORIES, type PiiCategory } from "./policy";

/** Offsets are half-open UTF-8 byte offsets into the exact submitted content. */
export const PiiSpan = z.strictObject({
	category: z.enum(PII_CATEGORIES),
	start: z.number().int().nonnegative(),
	end: z.number().int().positive(),
});

export type PiiSpan = z.infer<typeof PiiSpan>;

export const PiiReport = z.strictObject(
	{
		v: z.literal(1, { error: "Unsupported PII report version. Update your Yello client." }),
		sha256: z.string().regex(/^[a-f0-9]{64}$/),
		spans: z.array(PiiSpan).max(32768),
	},
	{ error: "A client PII report is required. Update your Yello client." },
);

export type PiiReport = z.infer<typeof PiiReport>;

export type ReportedPiiSpan = PiiSpan & { value: string };

export class InvalidPiiReport extends Error {
	constructor() {
		super(
			"A valid client PII report is required for this content. Update your Yello client and check the content again.",
		);
		this.name = "InvalidPiiReport";
	}
}

export async function contentDigest(content: string) {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));

	return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Validate metadata only. This module contains no PII detection or model code. */
export async function readPiiReport(content: string, report: PiiReport | undefined): Promise<ReportedPiiSpan[]> {
	const parsed = PiiReport.safeParse(report);

	if (!parsed.success || parsed.data.sha256 !== (await contentDigest(content))) throw new InvalidPiiReport();
	const bytes = new TextEncoder().encode(content);
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

	if (decoder.decode(bytes) !== content) throw new InvalidPiiReport();

	return parsed.data.spans.map((span) => {
		if (span.end <= span.start || span.end > bytes.length) throw new InvalidPiiReport();

		try {
			return { ...span, value: decoder.decode(bytes.subarray(span.start, span.end)) };
		} catch {
			throw new InvalidPiiReport();
		}
	});
}

export const REDACTION_LABELS: Record<PiiCategory, string> = {
	email: "[redacted email]",
	phone: "[redacted phone]",
	ssn: "[redacted ssn]",
	credit_card: "[redacted card]",
	api_key: "[redacted api key]",
	person: "[redacted person]",
	address: "[redacted address]",
	date: "[redacted date]",
	url: "[redacted url]",
	account_number: "[redacted account number]",
	secret: "[redacted secret]",
};

/** Preserve the established start-first, longest-overlap redaction behavior. */
export function redactPiiSpans(content: string, spans: readonly PiiSpan[], categories: readonly PiiCategory[]) {
	const bytes = new TextEncoder().encode(content);
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

	const selected = spans
		.filter((span) => categories.includes(span.category))
		.sort((a, b) => a.start - b.start || b.end - a.end);

	const output: string[] = [];
	let cursor = 0;

	for (const span of selected) {
		if (span.start < cursor) continue;
		output.push(decoder.decode(bytes.subarray(cursor, span.start)), REDACTION_LABELS[span.category]);
		cursor = span.end;
	}

	output.push(decoder.decode(bytes.subarray(cursor)));

	return output.join("");
}
