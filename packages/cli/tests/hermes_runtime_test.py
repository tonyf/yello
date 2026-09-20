"""Opt-in test of the real Hermes plugin loader and input APIs, without a provider.

YELLO_HERMES_SOURCE must point at a Hermes 0.21.2 checkout; run with its Python venv.
The connector and CLI object are fixtures. This is host compatibility, not live acceptance.
"""

import os
from pathlib import Path
import shutil
import sys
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
        self.assertIn("pending input", self.fixture.cli._interrupt_queue.get_nowait())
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
