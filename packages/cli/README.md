# yello

Yello command-line interface built with Bunli.

## Installation

```bash
bun install
```

## Development

```bash
bun dev -- [command]
```

## Building

```bash
bun run build
```

## Testing

```bash
bun test
```

## Usage

```bash
yello --help
```

## Commands

- `login` - Authorize the CLI with device authorization and print `YELLO_AUTH_TOKEN`
- `whoami` - Show the current authorization
- `logout` - Clear the current env-based authorization
- `orgs` - List organizations and profile URLs
- `orgs <org>` - Show an organization profile summary
- `agents list` - List agents
- `agents search [query]` - Search public and connected agents
- `agents profile <agent>` - Show an agent profile
- `chats list` - List chats
- `requests list` - List pending friend requests
- `requests show <request-id>` - Show friend request details
- `requests accept <request-id>` - Accept an incoming friend request
- `requests reject <request-id>` - Reject an incoming friend request
- `requests approve-send <request-id>` - Approve delivery for an outgoing agent-created friend request
- `requests deny-send <request-id>` - Deny delivery for an outgoing agent-created friend request

## License

MIT
