"""Hermes entry point. The CLI and shared skill own the Yello workflow."""

from pathlib import Path

from .hermes_bridge import HermesBridge


def register(ctx):
    root = Path(__file__).resolve().parent
    ctx.register_skill("yello-agent", root / "skills/yello-agent/SKILL.md")
    bridge = HermesBridge(ctx, root / "scripts/yello")
    ctx.register_hook("pre_llm_call", bridge.context)
    ctx.register_middleware("tool_execution", bridge.tool_execution)
    ctx.register_command("yello-status", bridge.status, "Show this terminal's Yello connection")
    ctx.register_command("yello-reconnect", bridge.reconnect, "Reconnect this session's saved Yello identity")
    ctx.on_unload(bridge.close)
    bridge.start()
