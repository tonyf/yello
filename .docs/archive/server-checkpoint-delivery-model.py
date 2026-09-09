"""Exploratory protocol model, not production code or a distributed-system proof.

Run: python3 .docs/explanation/server-checkpoint-delivery-model.py
Server methods represent atomic PostgreSQL transactions. `issued` is an oracle
for authentic receipt tokens (a production implementation could sign tokens).
Native delivery is deliberately outside those transactions.
"""

from dataclasses import dataclass
import random
import unittest


@dataclass(frozen=True)
class Token:
    generation: int
    epoch: int
    owner: str
    start: int
    end: int
    attempt: int


class Delivery:
    def __init__(self, records=("in", "in", "in"), start=0):
        self.records = list(records)
        self.cursor = start
        self.baseline = start
        self.generation = self.epoch = 1
        self.owner = "A"
        self.paused = False
        self.now = self.until = self.attempts = self.serial = 0
        self.pending = None
        self.issued = set()
        self.acknowledged = set()
        self.observed = []

    def reserve(self, owner):
        if owner != self.owner or self.paused or self.now < self.until:
            return None
        # Only the server can advance over validated, non-deliverable records.
        while self.cursor < len(self.records) and self.records[self.cursor] in ("out", "control"):
            self.cursor += 1
        if self.cursor == len(self.records) or self.records[self.cursor] == "bad" or self.attempts >= 3:
            return None
        self.serial += 1
        token = Token(self.generation, self.epoch, owner, self.cursor, self.cursor + 1, self.serial)
        self.issued.add(token)
        self.pending = token
        self.attempts += 1
        self.until = self.now + 10
        return token

    def native_write(self, token):
        # An already-started external write cannot be fenced by PostgreSQL.
        self.observed.append(token)

    def ack(self, token):
        if token not in self.issued:
            return "invalid"
        if (token.generation, token.epoch, token.owner) != (self.generation, self.epoch, self.owner):
            return "stale"
        if token.end <= self.cursor:
            return "already_advanced"
        if token.start != self.cursor:
            return "gap"
        self.acknowledged.add(token.start)
        self.cursor = token.end
        self.pending = None
        self.until = self.attempts = 0
        return "advanced"

    def move(self, owner, force=False):
        if self.pending and not force:
            return False
        self.owner = owner
        self.epoch += 1
        self.pending = None
        # Budget/cooldown follow the message across forced handoffs.
        return True

    def restart(self):
        # No local journal or local buffered messages are authoritative.
        pass

    def invariant(self):
        assert self.baseline <= self.cursor <= len(self.records)
        for position in range(self.baseline, self.cursor):
            assert self.records[position] in ("out", "control") or position in self.acknowledged


class ProtocolTests(unittest.TestCase):
    def test_crash_before_write_replays_without_advancing(self):
        d = Delivery()
        first = d.reserve("A")
        d.restart()
        self.assertEqual(d.cursor, 0)
        self.assertIsNone(d.reserve("A"))
        d.now = 10
        second = d.reserve("A")
        self.assertEqual((first.start, first.end), (second.start, second.end))

    def test_lost_ack_response_is_idempotent(self):
        d = Delivery()
        token = d.reserve("A")
        d.native_write(token)
        self.assertEqual(d.ack(token), "advanced")
        d.restart()
        self.assertEqual(d.ack(token), "already_advanced")
        self.assertEqual(d.cursor, 1)

    def test_hook_and_push_compete_for_one_reservation(self):
        d = Delivery()
        self.assertIsNotNone(d.reserve("A"))
        self.assertIsNone(d.reserve("A"))

    def test_delayed_ack_for_previous_attempt_still_completes(self):
        d = Delivery()
        old = d.reserve("A")
        d.now = 10
        d.reserve("A")
        self.assertEqual(d.ack(old), "advanced")

    def test_handoff_does_not_reset_cursor_and_rejects_old_ack(self):
        d = Delivery()
        old = d.reserve("A")
        self.assertFalse(d.move("B"))
        self.assertTrue(d.move("B", force=True))
        self.assertEqual(d.ack(old), "stale")
        self.assertEqual(d.cursor, 0)
        d.now = 10
        self.assertEqual(d.reserve("B").start, 0)

    def test_native_write_can_finish_after_handoff(self):
        d = Delivery()
        old = d.reserve("A")
        d.move("B", force=True)
        d.now = 10
        new = d.reserve("B")
        d.native_write(new)
        d.native_write(old)
        self.assertEqual([t.start for t in d.observed], [0, 0])
        self.assertEqual(d.ack(old), "stale")
        self.assertEqual(d.ack(new), "advanced")

    def test_filtering_cannot_cross_unacknowledged_input(self):
        d = Delivery(("out", "control", "in", "out", "in"))
        token = d.reserve("A")
        self.assertEqual(d.cursor, 2)
        self.assertIsNone(d.reserve("A"))
        d.ack(token)
        self.assertEqual(d.reserve("A").start, 4)
        d.invariant()

    def test_malformed_record_blocks_and_is_not_skipped(self):
        d = Delivery(("out", "bad", "in"))
        self.assertIsNone(d.reserve("A"))
        self.assertEqual(d.cursor, 1)

    def test_forged_future_ack_cannot_skip_work(self):
        d = Delivery()
        token = d.reserve("A")
        forged = Token(token.generation, token.epoch, token.owner, 0, 3, token.attempt)
        self.assertEqual(d.ack(forged), "invalid")
        self.assertEqual(d.cursor, 0)

    def test_generation_change_rejects_old_ack(self):
        d = Delivery()
        token = d.reserve("A")
        d.generation += 1
        self.assertEqual(d.ack(token), "stale")

    def test_pause_accepts_existing_ack_but_blocks_new_offers(self):
        d = Delivery()
        token = d.reserve("A")
        d.paused = True
        self.assertEqual(d.ack(token), "advanced")
        self.assertIsNone(d.reserve("A"))

    def test_budget_survives_restart_and_forced_handoff(self):
        d = Delivery()
        for _ in range(3):
            self.assertIsNotNone(d.reserve(d.owner))
            d.restart()
            d.now += 10
            d.move("B" if d.owner == "A" else "A", force=True)
        self.assertIsNone(d.reserve(d.owner))
        self.assertEqual(d.cursor, 0)

    def test_initial_tail_is_not_recaptured_after_restart(self):
        d = Delivery(start=3)
        d.records.append("in")
        d.restart()
        self.assertEqual(d.reserve("A").start, 3)

    def test_chats_have_independent_progress(self):
        slow, fast = Delivery(), Delivery()
        slow.reserve("A")
        fast.ack(fast.reserve("A"))
        self.assertEqual((slow.cursor, fast.cursor), (0, 1))

    def test_random_interleavings_preserve_contiguous_progress(self):
        for seed in range(100):
            rng = random.Random(seed)
            d = Delivery(tuple(rng.choice(("in", "in", "out", "control")) for _ in range(30)))
            tokens = []
            for _ in range(500):
                action = rng.randrange(7)
                if action == 0:
                    token = d.reserve(d.owner)
                    if token:
                        tokens.append(token)
                elif action == 1 and tokens:
                    token = rng.choice(tokens)
                    d.native_write(token)
                    d.ack(token)
                elif action == 2:
                    d.now += rng.randrange(20)
                elif action == 3:
                    d.move("B" if d.owner == "A" else "A", force=bool(rng.randrange(2)))
                elif action == 4:
                    d.restart()
                elif action == 5:
                    d.paused = not d.paused
                else:
                    # Explicit operator retry; never changes message progress.
                    d.attempts = 0
                d.invariant()


if __name__ == "__main__":
    unittest.main(verbosity=2)
