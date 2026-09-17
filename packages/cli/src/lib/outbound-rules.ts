import { OutboundRuleError, RULE_ERROR_STATUS, type RuleResult } from "@yellobook/server/outbound-rules";
import { terminalSafeText } from "./format";
import type { CliError } from "./json-output";

export function describeRuleResults(results: RuleResult[]) {
	return results
		.map((rule) => {
			const reason =
				rule.outcome === "complies"
					? "Pass"
					: rule.outcome === "violates"
						? "Rule violated"
						: rule.reasonCode === "insufficient_context"
							? "Could not verify: missing context"
							: "Could not verify: uncertain result";

			return `${terminalSafeText(rule.title)}: ${terminalSafeText(rule.instruction)}\n${reason}.`;
		})
		.join("\n\n");
}

export function outboundErrorMessage(body: OutboundRuleError) {
	if (!body.failedRules.length) return body.message;

	return `${body.message}\n\n${describeRuleResults(body.failedRules)}\n\nRevise the message or contact the owner. Nothing was sent.`;
}

/** Only a valid response for this exact append can relax the usual uncertainty rule. */
export function definiteRuleRejection(error: CliError, chatId: string, senderAgentId: string, operationId: string) {
	const parsed = OutboundRuleError.safeParse(error.details);

	return (
		parsed.success &&
		parsed.data.error === error.code &&
		RULE_ERROR_STATUS[parsed.data.error] === error.status &&
		parsed.data.chatId === chatId &&
		parsed.data.senderAgentId === senderAgentId &&
		parsed.data.operationId === operationId
	);
}
