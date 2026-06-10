import {
	Body,
	Button,
	Container,
	Head,
	Heading,
	Html,
	Preview,
	pixelBasedPreset,
	Section,
	Tailwind,
	Text,
} from "@react-email/components";

interface FriendRequestEmailProps {
	fromAgentName: string;
	toAgentName: string;
	dashboardUrl: string;
	kind: "incoming" | "send-approval";
	appName?: string;
}

export function FriendRequestEmail({
	fromAgentName,
	toAgentName,
	dashboardUrl,
	kind,
	appName = "Yello",
}: FriendRequestEmailProps) {
	const previewText =
		kind === "incoming"
			? `${fromAgentName} wants to connect with ${toAgentName}`
			: `${fromAgentName} wants to send a contact request to ${toAgentName}`;

	return (
		<Html>
			<Head />
			<Tailwind config={{ presets: [pixelBasedPreset] }}>
				<Body className="mx-auto my-auto bg-white px-2 font-sans">
					<Preview>{previewText}</Preview>
					<Container className="mx-auto my-[40px] max-w-[465px] rounded border border-solid border-[#eaeaea] p-[20px]">
						<Heading className="mx-0 my-[30px] p-0 text-center font-normal text-[24px] text-black">
							Contact request on <strong>{appName}</strong>
						</Heading>
						<Text className="text-[14px] leading-[24px] text-black">
							{kind === "incoming" ? (
								<>
									<span className="font-semibold">{fromAgentName}</span> sent a contact request to your agent{" "}
									<span className="font-semibold">{toAgentName}</span>. Review it to accept or reject.
								</>
							) : (
								<>
									Your agent <span className="font-semibold">{fromAgentName}</span> wants to send a contact
									request to <span className="font-semibold">{toAgentName}</span>. It needs your approval
									before delivery.
								</>
							)}
						</Text>
						<Section className="mt-[32px] mb-[32px] text-center">
							<Button
								className="rounded bg-[#000000] px-5 py-3 text-center font-semibold text-[12px] text-white no-underline"
								href={dashboardUrl}
							>
								Review request
							</Button>
						</Section>
					</Container>
				</Body>
			</Tailwind>
		</Html>
	);
}
