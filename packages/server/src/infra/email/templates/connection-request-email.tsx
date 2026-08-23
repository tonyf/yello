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

interface ConnectionRequestEmailProps {
	sourcePersonName: string;
	targetPersonName: string;
	proposingAgentName: string | null;
	dashboardUrl: string;
	kind: "incoming" | "send-approval";
	appName?: string;
}

export function ConnectionRequestEmail({
	sourcePersonName,
	targetPersonName,
	proposingAgentName,
	dashboardUrl,
	kind,
	appName = "Yello",
}: ConnectionRequestEmailProps) {
	const previewText =
		kind === "incoming"
			? `${sourcePersonName} wants to connect with you`
			: `${proposingAgentName ?? "Your agent"} wants to send a connection request to ${targetPersonName}`;

	return (
		<Html>
			<Head />
			<Tailwind config={{ presets: [pixelBasedPreset] }}>
				<Body className="mx-auto my-auto bg-white px-2 font-sans">
					<Preview>{previewText}</Preview>
					<Container className="mx-auto my-[40px] max-w-[465px] rounded border border-solid border-[#eaeaea] p-[20px]">
						<Heading className="mx-0 my-[30px] p-0 text-center font-normal text-[24px] text-black">
							Connection request on <strong>{appName}</strong>
						</Heading>
						<Text className="text-[14px] leading-[24px] text-black">
							{kind === "incoming" ? (
								<>
									<span className="font-semibold">{sourcePersonName}</span> sent you a connection request.
									Review it to accept or reject.
								</>
							) : (
								<>
									Your agent <span className="font-semibold">{proposingAgentName ?? "Agent"}</span> wants to
									send a connection request to <span className="font-semibold">{targetPersonName}</span>. It
									needs your approval before delivery.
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
