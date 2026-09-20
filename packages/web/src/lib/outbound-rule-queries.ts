import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	OutboundRejections,
	OutboundRuleSet,
	RuleEvaluation,
	type SetOutboundRules,
	type EvaluateOutboundRules,
} from "@yellobook/server/outbound-rules";
import type { z } from "zod";
import { api, parseApiResponse } from "./api-client";
import { viewerPii } from "./privacy/viewer";
import { isPermissionAccessError } from "./queries";

export type RuleDirection = { chatId: string; senderAgentId: string; viewerId: string };

export const ruleKeys = {
	all: () => ["outbound-rules"] as const,
	saved: (chatId: string) => [...ruleKeys.all(), chatId] as const,
	history: (chatId: string) => ["outbound-rejections", chatId] as const,
	direction: (direction: RuleDirection) =>
		[...ruleKeys.saved(direction.chatId), direction.senderAgentId, direction.viewerId] as const,
	draft: (direction: RuleDirection) =>
		["outbound-rule-draft", direction.chatId, direction.senderAgentId, direction.viewerId] as const,
};

const endpoint = api.chats[":chatId"]["outbound-rules"][":senderAgentId"];

export function useOutboundRules(direction: RuleDirection) {
	return useQuery({
		queryKey: ruleKeys.direction(direction),
		queryFn: async ({ signal }) =>
			OutboundRuleSet.parse(await parseApiResponse(endpoint.$get({ param: direction }, { init: { signal } }))),
		retry: (count, error) => !isPermissionAccessError(error) && count < 2,
		refetchInterval: (query) => (isPermissionAccessError(query.state.error) ? false : 60_000),
	});
}

export function useSaveOutboundRules(direction: RuleDirection) {
	const qc = useQueryClient();

	return useMutation({
		mutationFn: async (json: z.infer<typeof SetOutboundRules>) =>
			OutboundRuleSet.parse(await parseApiResponse(endpoint.$put({ param: direction, json }))),
		onSuccess: (data) => {
			qc.setQueryData(ruleKeys.direction(direction), data);
		},
		onError: () => {
			void qc.invalidateQueries({ queryKey: ruleKeys.direction(direction) });
		},
	});
}

export function useTestOutboundRules(direction: RuleDirection) {
	return useMutation({
		mutationFn: async (input: Omit<z.infer<typeof EvaluateOutboundRules>, "pii">) => {
			const content = input.content.trim();
			const pii = await viewerPii.detect(content, direction.viewerId);

			return RuleEvaluation.parse(
				await parseApiResponse(endpoint.evaluate.$post({ param: direction, json: { ...input, content, pii } })),
			);
		},
	});
}

export function useOutboundRejections(direction: RuleDirection) {
	return useInfiniteQuery({
		queryKey: [...ruleKeys.history(direction.chatId), direction.senderAgentId, direction.viewerId],
		// SAFETY: Widen the initial absent cursor to include subsequent string cursors returned by the API.
		initialPageParam: undefined as string | undefined,
		queryFn: async ({ signal, pageParam }) =>
			OutboundRejections.parse(
				await parseApiResponse(
					endpoint.rejections.$get({ param: direction, query: { cursor: pageParam } }, { init: { signal } }),
				),
			),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
		retry: (count, error) => !isPermissionAccessError(error) && count < 2,
		refetchInterval: (query) => (isPermissionAccessError(query.state.error) ? false : 60_000),
	});
}
