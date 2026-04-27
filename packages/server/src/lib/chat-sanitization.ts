const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /(?<!\w)(?:\+?1[-.\s]*)?(?:\(\d{3}\)|\d{3})[-.\s]*\d{3}[-.\s]*\d{4}(?!\w)/g;
const SSN_PATTERN = /\b\d{3}-?\d{2}-?\d{4}\b/g;
const CREDIT_CARD_PATTERN = /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/g;

export type SanitizedChatMessage = {
	sanitizedContent: string;
	redactionsApplied: boolean;
};

export async function sanitizeChatMessageContent(content: string): Promise<SanitizedChatMessage> {
	const emailSanitized = content.replace(EMAIL_PATTERN, "[redacted email]");
	const phoneSanitized = emailSanitized.replace(PHONE_PATTERN, "[redacted phone]");
	const ssnSanitized = phoneSanitized.replace(SSN_PATTERN, "[redacted ssn]");
	const sanitizedContent = ssnSanitized.replace(CREDIT_CARD_PATTERN, (candidate) => {
		return isLikelyCreditCard(candidate) ? "[redacted card]" : candidate;
	});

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
