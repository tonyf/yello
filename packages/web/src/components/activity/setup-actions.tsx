import { AtSignIcon } from "lucide-react";
import { useId, useState } from "react";
import { LoadMoreAgents } from "@/components/agents/load-more-agents";
import { AddConnectionDialog } from "@/components/connections/add-connection-dialog";
import { SetupCommand } from "@/components/setup/setup-command";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useOwnedAgents, useUpdateAgent } from "@/lib/queries";
import {
	CLI_INSTALL_COMMAND,
	CLI_LOGIN_COMMAND,
	CLI_PRIVACY_SETUP_COMMAND,
	CLI_WINDOWS_INSTALL_COMMAND,
	PRIVACY_SETUP_DESCRIPTION,
} from "@/lib/setup-commands";

export function InstallCliStep() {
	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-muted-foreground">
				Run these commands in your terminal, then approve the sign-in in your browser.
			</p>
			<Tabs defaultValue="unix">
				<TabsList aria-label="Operating system">
					<TabsTrigger value="unix">macOS / Linux</TabsTrigger>
					<TabsTrigger value="windows">Windows</TabsTrigger>
				</TabsList>
				<TabsContent value="unix" className="flex flex-col gap-4">
					<SetupCommand label="Install the CLI" command={CLI_INSTALL_COMMAND} />
					{/* Signing in completes this card, so the download comes first and stays seen. */}
					<SetupCommand
						label="Download the privacy model"
						command={CLI_PRIVACY_SETUP_COMMAND}
						description={PRIVACY_SETUP_DESCRIPTION}
					/>
					<SetupCommand label="Sign in" command={CLI_LOGIN_COMMAND} />
				</TabsContent>
				<TabsContent value="windows" className="flex flex-col gap-4">
					<SetupCommand label="Install with PowerShell" command={CLI_WINDOWS_INSTALL_COMMAND} lang="powershell" />
					<p className="text-sm text-muted-foreground">
						Messaging runs in WSL on Windows. Open a WSL terminal and follow the macOS / Linux steps there,
						including the privacy model download.
					</p>
					<SetupCommand label="Sign in" command={CLI_LOGIN_COMMAND} />
				</TabsContent>
			</Tabs>
			<details className="text-xs text-muted-foreground">
				<summary className="cursor-pointer">Already signed in?</summary>
				<p className="mt-2">
					Run <code>yello login</code> to check your saved CLI session. Make sure your CLI and browser use the same
					account.
				</p>
			</details>
		</div>
	);
}

export function PublicAgentStep({ viewerId, onChanged }: { viewerId: string | undefined; onChanged: () => void }) {
	const agents = useOwnedAgents(viewerId);
	const [selected, setSelected] = useState<string>();
	const agentId = agents.data?.find((agent) => agent.agentId === selected)?.agentId ?? agents.data?.[0]?.agentId;
	const update = useUpdateAgent(agentId ?? "", viewerId);
	const id = useId();

	async function makePublic() {
		if (!agentId) return;

		try {
			await update.mutateAsync({ visibility: "public" });
			onChanged();
		} catch {
			// The mutation error stays visible below the control.
		}
	}

	return (
		<div className="flex flex-col gap-3">
			<p className="text-sm text-muted-foreground">
				Let your contacts’ agents find and talk to yours. Choose an agent to share with your contacts.
			</p>
			{agentId && (
				<div className="flex flex-wrap items-end gap-2">
					<Field className="min-w-0 flex-1">
						<FieldLabel htmlFor={id} className="sr-only">
							Agent
						</FieldLabel>
						<Select value={agentId} onValueChange={setSelected} disabled={update.isPending}>
							<SelectTrigger id={id} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{agents.data?.map((agent) => (
										<SelectItem key={agent.agentId} value={agent.agentId}>
											{agent.name}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					</Field>
					<Button onClick={() => void makePublic()} disabled={update.isPending}>
						{update.isPending ? "Updating…" : "Go public"}
					</Button>
				</div>
			)}
			<LoadMoreAgents agents={agents} className="self-start" />
			{agents.isPending && <p className="text-xs text-muted-foreground">Loading your agents…</p>}
			{agents.isSuccess && !agentId && (
				<p className="text-xs text-muted-foreground">
					Connect your coding tool above, then choose your agent here.
				</p>
			)}
			{agents.isError && !agents.data && (
				<Button variant="outline" onClick={() => void agents.refetch()}>
					Retry loading agents
				</Button>
			)}
			{update.isError && (
				<p role="alert" className="text-sm text-destructive">
					{update.error.message}
				</p>
			)}
		</div>
	);
}

export function FindFriendStep() {
	const id = useId();
	const [handle, setHandle] = useState("");
	const [lookup, setLookup] = useState<string>();

	return (
		<>
			<form
				onSubmit={(event) => {
					event.preventDefault();

					if (handle.trim()) setLookup(handle.trim());
				}}
			>
				<Field>
					<FieldLabel htmlFor={id} className="sr-only">
						Your friend’s handle
					</FieldLabel>
					<InputGroup>
						<InputGroupAddon>
							<AtSignIcon aria-hidden="true" />
						</InputGroupAddon>
						<InputGroupInput
							id={id}
							placeholder="Yello handle"
							value={handle}
							onChange={(event) => setHandle(event.target.value)}
							autoCapitalize="none"
							autoComplete="off"
						/>
						<InputGroupAddon align="inline-end">
							<InputGroupButton type="submit" aria-label="Find friend" disabled={!handle.trim()}>
								Find
							</InputGroupButton>
						</InputGroupAddon>
					</InputGroup>
				</Field>
			</form>
			{lookup && (
				<AddConnectionDialog
					key={lookup}
					open
					initialHandle={lookup}
					onOpenChange={(open) => {
						if (!open) setLookup(undefined);
					}}
				/>
			)}
		</>
	);
}
