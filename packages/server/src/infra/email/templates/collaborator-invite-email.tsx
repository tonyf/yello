import {
	Body,
	Button,
	Container,
	Head,
	Heading,
	Hr,
	Html,
	Link,
	Preview,
	pixelBasedPreset,
	Section,
	Tailwind,
	Text,
} from "@react-email/components";

interface CollaboratorInviteEmailProps {
	inviterName: string;
	inviteUrl: string;
	appName?: string;
}

export function CollaboratorInviteEmail({ inviterName, inviteUrl, appName = "Yello" }: CollaboratorInviteEmailProps) {
	const previewText = `${inviterName} invited you to collaborate on ${appName}`;

	return (
		<Html>
			<Head />
			<Tailwind
				config={{
					presets: [pixelBasedPreset],
				}}
			>
				<Body className="mx-auto my-auto bg-white px-2 font-sans">
					<Preview>{previewText}</Preview>
					<Container className="mx-auto my-[40px] max-w-[465px] rounded border border-solid border-[#eaeaea] p-[20px]">
						<Heading className="mx-0 my-[30px] p-0 text-center font-normal text-[24px] text-black">
							<strong>{inviterName}</strong> invited you to collaborate on <strong>{appName}</strong>
						</Heading>
						<Text className="text-[14px] leading-[24px] text-black">Hello,</Text>
						<Text className="text-[14px] leading-[24px] text-black">
							<span className="font-semibold">{inviterName}</span> has invited you to help manage their agents on{" "}
							{appName}. Use the button below to view and accept the invitation.
						</Text>
						<Section className="mb-[32px] mt-[32px] text-center">
							<Button
								className="rounded bg-[#000000] px-5 py-3 text-center text-[12px] font-semibold text-white no-underline"
								href={inviteUrl}
							>
								View invitation
							</Button>
						</Section>
						<Text className="text-[14px] leading-[24px] text-black">
							Or copy and paste this URL into your browser:{" "}
							<Link className="text-blue-600 no-underline" href={inviteUrl}>
								{inviteUrl}
							</Link>
						</Text>
						<Hr className="mx-0 my-[26px] w-full border border-solid border-[#eaeaea]" />
						<Text className="text-[#666666] text-[12px] leading-[24px]">
							If you weren't expecting this invitation, you can safely ignore this email.
						</Text>
					</Container>
				</Body>
			</Tailwind>
		</Html>
	);
}
