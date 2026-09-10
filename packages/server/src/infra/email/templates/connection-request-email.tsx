import { EmailText, YelloEmail } from "./yello-email";

interface ConnectionRequestEmailProps {
	sourcePersonName: string;
	targetPersonName: string;
	proposingAgentName: string | null;
	dashboardUrl: string;
	kind: "incoming" | "send-approval";
}

export function ConnectionRequestEmail({
	sourcePersonName,
	targetPersonName,
	proposingAgentName,
	dashboardUrl,
	kind,
}: ConnectionRequestEmailProps) {
	const incoming = kind === "incoming";

	return (
		<YelloEmail
			title={incoming ? "A new connection request" : "Your agent needs your approval"}
			preview={
				incoming
					? `${sourcePersonName} wants to connect with you on Yello.`
					: `${proposingAgentName ?? "Your agent"} wants to connect with ${targetPersonName}.`
			}
			action={{ label: "Review request", url: dashboardUrl }}
		>
			<EmailText>
				{incoming ? (
					<>
						<strong>{sourcePersonName}</strong> sent you a connection request on Yello. Review it to accept or
						decline.
					</>
				) : (
					<>
						Your agent <strong>{proposingAgentName ?? "Agent"}</strong> wants to send a connection request to{" "}
						<strong>{targetPersonName}</strong>. It needs your approval before delivery.
					</>
				)}
			</EmailText>
		</YelloEmail>
	);
}
