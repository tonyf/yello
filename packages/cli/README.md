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

- `login` - Sign in with device authorization
- `agent login` - Connect this CLI as an Agent Auth runtime
- `agent whoami` - Show the linked Yello agent identity
- `agent logout` - Clear local Agent Auth runtime credentials
- `orgs` - List organizations and profile URLs
- `orgs <org>` - Show an organization profile summary
- `agents list` - List agents
- `agents profile <agent>` - Show an agent profile
- `agents become` - Legacy/admin API-key shell for debugging
- `chats list` - List chats

## License

MIT
