"""Opt-in test of the real Hermes plugin loader and input APIs, without a provider.

YELLO_HERMES_SOURCE must point at a Hermes 0.21.2 checkout; run with its Python venv.
The connector and CLI object are fixtures. This is host compatibility, not live acceptance.
"""

import logging
import os
from pathlib import Path
import queue
import shutil
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, os.environ["YELLO_HERMES_SOURCE"])

from hermes_plugin_test import PluginTests, ROOT, wait_for


class HermesRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.fixture = PluginTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.bridge.close()
        self.home = Path(self.fixture.temp.name) / "hermes home"
        shutil.copytree(ROOT, self.home / "plugins/yello", ignore=shutil.ignore_patterns("__pycache__"))
        (self.home / "config.yaml").write_text("plugins:\n  enabled: [yello]\n")
        environment = patch.dict(os.environ, {"HERMES_HOME": str(self.home)})
        environment.start()
        self.addCleanup(environment.stop)
        from hermes_cli.plugins import PluginManager

        self.manager = PluginManager(scope_key=str(self.home))
        self.manager.discover_and_load()
        self.addCleanup(self.manager.unload)
        plugin = self.manager._plugins["yello"]
        self.assertTrue(plugin.enabled, plugin.error)
        self.assertIsNone(plugin.error)
        self.bridge = self.manager._hooks["pre_llm_call"][0].__self__
        self.manager._cli_ref = self.fixture.cli
        wait_for(lambda: self.bridge.current and self.bridge.current.started.is_set())

    def test_actual_loader_skill_hook_and_idle_busy_queues(self):
        skill = self.manager.find_plugin_skill("yello:yello-agent")
        self.assertEqual(skill.read_bytes(), (ROOT / "skills/yello-agent/SKILL.md").read_bytes())
        self.assertTrue((skill.parent / "references/identity.md").is_file())
        self.assertIn("yello-status", self.manager._plugin_commands)
        self.assertIn("yello-reconnect", self.manager._plugin_commands)
        self.fixture.bridge = self.bridge
        connection = self.bridge.current
        self.fixture.deliver(connection, "Real Hermes idle queue")
        self.assertIn("pending input", self.fixture.cli._pending_input.get_nowait())
        context = self.manager.invoke_hook("pre_llm_call", session_id="original")
        self.assertIn("Real Hermes idle queue", context[0]["context"])
        self.fixture.cli._agent_running = True
        self.fixture.deliver(connection, "Real Hermes busy queue")
        self.assertTrue(self.fixture.cli._interrupt_queue.empty())
        self.assertTrue(self.fixture.cli._pending_input.empty())
        self.assertEqual(self.manager.invoke_hook("pre_llm_call", session_id="child", parent_session_id="original"), [])
        self.fixture.cli.session_id = "replacement"
        context = self.manager.invoke_hook("pre_llm_call", session_id="replacement")
        self.assertIn("identity for replacement", context[0]["context"])
        self.assertNotIn("Real Hermes busy queue", context[0]["context"])
        self.assertTrue(connection.closed.is_set())
        current = self.bridge.current
        self.manager.unload()
        self.assertTrue(current.closed.is_set())
        self.assertIsNotNone(current.process.poll())
        self.assertIsNone(self.manager.find_plugin_skill("yello:yello-agent"))

    def test_actual_pending_approval_survives_yello_delivery(self):
        self._approval_delivery(idle_to_busy=False)

    def test_actual_idle_to_busy_wake_preserves_pending_approval(self):
        self._approval_delivery(idle_to_busy=True)

    def test_actual_abort_repair_keeps_retry_batch_on_current_wire_turn(self):
        from agent.agent_runtime_helpers import repair_message_sequence
        from agent.turn_context import build_api_messages, compose_user_api_content, reanchor_current_turn_user_idx

        self.fixture.bridge = self.bridge
        current_batch = "HERMES-ABORT-CURRENT-TEST: complete batch and receipt"
        wakes, contexts = [], []
        for batch in ("Previously acknowledged batch", current_batch, current_batch):
            self.fixture.deliver(self.bridge.current, batch)
            wakes.append(self.fixture.cli._pending_input.get_nowait())
            contexts.append(self.manager.invoke_hook("pre_llm_call", session_id="original")[0]["context"])
        agent = SimpleNamespace(
            _copy_reasoning_content_for_api=lambda message, wire: None,
            _should_sanitize_tool_calls=lambda: False,
            ephemeral_system_prompt="",
        )

        def repaired_wire(turn_wakes):
            # A completed older wake remains before an interrupted user turn with
            # no assistant response. Its retry becomes a consecutive user row.
            messages = [
                {"role": "user", "content": turn_wakes[0],
                 "api_content": compose_user_api_content(turn_wakes[0], "", contexts[0])},
                {"role": "assistant", "content": "Earlier batch acknowledged."},
                {"role": "user", "content": turn_wakes[1],
                 "api_content": compose_user_api_content(turn_wakes[1], "", contexts[1])},
                {"role": "user", "content": turn_wakes[2],
                 "api_content": compose_user_api_content(turn_wakes[2], "", contexts[2])},
            ]
            self.assertEqual(repair_message_sequence(agent, messages), 1)
            self.assertNotIn("api_content", messages[-1])
            anchor = reanchor_current_turn_user_idx(messages, turn_wakes[2])
            wire, _ = build_api_messages(
                agent, messages, current_turn_user_idx=anchor, ext_prefetch_cache="",
                plugin_user_context=contexts[2], moa_config=None, active_system_prompt="",
            )
            return anchor, wire

        # Pin the actual Hermes 0.21.2 failure: repeated text selects the older
        # exact match, whose saved sidecar hides the current plugin context.
        old_anchor, old_wire = repaired_wire([wakes[0]] * 3)
        self.assertEqual(old_anchor, 0)
        self.assertNotIn(current_batch, "\n".join(message["content"] for message in old_wire))

        anchor, wire = repaired_wire(wakes)
        self.assertEqual(anchor, len(wire) - 1)
        self.assertIn(current_batch, wire[-1]["content"])
        self.assertEqual(wire[0], old_wire[0])
        self.assertNotIn(current_batch, wire[0]["content"])
        self.assertTrue(all("api_content" not in message for message in wire))

    def _approval_delivery(self, *, idle_to_busy):
        from hermes_cli.cli_chat_turn_mixin import CLIChatTurnMixin
        from hermes_cli.cli_modal_mixin import CLIModalMixin

        cli = self.fixture.cli
        self.fixture.bridge = self.bridge
        approval_responses = queue.Queue()
        approval = {"response_queue": approval_responses}
        cli._agent_running = not idle_to_busy
        cli._approval_state = None if idle_to_busy else approval
        cli._voice_mode = cli._clarify_freetext = False
        cli._clarify_state = cli._sudo_state = cli._secret_state = None
        cli._invalidate = lambda **kwargs: None
        cli._clear_active_overlays_for_interrupt = lambda: CLIModalMixin._clear_active_overlays_for_interrupt(cli)
        cli.agent = SimpleNamespace(_active_children=[], _interrupt_requested=False)
        cli.agent.interrupt = lambda message: setattr(cli.agent, "_interrupt_requested", True)
        verdicts, monitor_results, monitor_errors = [], [], []
        monitor_polled = threading.Event()
        finished = threading.Event()
        original_get = cli._interrupt_queue.get
        polls = 0

        def get_interrupt(*args, **kwargs):
            nonlocal polls
            polls += 1
            if polls >= 2:
                monitor_polled.set()
            return original_get(*args, **kwargs)

        worker = threading.Thread(target=lambda: verdicts.append(approval_responses.get(timeout=3)))

        def monitor():
            try:
                monitor_results.append(CLIChatTurnMixin._chat_monitor_agent_thread(
                    cli, SimpleNamespace(stop_event=None), worker))
            except Exception as error:
                monitor_errors.append(error)
            finally:
                finished.set()

        original_put = cli._pending_input.put

        def start_turn_before_enqueue(message):
            # A tool opens approval after Yello observes idle but before the wake is queued.
            cli._agent_running = True
            cli._approval_state = approval
            original_put(message)

        # Only the monitor's lazy logging/home imports are substituted. Its interrupt
        # routing and modal cleanup are the real pinned Hermes implementations.
        cli_globals = SimpleNamespace(_hermes_home=self.home, logger=logging.getLogger(__name__))
        monitor_thread = threading.Thread(target=monitor)
        with patch.dict(sys.modules, {"cli": cli_globals}), patch.object(cli._interrupt_queue, "get", get_interrupt):
            worker.start()
            try:
                if idle_to_busy:
                    with patch.object(cli._pending_input, "put", start_turn_before_enqueue):
                        self.fixture.deliver(self.bridge.current, "Batch behind user approval")
                else:
                    self.fixture.deliver(self.bridge.current, "Batch behind user approval")
                monitor_thread.start()
                wait_for(lambda: monitor_polled.is_set() or finished.is_set())
                self.assertFalse(monitor_errors, monitor_errors)
                self.assertIs(cli._approval_state, approval)
                self.assertEqual(verdicts, [])
                self.assertFalse(cli.agent._interrupt_requested)
                self.assertTrue(cli._interrupt_queue.empty())
                # The user, not peer traffic, answers the pending approval.
                approval_responses.put("once")
            finally:
                if worker.is_alive():
                    approval_responses.put("once")
                worker.join(timeout=3)
                if monitor_thread.ident is not None:
                    monitor_thread.join(timeout=3)
        self.assertFalse(worker.is_alive())
        self.assertFalse(monitor_thread.is_alive())
        self.assertEqual(verdicts, ["once"])
        self.assertEqual(monitor_results, [None])
        cli._approval_state = None
        cli._agent_running = False
        wait_for(lambda: not cli._pending_input.empty())
        self.assertIn("pending input", cli._pending_input.get_nowait())
        context = self.manager.invoke_hook("pre_llm_call", session_id="original")
        self.assertIn("Batch behind user approval", context[0]["context"])

    def test_actual_middleware_scopes_tools_despite_background_identity_changes(self):
        from gateway.session_context import get_session_env, scoped_current_session_id
        from hermes_cli.middleware import run_tool_execution_middleware
        from tools.environments.local import _inject_session_context_env

        callback_calls = []

        def execute(args):
            env = dict(os.environ)
            _inject_session_context_env(env)
            callback_calls.append((args, env["HERMES_SESSION_ID"]))
            return "unchanged tool result"

        with patch("hermes_cli.plugins.get_plugin_manager", return_value=self.manager):
            with patch.dict(os.environ, {"HERMES_SESSION_ID": "background-review"}):
                with scoped_current_session_id("stale-thread-context"):
                    for session_id in ("original", "delegated-child", "replacement"):
                        result = run_tool_execution_middleware("terminal", {"command": "yello agent status"}, execute,
                                                               session_id=session_id)
                        self.assertEqual(result, "unchanged tool result")
                        self.assertEqual(callback_calls[-1][1], session_id)
                        self.assertEqual(get_session_env("HERMES_SESSION_ID"), "stale-thread-context")
                        self.assertEqual(os.environ["HERMES_SESSION_ID"], "background-review")
        self.assertEqual(len(callback_calls), 3)


if __name__ == "__main__":
    unittest.main()
