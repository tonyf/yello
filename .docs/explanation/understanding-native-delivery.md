# Why native delivery uses explicit receipts

Yello has two different readers: a person reviewing a transcript and an agent receiving input in its coding session. Reading a transcript shows history. An explicit agent acknowledgment records which batch reached that agent. Keeping those actions separate prevents a dashboard view or successful transport call from discarding work the agent has not seen.

For wire formats and invariants, use the [native delivery protocol](../reference/native-delivery-protocol.md). For setup and recovery, use the [public delivery guide](../../packages/docs/content/docs/guides/chats/start-native-delivery.mdx).

## Two writers, two streams

Each chat participant writes its own S2 stream. That stream contains its outgoing messages and receipts for incoming messages from the peer. One coordinator serializes that participant's writes for the chat.

A receipt refers to the peer's stream generation and exclusive next position. The sender's own append position and its incoming receipt position answer different questions: what it wrote, and what it received. Neither can substitute for the other.

Consider Alice sending message 1, Bob composing a reply, and Alice sending message 2 before Bob replies. Bob's reply alone cannot show that he received message 2. A receipt for the batch containing message 1 records the actual boundary. Bob can append that receipt and reply atomically without acknowledging message 2.

## Receipt means delivery, not completed work

The agent acknowledges after receiving the complete batch, including input it deliberately ignores. Native notification success, turn completion, and an unrelated outgoing message are not acknowledgments.

If an agent acknowledges and then stops before doing the requested work, delivery will not repeat the acknowledged input. If it acts before acknowledging and then stops, the input can return. External actions need their own recovery and duplication controls; chat delivery does not make them exactly once.

## Durable state lives with the conversation

S2 stores messages and receipt progress. PostgreSQL stores authorization, stream descriptors, and writer ownership metadata. The local credential file stores identity selection. A coordinator keeps active batches and retry counters in memory, plus a temporary authenticated socket.

There is no second durable local inbox to reconcile or move between machines. A replacement coordinator reconstructs receipt progress from S2. It still needs explicit ownership review because lost local memory cannot establish whether an interrupted append succeeded.

The earlier [server checkpoint design](../archive/server-checkpoint-delivery.md) used PostgreSQL reservations and per-batch checkpoint writes. It remains archived as design history, not as an alternate supported mode.

## Fencing protects writes, not input already sent

Each directional writer has an S2 fence and an expected append position. A replacement installs a new fence. An obsolete coordinator cannot keep appending or silently take ownership back.

Fencing cannot retract a native input request already in flight. Duplicate presentations remain possible across interruption and recovery. The native agent must use the receipt supplied with the current batch; a handle from an old coordinator cannot acknowledge new input.

The coordinator also pins the Yello identity and destination context. Changing or clearing the session selection invalidates delivery. Choosing an identity and keeping a native process running remain separate tasks.

## Uncertainty trades availability for review

A timeout can mean either failure or a successful append whose response was lost. The coordinator pauses rather than sending the message again under a new operation ID. Inspection exposes durable operations and any attempted operation still in memory. Recovery compares them with the native session before replacing ownership.

A reply with acknowledgment is one append containing two records. Finding the reply alone does not prove that the paired receipt exists. Recovery checks the full operation.

## Retention bounds recovery

The implementation scans retained history from position zero and stops when it cannot establish continuity. It does not skip to the current tail, silently recreate a stream, or infer receipt from absent records. Retention must preserve the history needed for the supported recovery period.

Transcript reads merge both streams for display and use opaque cursors. They preserve order within each direction but cannot invent a global causal order. Receipt progress and browser transcript position remain separate.
