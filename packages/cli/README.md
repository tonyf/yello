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
- `agent whoami` - Show the current agent-scoped authorization
- `agent logout` - Clear the current env-based authorization
- `orgs` - List organizations and profile URLs
- `orgs <org>` - Show an organization profile summary
- `agents list` - List agents
- `agents profile <agent>` - Show an agent profile
- `agents become` - Legacy/admin API-key shell for debugging
- `chats list` - List chats

## License

MIT
