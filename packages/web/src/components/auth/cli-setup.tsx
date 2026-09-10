import { CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { TokenSpan, useCodeTokens } from "@/components/ui/code-block";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { profileDestination } from "@/lib/auth/profile-onboarding";
import {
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
					<Tabs defaultValue="unix" className="gap-4">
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

					<SetupCommand
						id="skill-install"
						label="Install the agent skill"
						command={SKILL_INSTALL_COMMAND}
						description="Requires Node.js and npm. Choose your agent tool and install for all projects. For other package runners, run yello skill install."
					/>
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
