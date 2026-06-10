import { PII_CATEGORIES, type PiiCategory } from "@/lib/contact-policy";

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /(?<!\w)(?:\+?1[-.\s]*)?(?:\(\d{3}\)|\d{3})[-.\s]*\d{3}[-.\s]*\d{4}(?!\w)/g;
const SSN_PATTERN = /\b\d{3}-?\d{2}-?\d{4}\b/g;
const CREDIT_CARD_PATTERN = /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/g;
const API_KEY_PATTERN = /\b(?:sk-[A-Za-z0-9_-]{16,}|yl_[A-Za-z0-9_-]{16,}|yle_[A-Za-z0-9_-]{16,})\b/g;

export type SanitizedChatMessage = {
	sanitizedContent: string;
	redactionsApplied: boolean;
};

export async function sanitizeChatMessageContent(
	content: string,
	categories: readonly PiiCategory[] = PII_CATEGORIES,
): Promise<SanitizedChatMessage> {
	const categorySet = new Set(categories);
	let sanitizedContent = content;

	if (categorySet.has("email")) {
		sanitizedContent = sanitizedContent.replace(EMAIL_PATTERN, "[redacted email]");
	}
	if (categorySet.has("phone")) {
		sanitizedContent = sanitizedContent.replace(PHONE_PATTERN, "[redacted phone]");
	}
	if (categorySet.has("ssn")) {
		sanitizedContent = sanitizedContent.replace(SSN_PATTERN, "[redacted ssn]");
	}
	if (categorySet.has("credit_card")) {
		sanitizedContent = sanitizedContent.replace(CREDIT_CARD_PATTERN, (candidate) => {
			return isLikelyCreditCard(candidate) ? "[redacted card]" : candidate;
		});
	}
	if (categorySet.has("api_key")) {
		sanitizedContent = sanitizedContent.replace(API_KEY_PATTERN, "[redacted api key]");
	}

	return {
		sanitizedContent,
		redactionsApplied: sanitizedContent !== content,
	};
}

function isLikelyCreditCard(candidate: string) {
	const digits = candidate.replace(/\D/g, "");
	if (digits.length < 13 || digits.length > 19) return false;

	// Luhn validation keeps long numeric IDs from being redacted as payment cards.
	let sum = 0;
	let shouldDouble = false;

	for (let index = digits.length - 1; index >= 0; index -= 1) {
		const digit = Number.parseInt(digits[index] ?? "", 10);
		if (!Number.isInteger(digit)) return false;

		let next = digit;
		if (shouldDouble) {
			next *= 2;
			if (next > 9) next -= 9;
		}

		sum += next;
		shouldDouble = !shouldDouble;
	}

	return sum % 10 === 0;
}
