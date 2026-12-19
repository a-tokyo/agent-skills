"""Offline tests for gate_common.py: the data-split reader and the tree hash.

Fixtures (fake `claude`, fake adapters, temp workspaces) are in helpers.py. No network, no credentials.

    python3 -B -m unittest discover -s <skill>/tests -v
"""

from __future__ import annotations

import unittest

from helpers import NATIVE_WINDOWS, SCRIPTS, TempWorkspace, as_native_windows
import gate_common  # noqa: E402  (on sys.path through helpers)


class DataSplitReaderTest(TempWorkspace):
    def read(self, text: str) -> gate_common.DataSplit:
        path = self.ws / "data-split.yaml"
        path.write_text(text)
        return gate_common.read_data_split(path)

    def test_flow_and_block_lists(self) -> None:
        self.assertEqual(self.read("plugin_eval: [a, 'b', \"c\"]  # note\n").plugin_eval, ["a", "b", "c"])
        split = self.read("plugin_eval_available: 0\nplugin_eval:\n  # comment\n  - gold-01\n  - \"gold-02\"\nnext: 1\n")
        self.assertEqual((split.plugin_eval, split.plugin_eval_available), (["gold-01", "gold-02"], 0))

    def test_rejects_shapes_it_does_not_read(self) -> None:
        self.assertIn("list of case names", self.read("plugin_eval:\n  cases: [a, b]\n").plugin_eval_error)
        self.assertIn("mapping", self.read("plugin_eval: {cases: [a, b]}\n").plugin_eval_error)
        self.assertIn("scalar", self.read("plugin_eval: not_scaffolded\n").plugin_eval_error)
        self.assertIn("twice", self.read("plugin_eval: [a, a]\n").plugin_eval_error)
        self.assertEqual(self.read("plugin_eval_available: manual\n").plugin_eval_available, "manual")

    def test_double_quoted_names_are_json_decoded(self) -> None:
        self.assertEqual(self.read('plugin_eval: ["gold-\\u00e9", "a\\"b", "plain"]\n').plugin_eval,
                         ["gold-é", 'a"b', "plain"])
        self.assertEqual(self.read("plugin_eval:\n  - 'it''s'\n  - \"x\\\\y\"\n").plugin_eval, ["it's", "x\\y"])

    def test_flow_lists_split_only_outside_quotes(self) -> None:
        split = self.read('training: ["input/request, urgent.md", \'b, c\', d]\nplugin_eval: [a]\n')
        self.assertEqual(split.gold["training"], ["input/request, urgent.md", "b, c", "d"])
        split = self.read("training: ['input/customer''s brief.md']\nplugin_eval: [a]\n")
        self.assertEqual(split.gold["training"], ["input/customer's brief.md"])
        self.assertIn("unclosed quote", self.read('training: ["a, b]\nplugin_eval: [a]\n').gold_error)

    def test_non_ascii_case_names_round_trip_through_write_and_read(self) -> None:
        path = self.ws / "data-split.yaml"
        cases = ["gold-é", "naïve-02", "日本-03", "plain-04"]
        gate_common.write_gate_cases(path, cases, 0, "plugin/evals", "probe exit code")
        self.assertIn('"gold-\\u00e9"', path.read_text(), "written as JSON escapes")
        self.assertEqual(gate_common.read_data_split(path).plugin_eval, cases)

    def test_gold_standards_are_recorded_by_any_split_key(self) -> None:
        self.assertFalse(self.read("training: []\nplugin_eval: [a]\n").gold_recorded)
        self.assertTrue(self.read("test: [input/g1.md]\nplugin_eval: [a]\n").gold_recorded)
        self.assertTrue(self.read("all_cases:\n  - input/g1.md\nplugin_eval: [a]\n").gold_recorded)


class TreeHashTest(TempWorkspace):
    def test_hash_covers_paths_and_contents_but_not_caches(self) -> None:
        (self.ws / "a").mkdir()
        (self.ws / "a" / "x.md").write_text("one")
        first = gate_common.tree_sha256(self.ws)
        (self.ws / "a" / "__pycache__").mkdir()
        (self.ws / "a" / "__pycache__" / "x.cpython-312.pyc").write_bytes(b"\0")
        (self.ws / ".DS_Store").write_bytes(b"\0")
        self.assertEqual(gate_common.tree_sha256(self.ws), first)
        (self.ws / "a" / "x.md").write_text("two")
        self.assertNotEqual(gate_common.tree_sha256(self.ws), first)
        (self.ws / "a" / "x.md").write_text("one")
        (self.ws / "a" / "x.md").rename(self.ws / "a" / "y.md")
        self.assertNotEqual(gate_common.tree_sha256(self.ws), first, "a rename changes the hash")

    def test_hash_covers_the_executable_bit(self) -> None:
        script = self.ws / "scripts" / "run.sh"
        script.parent.mkdir()
        script.write_text("#!/bin/sh\necho ok\n")
        script.chmod(0o755)
        first = gate_common.tree_sha256(self.ws)
        script.chmod(0o644)
        self.assertNotEqual(gate_common.tree_sha256(self.ws), first, "a chmod-only change changes the hash")
        script.chmod(0o755)
        self.assertEqual(gate_common.tree_sha256(self.ws), first)



class EvalFingerprintTest(TempWorkspace):
    """Round-5 review L2: what a reused Phase 4 metric was scored with."""

    def test_it_covers_the_scorers_the_split_and_each_gold_case_with_its_reference(self) -> None:
        evaluation = self.ws / "work" / "evaluation"
        evaluation.mkdir(parents=True)
        (evaluation / "evaluate.sh").write_text("echo METRIC overall_score=1\n")
        (evaluation / "data-split.yaml").write_text(
            'all_cases: ["input/gold/input-01.md", "input/gold/input-02.md"]\ntraining: ["input/gold/input-01.md"]\n')
        gold = self.ws / "input" / "gold"
        gold.mkdir(parents=True)
        for name in ("input-01.md", "output-01.md", "input-02.md", "output-02.md", "notes.md"):
            (gold / name).write_text(name)
        seen = {gate_common.eval_sha256(self.ws)}

        def changed(why: str) -> None:
            now = gate_common.eval_sha256(self.ws)
            self.assertNotIn(now, seen, why)
            seen.add(now)

        (gold / "notes.md").write_text("not a case")
        self.assertIn(gate_common.eval_sha256(self.ws), seen, "a file no case names is not an evaluation input")
        (gold / "output-02.md").write_text("a new reference")
        changed("a gold reference")
        (gold / "input-01.md").write_text("a new input")
        changed("a gold input")
        (evaluation / "evaluate.sh").chmod(0o755)
        changed("evaluate.sh's mode")
        (evaluation / "evaluate-checks.sh").write_text("exit 0\n")
        changed("an evaluate-checks.sh")
        (evaluation / "judges.yaml").write_text("judges: []\n")
        changed("judges.yaml")
        (evaluation / "data-split.yaml").write_text(
            'all_cases: ["input/gold/input-01.md", "input/gold/input-02.md"]\ntraining: ["input/gold/input-02.md"]\n')
        changed("a rotated held-out case")
        (evaluation / "data-split.yaml").write_text(
            (evaluation / "data-split.yaml").read_text() + "plugin_eval: [x]  # gate cases, not a split list\n")
        self.assertIn(gate_common.eval_sha256(self.ws), seen, "the gate's plugin_eval is not a Phase 4 input")


class NativeWindowsTest(TempWorkspace):
    def test_gate_and_check_gate_exit_early_with_one_message(self) -> None:
        for script in ("gate.py", "check_gate.py"):
            with self.subTest(script=script):
                out = as_native_windows(SCRIPTS / script)
                self.assertEqual((out.returncode, out.stderr.strip()), (1, NATIVE_WINDOWS))


if __name__ == "__main__":
    unittest.main()
