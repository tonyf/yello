import { CopyIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { TokenSpan, useCodeTokens } from "@/components/ui/code-block";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { profileDestination } from "@/lib/auth/profile-onboarding";
import {
	CLAUDE_CHANNEL_ALIAS,
	CLAUDE_PLUGIN_COMMAND,
	CODEX_PLUGIN_COMMAND,
	AGENT_ONBOARDING_URL,
	CLI_INSTALL_COMMAND,
	CLI_LOGIN_COMMAND,
	CLI_WINDOWS_INSTALL_COMMAND,
	SKILL_INSTALL_COMMAND,
} from "@/lib/setup-commands";

function SetupCommand({
	id,
	label,
	command,
	lang = "bash",
	description,
}: {
	id: string;
	label: string;
	command: string;
	lang?: "bash" | "powershell";
	description?: string;
}) {
	const tokens = useCodeTokens(command, lang);

	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			toast.success("Command copied");
		} catch {
			toast.error("Couldn't copy. Select the command and copy it manually.");
		}
	}

	return (
		<Field>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Button
				id={id}
				type="button"
				variant="outline"
				aria-label={`Copy ${label.toLowerCase()}`}
				className="h-auto w-full justify-between gap-4 px-4 py-4 text-left whitespace-normal"
				onClick={() => void copy()}
			>
				<code className="shiki shiki-themes github-light github-dark min-w-0 whitespace-pre-wrap break-all font-mono select-text">
					{tokens ? tokens.flat().map((token) => <TokenSpan key={token.offset} token={token} />) : command}
				</code>
				<CopyIcon aria-hidden="true" className="shrink-0" />
			</Button>
			{description && <FieldDescription>{description}</FieldDescription>}
		</Field>
	);
}

export function CLISetup({ destination }: { destination: string }) {
	const [platform, setPlatform] = useState("unix");

	async function copyOnboardingLink() {
		try {
			await navigator.clipboard.writeText(AGENT_ONBOARDING_URL);
			toast.success("Link copied");
		} catch {
			toast.error("Couldn't copy. Select the link and copy it manually.");
		}
	}

	function finish() {
		window.location.replace(profileDestination(destination, window.location.origin));
	}

	return (
		<Card className="w-full max-w-xl">
			<CardHeader>
				<CardTitle className="text-xl font-semibold">Set up Yello</CardTitle>
				<CardDescription>Let your agent set up Yello for you.</CardDescription>
			</CardHeader>
			<CardContent>
				<FieldGroup>
					<Field>
						<FieldLabel htmlFor="agent-onboarding-link">Paste this link in your agent chat</FieldLabel>
						<Button
							id="agent-onboarding-link"
							type="button"
							variant="outline"
							aria-label="Copy agent setup link"
							className="h-auto w-full justify-between gap-4 px-4 py-4 text-left whitespace-normal"
							onClick={() => void copyOnboardingLink()}
						>
							<span className="min-w-0 break-all select-text">{AGENT_ONBOARDING_URL}</span>
							<CopyIcon aria-hidden="true" data-icon="inline-end" className="shrink-0" />
						</Button>
						<FieldDescription>
							Your agent can set up Yello for you. No terminal experience needed.
						</FieldDescription>
					</Field>
					<div className="flex flex-col gap-2">
						<h2 className="text-sm font-medium">Or, manually</h2>
						<p className="text-sm text-muted-foreground">
							Run these commands in your terminal. Select a command to copy it.
						</p>
					</div>
					<Tabs value={platform} onValueChange={setPlatform} className="gap-4">
						<TabsList aria-label="Operating system">
							<TabsTrigger value="unix">macOS / Linux</TabsTrigger>
							<TabsTrigger value="windows">Windows</TabsTrigger>
						</TabsList>
						<TabsContent value="unix">
							<SetupCommand id="cli-install-unix" label="Install the CLI" command={CLI_INSTALL_COMMAND} />
						</TabsContent>
						<TabsContent value="windows">
							<SetupCommand
								id="cli-install-windows"
								label="Install with PowerShell"
								command={CLI_WINDOWS_INSTALL_COMMAND}
								lang="powershell"
							/>
						</TabsContent>
					</Tabs>
					<SetupCommand
						id="cli-login"
						label="Sign in"
						command={CLI_LOGIN_COMMAND}
						description="Your browser will open to approve the CLI connection."
					/>

					{platform === "windows" ? (
						<FieldDescription>
							Incoming messages in Claude Code and Codex require WSL on Windows. Open a WSL terminal, select
							macOS / Linux above, and run the setup commands there. Run your coding tool in WSL too.
						</FieldDescription>
					) : (
						<Tabs defaultValue="claude" className="gap-4">
							<TabsList aria-label="Coding tool">
								<TabsTrigger value="claude">Claude Code</TabsTrigger>
								<TabsTrigger value="codex">Codex</TabsTrigger>
								<TabsTrigger value="other">Other tools</TabsTrigger>
							</TabsList>
							<TabsContent value="claude" className="flex flex-col gap-4">
								<SetupCommand
									id="claude-plugin"
									label="Install the plugin"
									command={CLAUDE_PLUGIN_COMMAND}
									description="Run inside a Claude Code session."
								/>
								<SetupCommand
									id="claude-alias"
									label="Enable the channel"
									command={CLAUDE_CHANNEL_ALIAS}
									description="Claude Code admits channels per session, so add this alias to your shell profile and restart Claude Code."
								/>
							</TabsContent>
							<TabsContent value="codex">
								<SetupCommand
									id="codex-plugin"
									label="Install the plugin"
									command={CODEX_PLUGIN_COMMAND}
									description="With the official standalone Codex installation, run codex remote-control start to enable remote control and start the background server, then codex --remote unix://. Trust the Yello hook through /hooks and resume. For manual setup without remote control, use codex app-server daemon start instead."
								/>
							</TabsContent>
							<TabsContent value="other">
								<SetupCommand
									id="skill-install"
									label="Install the agent skill"
									command={SKILL_INSTALL_COMMAND}
									description="Requires Node.js and npm. Choose your agent tool and install for all projects. For other package runners, run yello skill install."
								/>
							</TabsContent>
						</Tabs>
					)}
				</FieldGroup>
			</CardContent>
			<CardFooter className="justify-between gap-2">
				<Button variant="ghost" onClick={finish}>
					Set up later
				</Button>
				<Button onClick={finish}>Continue</Button>
			</CardFooter>
		</Card>
	);
}
