import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	type ChatPolicy,
	resolvePiiShareDecision,
	type SendContext,
	type TokenAction,
} from "@server/features/chat/chat-permissions";
import { REDACTION_LABELS, sanitizeChatMessageContent } from "@server/features/chat/chat-sanitization";
import { type ContactPolicy, getConversationInstructions } from "@server/features/contacts/contact-policy";
import { encryptSecret } from "@server/infra/secret-encryption";
import { and, eq, isNull } from "drizzle-orm";

export type ConversationPolicyResult = {
	sanitizedContent: string;
	redactionsApplied: boolean;
	pendingReveals: PendingGrantReveal[];
};

type PolicyDecision = {
	allow: boolean;
	reason?: string;
};

export type PendingGrantReveal = {
	grantId: string;
	value: string;
};

const DEFAULT_POLICY_MODEL = "gpt-4.1-mini";

export async function applyOutboundConversationPolicy(
	content: string,
	options: {
		contactPolicy: ContactPolicy | null;
		chatPolicy: ChatPolicy | null;
		sendContext: SendContext;
	},
): Promise<ConversationPolicyResult> {
	// Resolve per-category modes first: this may throw PermissionRequired/PermissionDeniedError,
	// blocking the send before anything is appended.
	const { grantedSpans, redactCategories, tokenActions } = await resolvePiiShareDecision({
		content,
		chatPolicy: options.chatPolicy,
		contactPolicy: options.contactPolicy,
		sendContext: options.sendContext,
	});

	const { sanitizedContent, redactionsApplied } = await sanitizeChatMessageContent(content, redactCategories);
	const tokenActionResult = applyTokenActions(sanitizedContent, tokenActions);
	let tokenizedContent = tokenActionResult.content;

	// Longer values go first so a substring-approved value cannot corrupt a longer approved value.
	for (const span of [...grantedSpans].sort((a, b) => b.value.length - a.value.length)) {
		tokenizedContent = tokenizedContent.split(span.value).join(`[[pii:${span.grantId}]]`);
	}
	const pendingReveals = pendingRevealsForGrantedSpans(grantedSpans);

	const instructions = options.contactPolicy ? getConversationInstructions(options.contactPolicy) : null;

	if (instructions) {
		const decision = await reviewConversationInstructions({
			instructions,
			content: tokenizedContent,
		});
		if (!decision.allow) {
			throw new ConversationPolicyRejectedError(decision.reason ?? "Message violates conversation rules");
		}
	}

	return {
		sanitizedContent: tokenizedContent,
		redactionsApplied: redactionsApplied || tokenActionResult.redacted,
		pendingReveals,
	};
}

function pendingRevealsForGrantedSpans(
	grantedSpans: Array<{ grantId: string; value: string; encryptedValueMissing: boolean }>,
) {
	const seenGrantIds = new Set<string>();
	const pendingReveals: PendingGrantReveal[] = [];
	for (const span of grantedSpans) {
		if (span.encryptedValueMissing && !seenGrantIds.has(span.grantId)) {
			seenGrantIds.add(span.grantId);
			pendingReveals.push({ grantId: span.grantId, value: span.value });
		}
	}
	return pendingReveals;
}

export async function persistGrantReveals(pendingReveals: PendingGrantReveal[]) {
	for (const reveal of pendingReveals) {
		await db
			.update(schema.chatShareGrant)
			.set({ encryptedValue: await encryptSecret(reveal.value) })
			.where(
				and(
					eq(schema.chatShareGrant.id, reveal.grantId),
					isNull(schema.chatShareGrant.revokedAt),
					isNull(schema.chatShareGrant.encryptedValue),
				),
			);
	}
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

function applyTokenActions(content: string, actions: TokenAction[]): { content: string; redacted: boolean } {
	let nextContent = content;
	let redacted = false;

	for (const action of actions) {
		const token = `[[pii:${action.grantId}]]`;
		if (action.action === "escape") {
			nextContent = nextContent.split(token).join(`[pii:${action.grantId}]`);
		} else if (action.category) {
			redacted = true;
			nextContent = nextContent.split(token).join(REDACTION_LABELS[action.category]);
		}
	}

	return { content: nextContent, redacted };
}
