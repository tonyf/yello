import { PII_REVEAL_ID_SOURCE } from "@yellobook/server/pii";
import { EyeOffIcon, ShieldCheckIcon } from "lucide-react";
import { Fragment, useEffect, useMemo } from "react";
import { useChatReveals } from "@/components/chats/chat-reveals-context";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * Renders chat message text with redaction tokens shown as inline chips instead of raw markers.
 *
 * Two token dialects appear in delivered content:
 * - `[EMAIL_1]` — a placeholder minted by the on-device PII filter (removed 2026-08-20); messages
 *   already appended to S2 carry these forever. The trailing number distinguishes entities
 *   ("[EMAIL_1] or [EMAIL_2]"), so it is surfaced whenever a label has more than one distinct
 *   entity in the same text.
 * - `[redacted email]` — the server-side sanitizer's marker (chat-sanitization.ts on the server).
 *
 * Only known labels become chips; an arbitrary `[SHOUTING_1]` the user typed stays plain text. Styling
 * leans on `currentColor` so chips read correctly on both the primary (own) and plain (other) bubbles.
 */

/** Friendly names for the rampart labels the guard can mint. Unknown labels are not chipped. */
const DEVICE_TOKEN_LABELS = {
	SSN: "SSN",
	CREDIT_CARD: "Card",
	IP_ADDRESS: "IP address",
	GIVEN_NAME: "First name",
	SURNAME: "Last name",
	EMAIL: "Email",
	PHONE: "Phone",
	URL: "Link",
	TAX_ID: "Tax ID",
	BANK_ACCOUNT: "Bank account",
	ROUTING_NUMBER: "Routing number",
	GOVERNMENT_ID: "Government ID",
	PASSPORT: "Passport",
	DRIVERS_LICENSE: "Driver's license",
	BUILDING_NUMBER: "Street number",
	STREET_NAME: "Street",
	SECONDARY_ADDRESS: "Unit",
	CITY: "City",
	STATE: "State",
	ZIP_CODE: "ZIP",
};

/** Friendly names for the server sanitizer's `[redacted …]` markers. */
const SERVER_TOKEN_LABELS = {
	email: "Email",
	phone: "Phone",
	ssn: "SSN",
	card: "Card",
	"api key": "API key",
	person: "Person",
	address: "Address",
	date: "Date",
	url: "URL",
	"account number": "Account number",
	secret: "Secret",
};

/** Friendly names for granted PII reveal categories. */
const GRANT_CATEGORY_LABELS = {
	email: "Email",
	phone: "Phone",
	ssn: "SSN",
	credit_card: "Card",
	api_key: "API key",
	person: "Person",
	address: "Address",
	date: "Date",
	url: "URL",
	account_number: "Account number",
	secret: "Secret",
};

const TOKEN_PATTERN = new RegExp(
	`\\[([A-Z][A-Z0-9_]*)_(\\d+)\\]|\\[redacted (email|phone|ssn|card|api key|person|address|date|url|account number|secret)\\]|\\[\\[pii:(${PII_REVEAL_ID_SOURCE})\\]\\]`,
	"g",
);

export type RedactedSegment =
	| { kind: "text"; text: string }
	| {
			kind: "token";
			label: string;
			/** Entity number, only set when the same label has 2+ distinct entities in this text. */
			index: number | null;
			origin: "device" | "server";
			raw: string;
	  }
	| {
			kind: "token";
			origin: "grant";
			grantId: string;
			label?: never;
			index?: never;
			raw: string;
	  };

/** Split message text into plain-text and redaction-token segments. Exported for tests. */
export function parseRedactedSegments(text: string): RedactedSegment[] {
	const matches = [...text.matchAll(TOKEN_PATTERN)].filter((m) => {
		const deviceLabel = m[1];

		return deviceLabel === undefined || deviceLabel in DEVICE_TOKEN_LABELS;
	});

	if (matches.length === 0) return [{ kind: "text", text }];

	// Surface entity numbers only for labels where they disambiguate (2+ distinct entities).
	const entityNumbers = new Map<string, Set<string>>();

	for (const m of matches) {
		if (m[1] === undefined || m[2] === undefined) continue;
		const seen = entityNumbers.get(m[1]) ?? new Set<string>();
		seen.add(m[2]);
		entityNumbers.set(m[1], seen);
	}

	const segments: RedactedSegment[] = [];
	let cursor = 0;

	for (const m of matches) {
		const start = m.index;

		if (start > cursor) segments.push({ kind: "text", text: text.slice(cursor, start) });
		const token = redactionToken(m, entityNumbers);

		if (token) segments.push(token);

		cursor = start + m[0].length;
	}

	if (cursor < text.length) segments.push({ kind: "text", text: text.slice(cursor) });

	return segments;
}

type RedactionTokenSegment = Extract<RedactedSegment, { kind: "token"; origin: "device" | "server" }>;

type GrantTokenSegment = Extract<RedactedSegment, { kind: "token"; origin: "grant" }>;

function RedactionChip({ segment }: { segment: RedactionTokenSegment }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="mx-px inline-flex -translate-y-px cursor-default items-center gap-1 rounded-md border border-current/20 bg-current/10 px-1.5 align-middle text-[0.72rem] leading-relaxed font-medium whitespace-nowrap">
					<EyeOffIcon aria-hidden="true" className="size-3 opacity-70" />
					{segment.label}
					{segment.index !== null && <span className="opacity-60">{segment.index}</span>}
				</span>
			</TooltipTrigger>
			<TooltipContent>
				{segment.origin === "device"
					? `${segment.label} redacted on the sender's device`
					: `${segment.label} redacted by the sharing policy`}
			</TooltipContent>
		</Tooltip>
	);
}

function SharedInfoChip() {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="mx-px inline-flex -translate-y-px cursor-default items-center gap-1 rounded-md border border-current/15 bg-current/5 px-1.5 align-middle text-[0.72rem] leading-relaxed font-medium whitespace-nowrap opacity-70">
					<ShieldCheckIcon aria-hidden="true" className="size-3 opacity-70" />
					Shared info
				</span>
			</TooltipTrigger>
			<TooltipContent>Loading shared info</TooltipContent>
		</Tooltip>
	);
}

function GrantChip({ segment }: { segment: GrantTokenSegment }) {
	const reveals = useChatReveals();
	const reveal = reveals.byId.get(segment.grantId);
	const isPendingReveal = reveal !== undefined && reveal.value === null && !reveal.revoked;

	const shouldReportUnknown =
		reveals.status === "ready" &&
		((reveal === undefined && !reveals.missingIds.has(segment.grantId)) || isPendingReveal);

	const { reportUnknownGrantId } = reveals;
	useEffect(() => {
		if (shouldReportUnknown) reportUnknownGrantId(segment.grantId);
	}, [segment.grantId, shouldReportUnknown, reportUnknownGrantId]);

	if (reveals.status === "loading") {
		return <SharedInfoChip />;
	}

	if (reveal && reveal.value !== null) {
		return (
			<Tooltip>
				<TooltipTrigger asChild>
					<span className="mx-px inline-flex -translate-y-px cursor-default items-center gap-1 rounded-md border border-current/15 bg-current/5 px-1.5 align-middle text-[0.85em] leading-relaxed font-normal whitespace-nowrap">
						<ShieldCheckIcon aria-hidden="true" className="size-3 opacity-60" />
						{reveal.value}
					</span>
				</TooltipTrigger>
				<TooltipContent>Shared with permission — the sender can revoke this</TooltipContent>
			</Tooltip>
		);
	}

	if (isPendingReveal || shouldReportUnknown) return <SharedInfoChip />;

	const label = reveal?.revoked ? `${GRANT_CATEGORY_LABELS[reveal.category] ?? "Value"} revoked` : "Revoked";

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="mx-px inline-flex -translate-y-px cursor-default items-center gap-1 rounded-md border border-current/15 bg-current/5 px-1.5 align-middle text-[0.72rem] leading-relaxed font-medium whitespace-nowrap opacity-70">
					<EyeOffIcon aria-hidden="true" className="size-3 opacity-70" />
					{label}
				</span>
			</TooltipTrigger>
			<TooltipContent>This shared value was revoked by its owner</TooltipContent>
		</Tooltip>
	);
}

function TokenChip({ segment }: { segment: Extract<RedactedSegment, { kind: "token" }> }) {
	if (segment.origin === "grant") return <GrantChip segment={segment} />;

	return <RedactionChip segment={segment} />;
}

/** Message text with redaction tokens rendered as chips. Plain text passes through untouched. */
export function RedactedText({ text }: { text: string }) {
	const segments = useMemo(() => parseRedactedSegments(text), [text]);

	if (segments.length === 1 && segments[0]?.kind === "text") return <>{text}</>;

	return (
		<>
			{segments.map((segment, i) =>
				segment.kind === "text" ? (
					// oxlint-disable-next-line react/no-array-index-key -- segments are positional and re-parsed wholesale on text change
					<Fragment key={i}>{segment.text}</Fragment>
				) : (
					// oxlint-disable-next-line react/no-array-index-key -- segments are positional and re-parsed wholesale on text change
					<TokenChip key={i} segment={segment} />
				),
			)}
		</>
	);
}

function redactionToken(
	match: RegExpMatchArray,
	entityNumbers: ReadonlyMap<string, ReadonlySet<string>>,
): RedactedSegment | null {
	const [raw, deviceLabel, entity, serverCategory, grantId] = match;

	if (deviceLabel !== undefined && entity !== undefined) {
		const numbered = (entityNumbers.get(deviceLabel)?.size ?? 0) > 1;

		return {
			kind: "token",
			label: Object.entries(DEVICE_TOKEN_LABELS).find(([key]) => key === deviceLabel)?.[1] ?? deviceLabel,
			index: numbered ? Number(entity) : null,
			origin: "device",
			raw,
		};
	} else if (serverCategory !== undefined) {
		return {
			kind: "token",
			label: Object.entries(SERVER_TOKEN_LABELS).find(([key]) => key === serverCategory)?.[1] ?? serverCategory,
			index: null,
			origin: "server",
			raw,
		};
	} else if (grantId !== undefined) {
		return {
			kind: "token",
			origin: "grant",
			grantId,
			raw,
		};
	}

	return null;
}
