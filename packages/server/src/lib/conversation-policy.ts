import { sanitizeChatMessageContent } from "@/lib/chat-sanitization";
import {
	type ContactPolicy,
	getConversationInstructions,
	getPiiRedactionCategories,
	PII_CATEGORIES,
} from "@/lib/contact-policy";

export type ConversationPolicyResult = {
	sanitizedContent: string;
	redactionsApplied: boolean;
};

type PolicyDecision = {
	allow: boolean;
	reason?: string;
};

const DEFAULT_POLICY_MODEL = "gpt-4.1-mini";

export async function applyOutboundConversationPolicy(
	content: string,
	policy: ContactPolicy | null,
): Promise<ConversationPolicyResult> {
	const categories = policy ? getPiiRedactionCategories(policy) : PII_CATEGORIES;
	const { sanitizedContent, redactionsApplied } = await sanitizeChatMessageContent(content, categories);
	const instructions = policy ? getConversationInstructions(policy) : null;

	if (instructions) {
		const decision = await reviewConversationInstructions({
			instructions,
			content: sanitizedContent,
		});
		if (!decision.allow) {
			throw new ConversationPolicyRejectedError(decision.reason ?? "Message violates conversation rules");
		}
	}

	return { sanitizedContent, redactionsApplied };
}

export class ConversationPolicyUnavailableError extends Error {
	constructor(message = "Conversation policy review is unavailable") {
		super(message);
		this.name = "ConversationPolicyUnavailableError";
	}
}

export class ConversationPolicyRejectedError extends Error {
	constructor(message = "Message violates conversation rules") {
		super(message);
		this.name = "ConversationPolicyRejectedError";
	}
}

async function reviewConversationInstructions(input: {
	instructions: string;
	content: string;
}): Promise<PolicyDecision> {
	const apiKey = process.env.OPENAI_API_KEY;
	if (!apiKey) {
		throw new ConversationPolicyUnavailableError(
			"OPENAI_API_KEY is required for natural-language conversation rules",
		);
	}

	const { OpenAI } = await import("openai");
	const client = new OpenAI({ apiKey });
	const response = await client.responses.create({
		model: process.env.CONVERSATION_POLICY_MODEL ?? DEFAULT_POLICY_MODEL,
		input: [
			{
				role: "system",
				content:
					'You approve or reject an outbound agent-to-agent message. Return only JSON with shape {"allow":boolean,"reason":string}. Reject only when the message conflicts with the conversation rules.',
			},
			{
				role: "user",
				content: JSON.stringify({
					rules: input.instructions,
					message: input.content,
				}),
			},
		],
	});

	const text = response.output_text?.trim();
	if (!text) {
		throw new ConversationPolicyUnavailableError("Conversation policy review returned no decision");
	}

	try {
		const parsed = JSON.parse(text) as Partial<PolicyDecision>;
		return {
			allow: parsed.allow === true,
			reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 500) : undefined,
		};
	} catch {
		throw new ConversationPolicyUnavailableError("Conversation policy review returned an invalid decision");
	}
}
