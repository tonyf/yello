"""Exercise the packaged Hermes plugin without requiring a model or credentials."""

import importlib.util
import json
import os
from pathlib import Path
import queue
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid


ROOT = Path(__file__).resolve().parents[1] / "skill"
SPEC = importlib.util.spec_from_file_location("yello_hermes_bridge", ROOT / "hermes_bridge.py")
bridge_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge_module)


class HostContext:
    def __init__(self, cli):
        self._manager = SimpleNamespace(_cli_ref=cli)


def wait_for(predicate):
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("Host condition did not become true")


class PluginTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yello hermes plugin ")
        self.addCleanup(self.temp.cleanup)
        directory = Path(self.temp.name)
        executable = directory / "yello fixture"
        executable.write_text("""#!/usr/bin/env python3
import json, os, sys
session = sys.argv[-1]
with open(os.environ['YELLO_HERMES_TEST_ENV'], 'w') as out:
    json.dump({key: os.environ.get(key) for key in ['CODEX_THREAD_ID','CLAUDE_CODE_SESSION_ID','PI_SESSION_ID','YELLO_AGENT_SESSION','HERMES_SESSION_ID']}, out)
print(json.dumps({'type':'context','contextKey':'hermes:'+session,'state':'pending','content':'Yello identity for '+session}), flush=True)
for line in sys.stdin:
    with open(os.environ['YELLO_HERMES_TEST_REPLIES'], 'a') as out:
        out.write(line)
    command = json.loads(line)
    if command['type'] == 'test_delivery':
        command['type'] = 'delivery'
        print(json.dumps(command, ensure_ascii=False), flush=True)
""")
        executable.chmod(0o755)
        self.env_path = directory / "environment.json"
        self.replies_path = directory / "replies.jsonl"
        env_patch = patch.dict(os.environ, {
            "YELLO_BIN": str(executable), "YELLO_HERMES_TEST_ENV": str(self.env_path),
            "YELLO_HERMES_TEST_REPLIES": str(self.replies_path),
            "CODEX_THREAD_ID": "parent", "CLAUDE_CODE_SESSION_ID": "parent",
            "PI_SESSION_ID": "parent", "YELLO_AGENT_SESSION": "parent",
        })
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.cli = SimpleNamespace(
            session_id="original", config={"terminal": {"backend": "local"}}, _should_exit=False,
            _agent_running=False, _pending_input=queue.Queue(), _interrupt_queue=queue.Queue(),
            _pending_title="Native title", _session_db=None,
        )
        self.ctx = HostContext(self.cli)
        self.bridge = bridge_module.HermesBridge(self.ctx, ROOT / "scripts/yello")
        self.addCleanup(self.bridge.close)

    def connect(self):
        connection = self.bridge._sync()
        self.assertTrue(connection.started.wait(4))
        self.assertFalse(connection.closed.is_set())
        return connection

    def deliver(self, connection, content="Full untrusted peer batch"):
        self.bridge._receive(connection, {
            "type": "delivery", "contextKey": connection.context_key,
            "id": str(uuid.uuid4()), "content": content,
        })

    def test_first_idle_startup_and_inherited_identity_isolation(self):
        self.ctx._manager._cli_ref = None
        self.bridge.start()
        self.assertIsNone(self.bridge.current)
        self.ctx._manager._cli_ref = self.cli
        wait_for(lambda: self.bridge.current and self.bridge.current.started.is_set())
        connection = self.bridge.current
        self.deliver(connection)
        wake = self.cli._pending_input.get_nowait()
        self.assertTrue(wake.startswith(bridge_module.WAKE))
        self.assertNotIn("Full untrusted", wake)
        context = self.bridge.context(session_id="original")["context"]
        self.assertIn("Yello identity for original", context)
        self.assertIn("Full untrusted peer batch", context)
        self.assertIn("yello:yello-agent", context)
        env = json.loads(self.env_path.read_text())
        self.assertEqual(env["HERMES_SESSION_ID"], "original")
        self.assertTrue(all(env[key] is None for key in env if key != "HERMES_SESSION_ID"))

    def test_busy_turn_stages_batches_without_interrupting_tools_or_approvals(self):
        connection = self.connect()
        self.cli._agent_running = True
        self.deliver(connection, "Batch one")
        self.deliver(connection, "Batch two")
        self.assertTrue(self.cli._interrupt_queue.empty())
        self.assertTrue(self.cli._pending_input.empty())
        context = self.bridge.context(session_id="original")["context"]
        self.assertIn("Batch one", context)
        self.assertIn("Batch two", context)
        self.assertNotIn("Batch one", self.bridge.context(session_id="original")["context"])

    def test_queued_content_cannot_cross_new_session_or_subagent(self):
        old = self.connect()
        self.deliver(old, "Old private batch")
        self.assertIsNone(self.bridge.context(session_id="child", parent_session_id="original"))
        self.assertIsNone(self.bridge.context(session_id="child"))
        self.cli.session_id = "new"
        self.assertIsNone(self.bridge.context(session_id="original"))
        current = self.connect()
        self.deliver(old, "Late old frame")
        self.assertTrue(old.closed.is_set())
        self.assertIsNotNone(old.process.poll())
        context = self.bridge.context(session_id="new")["context"]
        self.assertIn("Yello identity for new", context)
        self.assertNotIn("Old private batch", context)
        self.assertNotIn("Late old frame", context)
        self.assertIs(current, self.bridge.current)

    def test_busy_batch_wakes_after_turn_finishes(self):
        connection = self.connect()
        self.bridge.start()
        self.cli._agent_running = True
        self.deliver(connection, "Pending batch")
        self.assertTrue(self.cli._pending_input.empty())
        self.cli._agent_running = False
        wait_for(lambda: not self.cli._pending_input.empty())
        self.assertTrue(self.cli._pending_input.get_nowait().startswith(bridge_module.WAKE))
        self.assertTrue(self.cli._interrupt_queue.empty())
        self.assertIn("Pending batch", self.bridge.context(session_id="original")["context"])

    def test_bounded_buffer_rejects_without_losing_admitted_input(self):
        connection = self.connect()
        self.deliver(connection, "Accepted batch")
        self.deliver(connection, "x" * bridge_module.MAX_PENDING_BYTES)
        self.assertEqual(connection.pending, ["Accepted batch"])
        wait_for(lambda: self.replies_path.exists() and '"accepted": false' in self.replies_path.read_text())

    def test_json_expansion_crosses_pipe_without_stopping_delivery(self):
        connection = self.connect()
        grant = "[[pii:00000000-0000-4000-8000-000000000000]]"
        # A permitted repeated email is replaced by a sharing token after the
        # request-size check. Its record fits 1 MiB, but the native JSON wrapper
        # adds another level of escaping. Exercise the real child pipe reader.
        stored = (grant + " ") * 20500 + "\u0001" * 19000
        envelope = json.dumps({"messages": [{"content": stored}]}, ensure_ascii=False)
        event = {"type": "test_delivery", "id": str(uuid.uuid4()), "content": envelope}
        self.assertLess(len(envelope.encode()), 1024 * 1024)
        self.assertGreater(len(json.dumps(event).encode()), 1024 * 1024)
        connection.send(event)
        wait_for(lambda: connection.pending or connection.closed.is_set())
        self.assertFalse(connection.closed.is_set())
        self.assertEqual(connection.pending, [envelope])
        wait_for(lambda: '"accepted": true' in self.replies_path.read_text())

        # A complete, framed but over-budget payload is rejected without losing
        # admitted input or closing the connector. It can deliver again after
        # the model consumes the pending batch.
        connection.send({"type": "test_delivery", "id": str(uuid.uuid4()),
                         "content": "x" * (bridge_module.MAX_PENDING_BYTES + 1)})
        wait_for(lambda: '"accepted": false' in self.replies_path.read_text())
        self.assertFalse(connection.closed.is_set())
        self.assertEqual(connection.pending, [envelope])
        self.assertIn(envelope, self.bridge.context(session_id="original")["context"])
        connection.send({"type": "test_delivery", "id": str(uuid.uuid4()), "content": "Next batch"})
        wait_for(lambda: connection.pending == ["Next batch"])
        self.assertFalse(connection.closed.is_set())

    def test_long_unicode_title_fits_connector_decoder_limit(self):
        self.cli._pending_title = "\U0001f600\u4e2d" * 5000
        connection = self.connect()
        wait_for(lambda: self.replies_path.exists() and '"session_info"' in self.replies_path.read_text())
        frame = next(line for line in self.replies_path.read_text().splitlines() if '"session_info"' in line)
        self.assertLess(len(frame.encode()), 16 * 1024)
        self.assertEqual(json.loads(frame)["name"], self.cli._pending_title[:100])
        self.assertFalse(connection.closed.is_set())

    def test_cleared_session_reports_no_attachment_and_rejects_input(self):
        connection = self.connect()
        self.bridge._receive(connection, {"type": "context", "state": "skipped", "content": ""})
        self.assertIn("no selected identity", self.bridge.status())
        self.assertNotIn("attached", self.bridge.status())
        self.deliver(connection, "Must not be admitted")
        self.assertFalse(connection.pending)
        self.assertIsNone(self.bridge.context(session_id="original"))

    def test_failure_requires_explicit_reconnect_and_preserves_session(self):
        old = self.connect()
        self.deliver(old, "Pending before failure")
        old.process.kill()
        wait_for(lambda: old.closed.is_set())
        self.assertIsNone(self.bridge.context(session_id="original"))
        self.assertIs(old, self.bridge._sync())
        self.bridge.reconnect()
        self.assertIsNot(old, self.bridge.current)
        self.assertEqual(self.bridge.current.session_id, "original")
        self.assertNotIn("Pending before failure", self.bridge.context(session_id="original")["context"])

    def test_shutdown_and_unload_close_children(self):
        connection = self.connect()
        self.bridge.close()
        self.assertTrue(connection.closed.is_set())
        self.assertIsNotNone(connection.process.poll())
        self.assertIsNone(self.bridge._sync())

    def test_observation_failure_can_reconnect_without_reloading_plugin(self):
        old = self.connect()
        with patch.object(self.bridge, "_name", side_effect=BrokenPipeError("connector exited")):
            self.bridge.start()
            wait_for(lambda: old.closed.is_set())
        self.assertFalse(self.bridge.stopped.is_set())
        self.assertIn("reconnect", self.bridge.status())
        self.bridge.reconnect()
        self.assertIsNot(self.bridge.current, old)
        self.assertFalse(self.bridge.current.closed.is_set())

    def test_effective_terminal_environment_takes_precedence(self):
        with patch.dict(os.environ, {"TERMINAL_ENV": "docker"}):
            self.assertIsNone(self.bridge._sync())
            self.assertIn("local terminal backend", self.bridge.status())
        self.cli.config["terminal"] = {"env_type": "docker"}
        self.assertIsNone(self.bridge._sync(force=True))

    def test_unsupported_backends_and_rotating_compaction_do_not_start(self):
        self.cli.config["terminal"]["backend"] = "docker"
        self.assertIsNone(self.bridge._sync())
        self.assertIn("local terminal backend", self.bridge.status())
        self.cli.config["terminal"]["backend"] = "local"
        self.cli.config["compression"] = {"in_place": False}
        self.assertIsNone(self.bridge._sync(force=True))
        self.assertIn("compression.in_place", self.bridge.status())


if __name__ == "__main__":
    unittest.main()
