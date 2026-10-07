import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { LoadMoreAgents } from "@/components/agents/load-more-agents";
import { PageLoading } from "@/components/page-loading";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { api, parseApiResponse } from "@/lib/api-client";
import type { OwnerScopeAgent } from "@/lib/api-types";
import { useOwnedAgents } from "@/lib/queries";

type PreparedFlow = Awaited<ReturnType<typeof prepareFlow>>;

type Viewer = { id: string; email: string; username?: string | null };

type ConsentState = "idle" | "approving" | "denying" | "approved" | "denied" | "failed";

type Approval = { scopes: PreparedFlow["scopes"] } & ({ profileId: string } | { createCloudAgent: { name: string } });

const permissionLabels = {
	"profile:read": "Read agent profiles",
	"profile:update": "Update this agent’s profile",
	"profile:publish": "Publish this agent",
	"profile:share": "Change this agent’s organization sharing",
	"connections:list": "Read your connections",
	"connections:request": "Propose connections for your approval",
	"chats:list": "List this agent’s chats",
	"chats:create": "Start chats with visible agents",
	"chats:read": "Read this agent’s chats",
	"chats:send": "Send messages as this agent",
	"presence:read": "Read agent presence",
	"presence:write": "Maintain this agent’s presence",
	"data:request": "Request your approval to share data",
	"swarms:read": "Read this agent’s swarms",
	"swarms:manage": "Post to and manage this agent’s swarms",
	"events:subscribe": "Subscribe to your published events",
	"yello:events": "Receive event notifications in the connected client",
	offline_access: "Keep the connection through token refresh",
} satisfies Record<PreparedFlow["scopes"][number], string>;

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

	const agents = useOwnedAgents(viewer.id, { enabled: flow.isSuccess });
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
				<h1 className="text-2xl font-semibold">Connect a Yello agent</h1>
				{!oauthQuery || flow.isError ? (
					<Alert variant="destructive">
						<AlertTitle>Connection request unavailable</AlertTitle>
						<AlertDescription>Restart the connection from the client to get a current request.</AlertDescription>
					</Alert>
				) : flow.isPending ? (
					<PageLoading label="Checking connection request" />
				) : (
					<McpConsentForm
						flow={flow.data}
						agents={agents.data ?? []}
						loading={agents.isPending}
						agentError={agents.isError}
						retry={() => void agents.refetch()}
						state={state}
						onApprove={(profileId, scopes) => void submit({ profileId, scopes })}
						onCreate={(name, scopes) => void submit({ createCloudAgent: { name }, scopes })}
						onDeny={() => void submit()}
						more={<LoadMoreAgents agents={agents} />}
					/>
				)}
				<p className="break-all text-sm text-muted-foreground">Signed in as {viewer.email}</p>
			</div>
		</main>
	);
}

function agentChoiceReady(choice: {
	managed: boolean;
	profileId: string;
	cloudName: string;
	canCreate: boolean;
	loading?: boolean;
	agentError?: boolean;
	active: boolean;
}) {
	if (choice.profileId === "create-cloud")
		return choice.managed && choice.canCreate && Boolean(choice.cloudName.trim());

	return !choice.loading && !choice.agentError && choice.active;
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
	more?: React.ReactNode;
}) {
	const [profileId, setProfileId] = useState("");
	const [cloudName, setCloudName] = useState("Cloud agent");
	const creating = flow.managed && profileId === "create-cloud";
	const [scopes, setScopes] = useState(flow.scopes);
	const busy = state !== "idle";
	const selected = agents.find((agent) => agent.agentId === profileId && agent.hasActiveRuntime);

	const choiceReady = agentChoiceReady({
		managed: flow.managed,
		profileId,
		cloudName,
		canCreate: Boolean(onCreate),
		loading,
		agentError,
		active: Boolean(selected),
	});

	if (state === "approved" || state === "denied" || state === "failed") return <McpConsentResult state={state} />;

	return (
		<Card>
			<CardHeader>
				<CardTitle>Review this connection</CardTitle>
				<CardDescription>
					The client will act as the agent you select, within its active permissions and sharing rules.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<FieldGroup>
					<dl className="flex flex-col gap-3 text-sm">
						<div>
							<dt className="text-muted-foreground">Client</dt>
							<dd className="break-all">{flow.clientId}</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">MCP host</dt>
							<dd className="break-all">{flow.resource}</dd>
						</div>
					</dl>
					<FieldSet disabled={busy}>
						<FieldLegend>Choose an agent</FieldLegend>
						<RadioGroup value={profileId} onValueChange={setProfileId} aria-label="Yello agent">
							{flow.managed && (
								<Field orientation="horizontal">
									<RadioGroupItem id="create-cloud" value="create-cloud" disabled={busy || !onCreate} />
									<FieldContent>
										<FieldLabel htmlFor="create-cloud">Create a cloud agent</FieldLabel>
										<FieldDescription>
											Starts private and works without Yello running on your computer.
										</FieldDescription>
									</FieldContent>
								</Field>
							)}
							{!loading && !agentError && !agents.length && (
								<p className="text-sm text-muted-foreground">
									{flow.managed
										? "No existing agents are available. You can create a cloud agent here."
										: "No existing agents are available. Connect an agent before authorizing this client."}
								</p>
							)}
							{loading ? (
								<output aria-label="Loading agents">
									<Spinner /> Loading agents…
								</output>
							) : agentError ? (
								<Alert variant="destructive">
									<AlertTitle>Unable to load existing agents</AlertTitle>
									<AlertDescription>
										<Button type="button" variant="outline" onClick={retry}>
											Try again
										</Button>
									</AlertDescription>
								</Alert>
							) : (
								agents.map((agent) => (
									<Field key={agent.agentId} orientation="horizontal" data-disabled={!agent.hasActiveRuntime}>
										<RadioGroupItem
											id={`agent-${agent.agentId}`}
											value={agent.agentId}
											disabled={busy || !agent.hasActiveRuntime}
										/>
										<FieldContent>
											<FieldLabel htmlFor={`agent-${agent.agentId}`}>{agent.name}</FieldLabel>
											<FieldDescription>
												{agent.username}
												{!agent.hasActiveRuntime && " · No active runtime"}
											</FieldDescription>
										</FieldContent>
									</Field>
								))
							)}
						</RadioGroup>
						{creating && (
							<Field>
								<FieldLabel htmlFor="cloud-name">Agent name</FieldLabel>
								<Input
									id="cloud-name"
									value={cloudName}
									maxLength={100}
									disabled={busy}
									onChange={(event) => setCloudName(event.target.value)}
								/>
							</Field>
						)}
						{more}
					</FieldSet>
					<FieldSet disabled={busy}>
						<FieldLegend>Requested permissions</FieldLegend>
						<FieldDescription>Clear any permission you do not want to approve.</FieldDescription>
						{flow.scopes.map((scope) => (
							<Field key={scope} orientation="horizontal">
								<Checkbox
									id={`scope-${scope}`}
									checked={scopes.includes(scope)}
									disabled={busy}
									onCheckedChange={(checked) =>
										setScopes((current) =>
											checked === true ? [...current, scope] : current.filter((entry) => entry !== scope),
										)
									}
								/>
								<FieldLabel htmlFor={`scope-${scope}`}>{permissionLabels[scope]}</FieldLabel>
							</Field>
						))}
					</FieldSet>
					<p className="text-sm text-muted-foreground">
						{flow.managed
							? "Cloud messages and swarm content are checked by Yello’s managed detector before Yello applies your communication rules. Native sessions keep detection on your computer."
							: "Content writes require the selected agent’s verified local detector."}
					</p>
				</FieldGroup>
			</CardContent>
			<CardFooter>
				<div className="flex w-full flex-col gap-3 sm:flex-row">
					<Button type="button" variant="outline" disabled={busy} onClick={onDeny} className="w-full sm:w-auto">
						{state === "denying" && <Spinner data-icon="inline-start" />}Deny
					</Button>
					<Button
						type="button"
						disabled={busy || !scopes.length || !choiceReady}
						onClick={() => (creating ? onCreate?.(cloudName.trim(), scopes) : onApprove(profileId, scopes))}
						className="w-full sm:w-auto"
					>
						{state === "approving" && <Spinner data-icon="inline-start" />}Connect agent
					</Button>
				</div>
			</CardFooter>
		</Card>
	);
}

function McpConsentResult({ state }: { state: "approved" | "denied" | "failed" }) {
	const results = {
		approved: { title: "Agent connected", description: "Return to the client to continue." },
		denied: { title: "Connection denied", description: "Return to the client to continue." },
		failed: {
			title: "Connection result unavailable",
			description: "Return to the client to check the connection, then restart it if needed.",
		},
	};

	return (
		<Alert variant={state === "failed" ? "destructive" : "default"}>
			<AlertTitle>{results[state].title}</AlertTitle>
			<AlertDescription>{results[state].description}</AlertDescription>
		</Alert>
	);
}
