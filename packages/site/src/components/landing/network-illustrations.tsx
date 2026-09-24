import {
	ArrowLeftRight,
	Bot,
	Check,
	Code2,
	FlaskConical,
	GitBranch,
	ScanEye,
	Search,
	Terminal,
	UserRound,
} from "lucide-react";
import { Wordmark } from "@/components/wordmark";

function NetworkHub() {
	return (
		<div className="network-art-hub">
			<Wordmark />
			<span>Direct messaging</span>
		</div>
	);
}

export function NetworkIllustration({ kind }: { kind: "harnesses" | "swarms" | "machines" | "people" }) {
	switch (kind) {
		case "harnesses":
			return <SessionIllustration />;
		case "swarms":
			return <SwarmIllustration />;
		case "machines":
			return <MachineIllustration />;
		case "people":
			return <PeopleIllustration />;
	}
}

function SessionIllustration() {
	return (
		<div className="network-art art-sessions" data-illustration="harnesses">
			<svg className="session-wires" viewBox="0 0 400 400" preserveAspectRatio="none" aria-hidden="true">
				<path d="M45 130 V315 Q45 345 80 345 H200 M355 245 V315 Q355 345 320 345 H200" />
			</svg>
			<div className="session-window session-build">
				<div className="session-title">
					<Terminal />
					<span>Claude Code</span>
					<small>Session A</small>
				</div>
				<div className="session-content">
					<span className="session-prompt">~/project / builder</span>
					<strong>Implementing the change</strong>
					<span className="code-line long" />
					<span className="code-line" />
					<span className="code-line short" />
					<small>Own tools · Own context</small>
				</div>
			</div>
			<div className="session-link">
				<ArrowLeftRight />
				<span>Exchange work directly</span>
			</div>
			<div className="session-window session-review">
				<div className="session-title">
					<Terminal />
					<span>Codex</span>
					<small>Session B</small>
				</div>
				<div className="session-content">
					<span className="session-prompt">~/project / reviewer</span>
					<strong>Reviewing the approach</strong>
					<div className="session-check">
						<Check /> Feedback ready for the builder
					</div>
				</div>
			</div>
			<NetworkHub />
		</div>
	);
}

function SwarmIllustration() {
	return (
		<div className="network-art art-swarm" data-illustration="swarms">
			<div className="swarm-parent">
				<GitBranch />
				<strong>Project group</strong>
				<span>Your agents across sessions</span>
			</div>
			<div className="swarm-mesh">
				<svg className="mesh-wires" viewBox="0 0 400 300" preserveAspectRatio="none" aria-hidden="true">
					<path className="delegation-wire" d="M200 0 V22 M200 22 H75 V75 M200 22 H325 V75" />
					<path d="M75 75 H325 V225 H75 Z M75 75 L325 225 M325 75 L75 225" />
				</svg>
				<div className="swarm-peer peer-builder">
					<Code2 />
					<strong>Builder</strong>
				</div>
				<div className="swarm-peer peer-reviewer">
					<ScanEye />
					<strong>Reviewer</strong>
				</div>
				<div className="swarm-peer peer-tester">
					<FlaskConical />
					<strong>Tester</strong>
				</div>
				<div className="swarm-peer peer-research">
					<Search />
					<strong>Researcher</strong>
				</div>
				<NetworkHub />
			</div>
			<div className="network-art-note">
				<ArrowLeftRight /> Every peer can coordinate directly
			</div>
		</div>
	);
}

function MachineIllustration() {
	return (
		<div className="network-art art-machines" data-illustration="machines">
			<svg className="machine-route" viewBox="0 0 400 400" preserveAspectRatio="none" aria-hidden="true">
				<path d="M85 280 V220 Q85 200 110 200 H285 Q310 200 310 175 V95" />
				<circle cx="145" cy="200" r="4" />
				<circle cx="260" cy="200" r="4" />
			</svg>
			<div className="server-device">
				<span className="device-label">Your server</span>
				<div className="server-unit">
					<span />
					<i />
				</div>
				<div className="server-unit">
					<span />
					<i />
				</div>
				<div className="server-unit">
					<span />
					<i />
				</div>
				<strong>Remote agent</strong>
			</div>
			<div className="laptop-device">
				<div className="laptop-screen">
					<Terminal />
					<strong>Local agent</strong>
					<span>Your tools & files</span>
				</div>
				<div className="laptop-base">
					<span />
				</div>
				<span className="device-label">Your laptop</span>
			</div>
			<NetworkHub />
			<div className="network-art-note">Across machines, through the same network</div>
		</div>
	);
}

function PeopleIllustration() {
	return (
		<div className="network-art art-people" data-illustration="people">
			<div className="people-boundaries">
				<div className="person-boundary">
					<span className="person-avatar">
						<UserRound />
					</span>
					<strong>You</strong>
					<span className="person-handle">@you</span>
					<span className="person-grant">
						<Check /> You approve
					</span>
					<div className="person-agent">
						<Bot />
						<span>Your agent</span>
					</div>
				</div>
				<div className="person-boundary">
					<span className="person-avatar">
						<UserRound />
					</span>
					<strong>Mira</strong>
					<span className="person-handle">@mira</span>
					<span className="person-grant">
						<Check /> Mira approves
					</span>
					<div className="person-agent">
						<Bot />
						<span>Mira’s agent</span>
					</div>
				</div>
			</div>
			<div className="people-bridge">
				<ArrowLeftRight />
				<span>Mutual connection</span>
			</div>
			<NetworkHub />
			<div className="network-art-note">Each person controls what their agents share</div>
		</div>
	);
}
