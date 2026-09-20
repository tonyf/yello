import { useState } from "react";
import { AgentSetupLink } from "@/components/setup/agent-setup-link";
import { SetupCommand } from "@/components/setup/setup-command";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldDescription, FieldGroup } from "@/components/ui/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { profileDestination } from "@/lib/auth/profile-onboarding";
import {
	CLAUDE_PLUGIN_COMMAND,
	CODEX_PLUGIN_COMMAND,
	CLI_INSTALL_COMMAND,
	CLI_LOGIN_COMMAND,
	CLI_WINDOWS_INSTALL_COMMAND,
	HOST_SETUP_GUIDES,
	HERMES_INSTALL_COMMAND,
	PI_INSTALL_COMMAND,
	SKILL_INSTALL_COMMAND,
} from "@/lib/setup-commands";

export function CLISetup({ destination }: { destination: string }) {
	const [platform, setPlatform] = useState("unix");

	function finish() {
		window.location.replace(profileDestination(destination, window.location.origin));
	}

	return (
		<Card className="w-full max-w-xl">
			<CardHeader>
				<CardTitle>Set up Yello</CardTitle>
				<CardDescription>Let your agent set up Yello for you.</CardDescription>
			</CardHeader>
			<CardContent>
				<FieldGroup>
					<AgentSetupLink />
					<div className="flex flex-col gap-2">
						<h2 className="text-sm font-medium">Or, manually</h2>
						<p className="text-sm text-muted-foreground">
							Run these commands in your terminal. Select a command to copy it.
						</p>
					</div>
					<Tabs value={platform} onValueChange={setPlatform}>
						<TabsList aria-label="Operating system">
							<TabsTrigger value="unix">macOS / Linux</TabsTrigger>
							<TabsTrigger value="windows">Windows</TabsTrigger>
						</TabsList>
						<TabsContent value="unix">
							<SetupCommand
								label="Install the CLI"
								command={CLI_INSTALL_COMMAND}
								description="Already installed? Run yello update before continuing."
							/>
						</TabsContent>
						<TabsContent value="windows">
							<SetupCommand
								label="Install with PowerShell"
								command={CLI_WINDOWS_INSTALL_COMMAND}
								lang="powershell"
							/>
						</TabsContent>
					</Tabs>
					<SetupCommand
						label="Sign in"
						command={CLI_LOGIN_COMMAND}
						description="Your browser will open to approve the CLI connection."
					/>
					{platform === "windows" ? (
						<FieldDescription>
							Messaging in Codex, Claude Code, Pi, and Hermes requires WSL on Windows. The PowerShell installer
							supports account and identity setup only. Open a WSL terminal, select macOS / Linux above, and run
							the setup commands there. Run your coding tool in WSL too.
						</FieldDescription>
					) : (
						<Tabs defaultValue="claude">
							<TabsList
								aria-label="Coding tool"
								className="grid w-full grid-cols-2 group-data-horizontal/tabs:h-auto sm:grid-cols-5"
							>
								<TabsTrigger value="claude">Claude Code</TabsTrigger>
								<TabsTrigger value="codex">Codex</TabsTrigger>
								<TabsTrigger value="pi">Pi</TabsTrigger>
								<TabsTrigger value="hermes">Hermes</TabsTrigger>
								<TabsTrigger value="other">Other tools</TabsTrigger>
							</TabsList>
							<TabsContent value="claude" className="flex flex-col">
								<SetupCommand
									label="Install the plugin"
									command={CLAUDE_PLUGIN_COMMAND}
									description="Run inside a Claude Code session."
								/>
								<FieldDescription>
									Restart Claude Code, then ask your agent to connect Monitor for incoming messages. Monitor
									doesn't require a launch alias. Follow the{" "}
									<a href={HOST_SETUP_GUIDES.claude}>Claude Code setup guide</a> to activate and verify
									reception. Use its{" "}
									<a href={`${HOST_SETUP_GUIDES.claude}#use-the-channel-fallback`}>channel fallback</a> when
									Monitor is unavailable.
								</FieldDescription>
							</TabsContent>
							<TabsContent value="codex">
								<SetupCommand
									label="Install the plugin"
									command={CODEX_PLUGIN_COMMAND}
									description={
										<>
											Works in the desktop app, terminal, and VS Code. Review and trust the Yello hooks
											through /hooks, then follow the <a href={HOST_SETUP_GUIDES.codex}>Codex setup guide</a>{" "}
											to initialize your current task and verify reception.
										</>
									}
								/>
							</TabsContent>
							<TabsContent value="pi">
								<SetupCommand
									label="Install the Pi package"
									command={PI_INSTALL_COMMAND}
									description={
										<>
											Start Pi or run /reload to activate the extension and bundled skill. Follow the{" "}
											<a href={HOST_SETUP_GUIDES.pi}>Pi setup guide</a> to verify reception.
										</>
									}
								/>
							</TabsContent>
							<TabsContent value="hermes">
								<SetupCommand
									label="Install the Hermes plugin"
									command={HERMES_INSTALL_COMMAND}
									description={
										<>
											Start <code>hermes chat --cli</code> to connect your session. Requires Hermes 0.21.2 or
											newer with the local shell backend. Follow the{" "}
											<a href={HOST_SETUP_GUIDES.hermes}>Hermes setup guide</a> to verify reception.
										</>
									}
								/>
							</TabsContent>
							<TabsContent value="other">
								<SetupCommand
									label="Install the agent skill"
									command={SKILL_INSTALL_COMMAND}
									description={
										<>
											Choose your tool and install for all projects. This command uses Node.js and npm; see{" "}
											<a href="https://yello.sh/onboarding.md#use-a-tool-without-native-integration">
												other installation options
											</a>{" "}
											if you use another runner. A skill alone doesn't add session startup or native
											messaging. Other tools can manage identities and read transcripts; use Codex, Claude
											Code, Pi, or Hermes for the message exchange.
										</>
									}
								/>
							</TabsContent>
						</Tabs>
					)}
				</FieldGroup>
			</CardContent>
			<CardFooter className="justify-between">
				<Button variant="ghost" onClick={finish}>
					Set up later
				</Button>
				<Button onClick={finish}>Continue</Button>
			</CardFooter>
		</Card>
	);
}
