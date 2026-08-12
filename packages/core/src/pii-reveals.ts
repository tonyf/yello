import type { ChatGrant } from "./api";

/** The slice of a chat grant the token resolver reads. */
export type PiiReveal = Pick<ChatGrant, "id" | "category" | "value" | "revokedAt">;

export const PII_REVEAL_TOKEN_PATTERN =
	/\[\[pii:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]\]/g;

export const PII_CATEGORY_LABELS: Record<string, string> = {
	email: "email",
	phone: "phone",
	ssn: "SSN",
	credit_card: "card",
	api_key: "API key",
	person: "person",
	address: "address",
	date: "date",
	url: "URL",
	account_number: "account number",
	secret: "secret",
};

export type PiiRevealDecorators = {
	value?: (text: string) => string;
	placeholder?: (text: string) => string;
};

export function containsPiiRevealTokens(content: string): boolean {
	if (!content.includes("[[pii:")) return false;
	PII_REVEAL_TOKEN_PATTERN.lastIndex = 0;
	const containsToken = PII_REVEAL_TOKEN_PATTERN.test(content);
	PII_REVEAL_TOKEN_PATTERN.lastIndex = 0;
	return containsToken;
}

export function resolvePiiRevealTokens(
	content: string,
	byId: Map<string, PiiReveal> | null | undefined,
	decorate: PiiRevealDecorators = {},
) {
	if (!content.includes("[[pii:")) return content;

	const value = decorate.value ?? ((text: string) => text);
	const placeholder = decorate.placeholder ?? ((text: string) => text);
	PII_REVEAL_TOKEN_PATTERN.lastIndex = 0;
	const resolved = content.replace(PII_REVEAL_TOKEN_PATTERN, (_token, id: string) => {
		if (!byId) return placeholder("[shared value]");

		const reveal = byId.get(id);
		if (!reveal) return placeholder("[shared value revoked]");
		if (reveal.value !== null && reveal.revokedAt === null) return value(reveal.value);

		const label = PII_CATEGORY_LABELS[reveal.category] ?? "value";
		if (reveal.revokedAt === null) return placeholder(`[shared ${label}]`);
		return placeholder(`[${label} revoked]`);
	});
	PII_REVEAL_TOKEN_PATTERN.lastIndex = 0;
	return resolved;
}

export function createPiiRevealResolver(fetchReveals: () => Promise<PiiReveal[]>, decorate: PiiRevealDecorators = {}) {
	let byId: Map<string, PiiReveal> | undefined;
	let fetchPromise: Promise<Map<string, PiiReveal>> | null = null;
	const missingAfterRefetch = new Set<string>();
	const pendingAfterRefetch = new Set<string>();
	const fetchFailedForIds = new Set<string>();

	async function refresh(failedIds: Iterable<string>) {
		if (!fetchPromise) {
			fetchPromise = fetchReveals()
				.then((reveals) => {
					const nextById = new Map(reveals.map((reveal) => [reveal.id, reveal]));
					byId = nextById;
					return nextById;
				})
				.finally(() => {
					fetchPromise = null;
				});
		}

		try {
			return await fetchPromise;
		} catch {
			for (const id of failedIds) {
				fetchFailedForIds.add(id);
			}
			return undefined;
		}
	}

	return {
		async resolve(content: string) {
			const tokenIds = getTokenIds(content);
			if (tokenIds.length === 0) return content;

			let revealMap = byId;
			if (!revealMap) {
				const hasNewTokenId = tokenIds.some((id) => !fetchFailedForIds.has(id));
				if (!hasNewTokenId) return resolvePiiRevealTokens(content, undefined, decorate);

				revealMap = await refresh(tokenIds);
				if (!revealMap) return resolvePiiRevealTokens(content, undefined, decorate);
				for (const id of tokenIds) {
					fetchFailedForIds.delete(id);
				}
			}

			const currentMap = revealMap;
			const idsNeedingRefetch = tokenIds.filter((id) => {
				if (fetchFailedForIds.has(id)) return false;
				const reveal = currentMap.get(id);
				if (!reveal) return !missingAfterRefetch.has(id);
				return reveal.value === null && reveal.revokedAt === null && !pendingAfterRefetch.has(id);
			});
			if (idsNeedingRefetch.length > 0) {
				const refreshedMap = await refresh(idsNeedingRefetch);
				if (!refreshedMap) return resolvePiiRevealTokens(content, undefined, decorate);

				revealMap = refreshedMap;
				for (const id of tokenIds) {
					fetchFailedForIds.delete(id);
					if (!idsNeedingRefetch.includes(id)) continue;

					const reveal = revealMap.get(id);
					if (!reveal) {
						missingAfterRefetch.add(id);
					} else if (reveal.value === null && reveal.revokedAt === null) {
						pendingAfterRefetch.add(id);
					}
				}
			}

			if (tokenIds.some((id) => fetchFailedForIds.has(id))) {
				return resolvePiiRevealTokens(content, undefined, decorate);
			}

			return resolvePiiRevealTokens(content, revealMap, decorate);
		},
	};
}

function getTokenIds(content: string) {
	if (!content.includes("[[pii:")) return [];

	const ids: string[] = [];
	PII_REVEAL_TOKEN_PATTERN.lastIndex = 0;
	let match = PII_REVEAL_TOKEN_PATTERN.exec(content);
	while (match) {
		const id = match[1];
		if (id && !ids.includes(id)) {
			ids.push(id);
		}
		match = PII_REVEAL_TOKEN_PATTERN.exec(content);
	}
	PII_REVEAL_TOKEN_PATTERN.lastIndex = 0;
	return ids;
}
