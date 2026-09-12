import { type AgentAuthClient, AgentAuthSDKError } from "@auth/agent";
import { z } from "zod";
import { CliError } from "@/lib/json-output";

const CAPABILITY_PAGE_LIMIT = 100;

const MAX_CAPABILITY_PAGES = 100;

type CapabilityPage = {
	capabilities: Array<{ name: string }>;
	has_more: boolean;
	next_cursor?: string | null;
};

type CapabilityPreflight = {
	provider: string;
};

type CapabilityCollection = {
	availableCapabilities: string[];
	available: Set<string>;
};

type CapabilityFailureDetails = { serverUrl: string; reason: string; causeCode?: string; causeMessage?: string };

const SAFE_SDK_CAUSE_CODES = new Set([
	"client_destroyed",
	"direct_discovery_blocked",
	"discovery_failed",
	"no_directory",
	"provider_not_found",
	"provider_not_in_directory",
	"unknown_error",
]);

function safeSdkCode(error: AgentAuthSDKError): string {
	const code = z.string().safeParse(error.code).data?.trim() ?? "";

	return SAFE_SDK_CAUSE_CODES.has(code) ? code : "agent_auth_error";
}

/** Convert transport/SDK failures to fixed diagnostics without echoing server response text. */
function safeCauseMessage(cause: unknown, reason: string): string | undefined {
	if (!(cause instanceof Error)) return undefined;
	const message = cause.message.toLowerCase();

	if (
		/self[- ]signed|certificate (?:chain|verify|verification)|unable to verify|unable to get local issuer|cert_(?:has_expired|not_yet_valid|common_name_invalid)|hostname.*certificate/.test(
			message,
		)
	) {
		return "TLS certificate verification failed because the certificate chain is not trusted.";
	}

	if (cause.name === "TimeoutError" || /timed? out|timeout/.test(message)) {
		return "The Agent Auth request timed out.";
	}

	if (cause.name === "AbortError") return "The Agent Auth request was cancelled.";

	if (/enotfound|getaddrinfo|name or service not known|could not resolve/.test(message)) {
		return "The Agent Auth provider hostname could not be resolved.";
	}

	if (/econnrefused|connection refused/.test(message)) {
		return "The Agent Auth provider refused the connection.";
	}

	if (/unexpected token|invalid json|json parse/.test(message)) {
		return "The Agent Auth provider returned an invalid JSON response.";
	}

	return reason === "provider discovery failed"
		? "Agent Auth provider discovery failed."
		: "Agent Auth capability listing failed.";
}

function discoveryError(serverUrl: string, reason: string, cause?: unknown): CliError {
	const causeCode = cause instanceof AgentAuthSDKError ? safeSdkCode(cause) : undefined;
	const causeMessage = safeCauseMessage(cause, reason);
	const status = cause instanceof AgentAuthSDKError && cause.status > 0 ? cause.status : undefined;

	const details: CapabilityFailureDetails = { serverUrl, reason };

	if (causeCode) details.causeCode = causeCode;

	if (causeMessage) details.causeMessage = causeMessage;

	return new CliError(
		`Unable to validate capabilities advertised by ${serverUrl}: ${reason}`,
		"capability_discovery_failed",
		status,
		details,
	);
}

const Capability = z.object({ name: z.string().refine((name) => name.trim().length > 0) });

const CapabilityPageSchema = z.object({
	capabilities: z.array(Capability),
	has_more: z.boolean(),
	next_cursor: z.string().nullable().optional(),
});

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- SDK response boundary; the schema validates every consumed field below.
function validatePage(value: unknown, serverUrl: string): CapabilityPage {
	const parsed = CapabilityPageSchema.safeParse(value);

	if (parsed.success) return parsed.data;
	const issue = parsed.error.issues[0];
	let reason = "the capability list response is not an object";

	if (issue?.path[0] === "capabilities") {
		reason =
			issue.path.length === 1
				? "the capability list response has no capabilities array"
				: issue.code === "custom"
					? "the capability list contains an empty capability name"
					: "the capability list contains an invalid capability";
	} else if (issue?.path[0] === "has_more") reason = "the capability list response has no valid has_more flag";
	else if (issue?.path[0] === "next_cursor") reason = "the capability list response has an invalid next_cursor";
	throw discoveryError(serverUrl, reason);
}

async function discoverProvider(auth: AgentAuthClient, serverUrl: string): Promise<string> {
	try {
		return (await auth.discoverProvider(serverUrl)).issuer;
	} catch (error) {
		throw discoveryError(serverUrl, "provider discovery failed", error);
	}
}

async function listCapabilityPage(
	auth: AgentAuthClient,
	provider: string,
	cursor: string | undefined,
	serverUrl: string,
): Promise<CapabilityPage> {
	try {
		const options: Parameters<AgentAuthClient["listCapabilities"]>[0] = { provider, limit: CAPABILITY_PAGE_LIMIT };

		if (cursor) options.cursor = cursor;
		const page = await auth.listCapabilities(options);

		return validatePage(page, serverUrl);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw discoveryError(serverUrl, "capability listing failed", error);
	}
}

function collectCapabilities(page: CapabilityPage, collection: CapabilityCollection): void {
	for (const capability of page.capabilities) {
		if (collection.available.has(capability.name)) continue;
		collection.available.add(capability.name);
		collection.availableCapabilities.push(capability.name);
	}
}

function completedPreflight(
	provider: string,
	serverUrl: string,
	requestedCapabilities: readonly string[],
	collection: CapabilityCollection,
): CapabilityPreflight {
	const missingCapabilities = requestedCapabilities.filter((capability) => !collection.available.has(capability));

	if (missingCapabilities.length > 0) {
		throw new CliError(
			`${serverUrl} does not advertise the requested capabilities: ${missingCapabilities.join(", ")}.`,
			"invalid_capabilities",
			400,
			{
				serverUrl,
				requestedCapabilities: [...requestedCapabilities],
				missingCapabilities,
				availableCapabilities: collection.availableCapabilities,
			},
		);
	}

	return { provider };
}

function nextCapabilityCursor(
	page: CapabilityPage,
	cursor: string | undefined,
	seenCursors: Set<string>,
	serverUrl: string,
): string {
	const nextCursor = page.next_cursor;

	if (!nextCursor?.trim()) {
		throw discoveryError(serverUrl, "has_more is true without a next_cursor");
	}

	if (nextCursor === cursor || seenCursors.has(nextCursor)) {
		throw discoveryError(serverUrl, "the capability list repeated a pagination cursor");
	}

	seenCursors.add(nextCursor);

	return nextCursor;
}

/**
 * Discover and exhaust the provider's fresh capability listing before login
 * creates any host identity or registration state.
 */
export async function preflightLoginCapabilities(
	auth: AgentAuthClient,
	serverUrl: string,
	requestedCapabilities: readonly string[],
): Promise<CapabilityPreflight> {
	const provider = await discoverProvider(auth, serverUrl);

	const collection: CapabilityCollection = {
		availableCapabilities: [],
		available: new Set<string>(),
	};

	const seenCursors = new Set<string>();
	let cursor: string | undefined;

	for (let pageNumber = 0; pageNumber < MAX_CAPABILITY_PAGES; pageNumber += 1) {
		const page = await listCapabilityPage(auth, provider, cursor, serverUrl);
		collectCapabilities(page, collection);

		if (!page.has_more) {
			return completedPreflight(provider, serverUrl, requestedCapabilities, collection);
		}

		cursor = nextCapabilityCursor(page, cursor, seenCursors, serverUrl);
	}

	throw discoveryError(serverUrl, `the capability list exceeded ${MAX_CAPABILITY_PAGES} pages`);
}
