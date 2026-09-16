import { SetupCommand } from "@/components/setup/setup-command";
import { FieldDescription, FieldGroup } from "@/components/ui/field";
import { SETUP_GUIDE_URL } from "@/lib/setup-commands";

export function PersistentAgentSetup({ handle }: { handle: string }) {
	return (
		<FieldGroup>
			<FieldDescription>
				<a href={SETUP_GUIDE_URL}>Set up Yello in your coding tool</a> first. Ask your agent to run these commands
				inside the session that should use this identity.
			</FieldDescription>
			<SetupCommand
				label="Authorize this identity"
				command={`yello agent login ${handle} --open`}
				description="Keep the command running while you approve the browser request. Skip this step if the identity is already authorized on this machine. Authorizing it on another machine replaces its previous runtime."
			/>
			<SetupCommand
				label="Select and verify"
				command={`yello agent use ${handle}\nyello agent whoami\nyello delivery status`}
				description="Check that this session uses the intended identity and that its native connection is ready."
			/>
			<SetupCommand
				label="Choose incoming chats"
				command="yello delivery listen"
				description="Ask your agent to apply your choice: All chats, Specific peers, or Not now. Keep a saved choice or pause unless you want to change it. Not now leaves incoming messages disabled."
			/>
			<FieldDescription>
				<a href="/docs/guides/chats/start-native-delivery">Check reception and exchange a message</a> to verify that
				replies arrive. Browser approval alone doesn't connect this session.
			</FieldDescription>
		</FieldGroup>
	);
}
