const DEVICE_TOKEN_LABELS: Record<string, string> = {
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

const SERVER_TOKEN_LABELS: Record<string, string> = {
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

const GRANT_CATEGORY_LABELS: Record<string, string> = {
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

const UUID_PATTERN = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const TOKEN_PATTERN = new RegExp(
	`\\[([A-Z][A-Z0-9_]*)_(\\d+)\\]|\\[redacted (email|phone|ssn|card|api key|person|address|date|url|account number|secret)\\]|\\[\\[pii:(${UUID_PATTERN})\\]\\]`,
	"g",
);

export type RedactedSegment =
	| { kind: "text"; text: string }
	| {
			kind: "token";
			label: string;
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

export type RedactedTokenSegment = Extract<RedactedSegment, { kind: "token" }>;

export type ChatRevealValue = {
	category: string;
	value: string | null;
	revoked: boolean;
};

export type ChatRevealsState = {
	status: "loading" | "ready";
	byId: Map<string, ChatRevealValue>;
	missingIds: ReadonlySet<string>;
};

export type RedactedSegmentDisplay = {
	text: string;
	tone: "value" | "placeholder";
};

export function parseRedactedSegments(text: string): RedactedSegment[] {
	const matches = [...text.matchAll(TOKEN_PATTERN)].filter((match) => {
		const deviceLabel = match[1];
		return deviceLabel === undefined || deviceLabel in DEVICE_TOKEN_LABELS;
	});
	if (matches.length === 0) return [{ kind: "text", text }];

	const entityNumbers = new Map<string, Set<string>>();
	for (const match of matches) {
		if (match[1] === undefined || match[2] === undefined) continue;
		const seen = entityNumbers.get(match[1]) ?? new Set<string>();
		seen.add(match[2]);
		entityNumbers.set(match[1], seen);
	}

	const segments: RedactedSegment[] = [];
	let cursor = 0;
	for (const match of matches) {
		const start = match.index;
		if (start > cursor) segments.push({ kind: "text", text: text.slice(cursor, start) });

		const [raw, deviceLabel, entity, serverCategory, grantId] = match;
		if (deviceLabel !== undefined && entity !== undefined) {
			const numbered = (entityNumbers.get(deviceLabel)?.size ?? 0) > 1;
			segments.push({
				kind: "token",
				label: DEVICE_TOKEN_LABELS[deviceLabel] ?? deviceLabel,
				index: numbered ? Number(entity) : null,
				origin: "device",
				raw,
			});
		} else if (serverCategory !== undefined) {
			segments.push({
				kind: "token",
				label: SERVER_TOKEN_LABELS[serverCategory] ?? serverCategory,
				index: null,
				origin: "server",
				raw,
			});
		} else if (grantId !== undefined) {
			segments.push({
				kind: "token",
				origin: "grant",
				grantId,
				raw,
			});
		}
		cursor = start + raw.length;
	}

	if (cursor < text.length) segments.push({ kind: "text", text: text.slice(cursor) });
	return segments;
}

export function redactedSegmentDisplay(
	segment: RedactedTokenSegment,
	reveals: ChatRevealsState,
): RedactedSegmentDisplay {
	if (segment.origin !== "grant") {
		return {
			text: segment.index === null ? `[${segment.label}]` : `[${segment.label} ${segment.index}]`,
			tone: "placeholder",
		};
	}

	if (reveals.status === "loading") return { text: "[Shared info]", tone: "placeholder" };

	const reveal = reveals.byId.get(segment.grantId);
	if (!reveal) {
		return {
			text: reveals.missingIds.has(segment.grantId) ? "[Revoked]" : "[Shared info]",
			tone: "placeholder",
		};
	}
	if (reveal.value !== null) return { text: reveal.value, tone: "value" };
	if (!reveal.revoked) return { text: "[Shared info]", tone: "placeholder" };

	const label = GRANT_CATEGORY_LABELS[reveal.category] ?? "Value";
	return { text: `[${label} revoked]`, tone: "placeholder" };
}

export function reconcileReportedGrantIds(
	reportedAt: ReadonlyMap<string, number>,
	byId: ReadonlyMap<string, ChatRevealValue>,
	completedFetchSeq: number,
): { missingIds: Set<string>; resolvedIds: Set<string> } {
	const missingIds = new Set<string>();
	const resolvedIds = new Set<string>();

	for (const [grantId, reportedFetchSeq] of reportedAt) {
		const reveal = byId.get(grantId);
		if (reveal && (reveal.value !== null || reveal.revoked)) {
			resolvedIds.add(grantId);
		} else if (!reveal && reportedFetchSeq < completedFetchSeq) {
			missingIds.add(grantId);
		}
	}

	return { missingIds, resolvedIds };
}
