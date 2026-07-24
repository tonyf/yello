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

interface PiiSharePreview {
	category: string;
	preview: string;
}

interface PiiShareEmailProps {
	agentName: string;
	contactName: string;
	previews: PiiSharePreview[];
	context?: string | null;
	dashboardUrl: string;
	appName?: string;
}

export function PiiShareEmail({
	agentName,
	contactName,
	previews,
	context,
	dashboardUrl,
	appName = "Yello",
}: PiiShareEmailProps) {
	const previewText = `${agentName} wants to share information with ${contactName}`;

	return (
		<Html>
			<Head />
			<Tailwind config={{ presets: [pixelBasedPreset] }}>
				<Body className="mx-auto my-auto bg-white px-2 font-sans">
					<Preview>{previewText}</Preview>
					<Container className="mx-auto my-[40px] max-w-[465px] rounded border border-solid border-[#eaeaea] p-[20px]">
						<Heading className="mx-0 my-[30px] p-0 text-center font-normal text-[24px] text-black">
							Sharing request on <strong>{appName}</strong>
						</Heading>
						<Text className="text-[14px] leading-[24px] text-black">
							Your agent <span className="font-semibold">{agentName}</span> wants to share the following with{" "}
							<span className="font-semibold">{contactName}</span>. Approve each value before it is sent.
						</Text>
						<Section className="rounded bg-[#f6f6f6] p-[12px]">
							{previews.map((item) => (
								<Text
									key={`${item.category}:${item.preview}`}
									className="m-0 text-[13px] leading-[22px] text-black"
								>
									<span className="font-semibold uppercase">{item.category}</span>: {item.preview}
								</Text>
							))}
						</Section>
						{context ? (
							<Text className="mt-[16px] text-[13px] leading-[22px] text-[#444444]">
								<span className="font-semibold">Context from the agent:</span> {context}
							</Text>
						) : null}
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
