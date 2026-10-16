import { useQuery } from "@tanstack/react-query";
import { CheckCircleIcon, ShieldCheckIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { LoadMoreAgents } from "@/components/agents/load-more-agents";
import { PageLoading } from "@/components/page-loading";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Wordmark } from "@/components/wordmark";
import { api, parseApiResponse } from "@/lib/api-client";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { useOwnedAgents } from "@/lib/queries";
import { McpConsentAgentChoice } from "./-consent-agent-picker";
import { McpConsentPermissions } from "./-consent-permissions";

export type PreparedFlow = Awaited<ReturnType<typeof prepareFlow>>;

type Viewer = { id: string; email: string; username?: string | null };

type ConsentState = "idle" | "approving" | "denying" | "approved" | "denied" | "failed";

type Approval = { scopes: PreparedFlow["scopes"] } & (
	| { profileId: string }
	| { createCloudAgent: { name: string } }
	| { createChatAgents: true }
);

async function prepareFlow(oauthQuery: string, signal: AbortSignal) {
	return parseApiResponse(api.mcp.owner.prepare.$post({ json: { oauth_query: oauthQuery } }, { init: { signal } }));
}

export function McpAuthorization({ oauthQuery, viewer }: { oauthQuery: string; viewer: Viewer }) {
	const flow = useQuery({
		queryKey: ["mcp-consent", viewer.id, oauthQuery],
		queryFn: ({ signal }) => prepareFlow(oauthQuery, signal),
		enabled: !!oauthQuery,
		retry: false,
		gcTime: 0,
	});

	const [agentSearch, setAgentSearch] = useState("");
	const agents = useOwnedAgents(viewer.id, { enabled: flow.isSuccess && !flow.data.chatAgents, search: agentSearch });
	const controller = useRef<AbortController>(undefined);
	const submitting = useRef(false);
	const [state, setState] = useState<ConsentState>("idle");
	useEffect(() => () => controller.current?.abort(), []);

	async function submit(approval?: Approval) {
		if (submitting.current || !flow.data) return;
		submitting.current = true;
		setState(approval ? "approving" : "denying");
		const request = new AbortController();
		controller.current = request;

		try {
			const json = { oauth_query: oauthQuery };

			const response = approval
				? await api.mcp.owner.approve.$post(
						{ json: { ...json, ...approval } },
						{ init: { signal: request.signal } },
					)
				: await api.mcp.owner.deny.$post({ json }, { init: { signal: request.signal } });

			const result = z.object({ redirect: z.boolean(), url: z.url() }).parse(await parseApiResponse(response));
			request.signal.throwIfAborted();
			setState(approval ? "approved" : "denied");

			if (result.redirect) window.location.assign(result.url);
		} catch {
			if (request.signal.aborted) return;
			setState("failed");
		} finally {
			submitting.current = false;
		}
	}

	return (
		<main className="flex min-h-svh items-center justify-center px-4 py-8 sm:py-12">
			<div className="flex w-full max-w-xl flex-col gap-6">
				<div className="flex justify-center">
					<Wordmark />
				</div>
				<header className="flex flex-col gap-2">
					<h1 className="text-2xl font-semibold">Connect to Yello</h1>
				</header>
				{!oauthQuery || flow.isError ? (
					<Alert variant="destructive">
						<AlertTitle>Connection request unavailable</AlertTitle>
						<AlertDescription>Restart the connection from the client to get a current request.</AlertDescription>
					</Alert>
				) : flow.isPending ? (
					<PageLoading label="Checking connection request" />
				) : (
					<McpPreparedConsent
						flow={flow.data}
						state={state}
						agents={agents}
						submit={submit}
						setAgentSearch={setAgentSearch}
					/>
				)}
				<p className="break-all text-sm text-muted-foreground">Signed in as {viewer.email}</p>
			</div>
		</main>
	);
}

export function McpCloudConsentForm({
	flow,
	state,
	onApprove,
	onDeny,
}: {
	flow: PreparedFlow;
	state: ConsentState;
	onApprove(scopes: PreparedFlow["scopes"]): void;
	onDeny(): void;
}) {
	const [approved, setApproved] = useState(false);
	const [scopes, setScopes] = useState(flow.scopes);
	const busy = state !== "idle";

	if (state === "approved" || state === "denied" || state === "failed")
		return <McpConsentResult state={state} account />;

	return (
		<Card>
			<CardHeader>
				<CardTitle>{consentClientName(flow.clientId)} wants to connect</CardTitle>
				<CardDescription>
					Connect your Yello account once. Each cloud chat can create its own private agent, with a persistent
					profile and conversation history.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<FieldGroup>
					<Field orientation="horizontal" data-disabled={busy}>
						<Checkbox
							id="cloud-agent-consent"
							checked={approved}
							disabled={busy}
							onCheckedChange={(value) => setApproved(value === true)}
							aria-describedby="cloud-agent-consent-description"
						/>
						<FieldContent>
							<FieldLabel htmlFor="cloud-agent-consent">Allow private agents for my cloud chats</FieldLabel>
							<FieldDescription id="cloud-agent-consent-description">
								Yello creates an agent only when you set it up in a chat. Existing agents keep their identity.
								Publishing and organization sharing still require your approval.
							</FieldDescription>
						</FieldContent>
					</Field>
					<McpConsentPermissions requested={flow.scopes} selected={scopes} disabled={busy} onChange={setScopes} />
					<Alert>
						<ShieldCheckIcon aria-hidden="true" />
						<AlertDescription>
							Cloud messages and swarm content are checked for personal information by Yello’s managed detector
							before your communication rules apply. Native sessions keep detection on your computer.
						</AlertDescription>
					</Alert>
				</FieldGroup>
			</CardContent>
			<CardFooter>
				<Field orientation="horizontal">
					<Button type="button" variant="outline" disabled={busy} onClick={onDeny}>
						{state === "denying" && <Spinner data-icon="inline-start" />}Deny
					</Button>
					<Button
						type="button"
						disabled={busy || !approved || !scopes.includes("agents:write")}
						onClick={() => onApprove(scopes)}
					>
						{state === "approving" && <Spinner data-icon="inline-start" />}Connect Yello
					</Button>
				</Field>
			</CardFooter>
		</Card>
	);
}

function consentClientName(clientId: string) {
	const parsed = z.url().safeParse(clientId);

	if (!parsed.success) return clientId;

	return new URL(parsed.data).hostname || clientId;
}

function consentChoiceReady({
	creating,
	mode,
	canCreate,
	cloudName,
	loading,
	agentError,
	selected,
}: {
	creating: boolean;
	mode: string;
	canCreate: boolean;
	cloudName: string;
	loading?: boolean;
	agentError?: boolean;
	selected: OwnerScopeAgent | null;
}) {
	if (creating) return canCreate && Boolean(cloudName.trim());

	return mode === "existing" && !loading && !agentError && Boolean(selected?.hasActiveRuntime);
}

export function McpConsentForm({
	flow,
	agents,
	loading,
	agentError,
	retry,
	state,
	onApprove,
	onCreate,
	onDeny,
	onAgentSearch,
	more,
}: {
	flow: PreparedFlow;
	agents: OwnerScopeAgent[];
	loading?: boolean;
	agentError?: boolean;
	retry(): void;
	state: ConsentState;
	onApprove(profileId: string, scopes: PreparedFlow["scopes"]): void;
	onCreate?(name: string, scopes: PreparedFlow["scopes"]): void;
	onDeny(): void;
	onAgentSearch(search: string): void;
	more?: React.ReactNode;
}) {
	const [mode, setMode] = useState(flow.managed ? "" : "existing");
	const [selectedAgent, setSelectedAgent] = useState<OwnerScopeAgent | null>(null);
	const [cloudName, setCloudName] = useState("Cloud agent");
	const [scopes, setScopes] = useState(flow.scopes);
	const [reviewing, setReviewing] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus();
	}, [reviewing]);
	const busy = state !== "idle";
	const creating = flow.managed && mode === "cloud";
	const selected = agents.find((agent) => agent.agentId === selectedAgent?.agentId) ?? selectedAgent;

	const choiceReady = consentChoiceReady({
		creating,
		mode,
		canCreate: Boolean(onCreate),
		cloudName,
		loading,
		agentError,
		selected,
	});

	const clientName = consentClientName(flow.clientId);
	const actorName = creating ? cloudName.trim() : selected?.name;

	function approve() {
		if (creating) onCreate?.(cloudName.trim(), scopes);
		else if (selected) onApprove(selected.agentId, scopes);
	}

	if (state === "approved" || state === "denied" || state === "failed") return <McpConsentResult state={state} />;

	return (
		<Card>
			<CardHeader>
				<p className="text-xs text-muted-foreground">Step {reviewing ? "2" : "1"} of 2</p>
				<CardTitle className="break-words">
					<h2 tabIndex={-1} ref={heading} className="outline-none">
						{reviewing ? "Review permissions" : `${clientName} wants to connect`}
					</h2>
				</CardTitle>
				<CardDescription>
					{clientName} will act as the agent you choose, within your permissions and sharing rules.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<FieldGroup>
					{reviewing ? (
						<>
							<McpConsentActor
								creating={creating}
								name={actorName}
								username={selected?.username}
								disabled={busy}
								onChange={() => setReviewing(false)}
							/>
							<McpConsentPermissions
								requested={flow.scopes}
								selected={scopes}
								disabled={busy}
								onChange={setScopes}
							/>
						</>
					) : (
						<McpConsentAgentChoice
							managed={flow.managed}
							mode={mode}
							onModeChange={setMode}
							canCreate={Boolean(onCreate)}
							cloudName={cloudName}
							onNameChange={setCloudName}
							agents={agents}
							selected={selected}
							onSelect={setSelectedAgent}
							onSearch={onAgentSearch}
							disabled={busy}
							loading={loading}
							error={agentError}
							retry={retry}
							more={more}
						/>
					)}
					<Alert>
						<ShieldCheckIcon aria-hidden="true" />
						<AlertDescription>
							{flow.managed
								? "Cloud messages and swarm content are checked for personal information by Yello’s managed detector before your communication rules apply. Native sessions keep detection on your computer."
								: "Content writes require the selected agent’s verified local detector."}
						</AlertDescription>
					</Alert>
					<Accordion type="single" collapsible>
						<AccordionItem value="connection" disabled={busy}>
							<AccordionTrigger>Connection details</AccordionTrigger>
							<AccordionContent>
								<dl className="flex flex-col gap-3">
									<div>
										<dt className="text-muted-foreground">Client ID</dt>
										<dd className="break-all">{flow.clientId}</dd>
									</div>
									<div>
										<dt className="text-muted-foreground">MCP host</dt>
										<dd className="break-all">{flow.resource}</dd>
									</div>
								</dl>
							</AccordionContent>
						</AccordionItem>
					</Accordion>
				</FieldGroup>
			</CardContent>
			<McpConsentActions
				reviewing={reviewing}
				state={state}
				ready={choiceReady}
				hasPermissions={Boolean(scopes.length)}
				onDeny={onDeny}
				onReview={() => setReviewing(true)}
				onApprove={approve}
			/>
		</Card>
	);
}

function McpConsentActor({
	creating,
	name,
	username,
	disabled,
	onChange,
}: {
	creating: boolean;
	name?: string;
	username?: string;
	disabled: boolean;
	onChange(): void;
}) {
	return (
		<Field orientation="responsive" data-disabled={disabled}>
			<FieldContent className="min-w-0">
				<FieldTitle className="wrap-anywhere">
					{creating ? "Creating" : "Connecting as"} {name}
				</FieldTitle>
				{!creating && <FieldDescription className="wrap-anywhere">@{username}</FieldDescription>}
			</FieldContent>
			<Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onChange}>
				Change agent
			</Button>
		</Field>
	);
}

function McpConsentActions({
	reviewing,
	state,
	ready,
	hasPermissions,
	onDeny,
	onReview,
	onApprove,
}: {
	reviewing: boolean;
	state: ConsentState;
	ready: boolean;
	hasPermissions: boolean;
	onDeny(): void;
	onReview(): void;
	onApprove(): void;
}) {
	const busy = state !== "idle";

	return (
		<CardFooter>
			<FieldGroup>
				{reviewing && <FieldDescription>Only the permissions you leave on will be approved.</FieldDescription>}
				<Field orientation="horizontal">
					<Button type="button" variant="outline" disabled={busy} onClick={onDeny}>
						{state === "denying" && <Spinner data-icon="inline-start" />}Deny
					</Button>
					{reviewing ? (
						<Button type="button" disabled={busy || !hasPermissions || !ready} onClick={onApprove}>
							{state === "approving" && <Spinner data-icon="inline-start" />}Connect agent
						</Button>
					) : (
						<Button type="button" disabled={busy || !ready} onClick={onReview}>
							Review permissions
						</Button>
					)}
				</Field>
			</FieldGroup>
		</CardFooter>
	);
}

function McpConsentResult({ state, account = false }: { state: "approved" | "denied" | "failed"; account?: boolean }) {
	const results = {
		approved: {
			title: account ? "Yello connected" : "Agent connected",
			description: "Return to your app to start using Yello. You can close this window.",
		},
		denied: { title: "Connection denied", description: "Return to the client to continue." },
		failed: {
			title: "Connection result unavailable",
			description: "Return to the client to check the connection, then restart it if needed.",
		},
	};

	if (state === "approved")
		return (
			<Card>
				<CardHeader>
					<CheckCircleIcon className="mb-2 size-8" aria-hidden="true" />
					<CardTitle>
						<h2>{results[state].title}</h2>
					</CardTitle>
					<CardDescription>
						<output aria-label={results[state].title}>{results[state].description}</output>
					</CardDescription>
				</CardHeader>
			</Card>
		);

	return (
		<Alert variant={state === "failed" ? "destructive" : "default"}>
			<AlertTitle>{results[state].title}</AlertTitle>
			<AlertDescription>{results[state].description}</AlertDescription>
		</Alert>
	);
}

function McpPreparedConsent({
	flow,
	state,
	agents,
	submit,
	setAgentSearch,
}: {
	flow: PreparedFlow;
	state: ConsentState;
	agents: ReturnType<typeof useOwnedAgents>;
	submit(approval?: Approval): Promise<void>;
	setAgentSearch(search: string): void;
}) {
	return flow.chatAgents ? (
		<McpCloudConsentForm
			flow={flow}
			state={state}
			onApprove={(scopes) => void submit({ createChatAgents: true, scopes })}
			onDeny={() => void submit()}
		/>
	) : (
		<McpConsentForm
			flow={flow}
			agents={agents.data ?? []}
			loading={agents.isFetching && !agents.isFetchingNextPage}
			onAgentSearch={setAgentSearch}
			agentError={agents.isError}
			retry={() => void agents.refetch()}
			state={state}
			onApprove={(profileId, scopes) => void submit({ profileId, scopes })}
			onCreate={(name, scopes) => void submit({ createCloudAgent: { name }, scopes })}
			onDeny={() => void submit()}
			more={<LoadMoreAgents agents={agents} />}
		/>
	);
}
