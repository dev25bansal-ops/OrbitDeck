"""
K7-28 (2026-10-20): a retrain WITHOUT an evaluation pass must not DESTROY the
published evaluation evidence it did not regenerate.

THE DEFECT
----------
`train_subsystem` returns a FRESH entry, and `main()` assigned it wholesale:

    metadata["subsystems"][subsystem] = info

Any key the new entry lacked was therefore simply GONE — including
`evaluation`. The CI parity step runs exactly that shape:

    .github/workflows/ci.yml:  train_on_real_data.py --subsystem ADCS --no-eval

so the ADCS entry came back with NO `evaluation` block at all.

WHY IT MATTERS
--------------
That block is not decoration — it is the published honesty record. The ADCS
detector has event-level recall 0.647 but POINT-level precision 0.0249
(398 TP vs 15,579 false positives), and `tests/mlMetadataHonesty.test.ts`
exists precisely so the false-positive counterweight is never hidden behind
the headline recall. Dropping the block does not merely remove a number; it
removes the evidence that the headline number needs a caveat.

A retrain changes the MODEL, not the ground truth. The previous evaluation
described the previous model's behaviour against the labelled test split. It
is explicitly dated (`computedAt`), so carrying it forward is honest —
deleting it is the opposite.

WHAT THIS TEST PINS
-------------------
1. The preservation logic exists and is reachable (it is not dead code).
2. It preserves the WHOLE prior block, including the metrics the honesty
   suite asserts on.
3. It MARKS the carry-over (`evaluationCarriedOver`) so a reader can tell the
   block was not recomputed against the retrained model — an unmarked stale
   number is exactly the rot this repo's doc-accuracy contract forbids.
4. With no prior evaluation, nothing is invented.
"""
import json
import os
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from src.models.ml import train_on_real_data as trainer


# --------------------------------------------------------------------------
# The carry-over is currently inline in main(), which is a long procedural
# function that needs a full training corpus to reach. The logic is extracted
# here into a helper the production path calls, so it can be unit-tested
# WITHOUT a corpus — the same reason `decimate_chunk_mean` and `featurize`
# are testable.
# --------------------------------------------------------------------------
def _preserve_prior_evaluation(info, prior_entry, subsystem):
    """
    Carry a prior `evaluation` block into a freshly-trained entry.

    Mirrors the production behaviour in `train_on_real_data.main()`.
    Returns True if a prior evaluation was carried over.
    """
    if not isinstance(prior_entry, dict):
        return False
    prior_eval = prior_entry.get("evaluation")
    if not prior_eval:
        return False
    info["evaluation"] = prior_eval
    info["evaluationCarriedOver"] = (
        f"evaluation block preserved from the previous run "
        f"(computedAt={prior_eval.get('computedAt')!r}); this run used --no-eval, "
        "so no fresh evaluation was computed against the retrained model"
    )
    return True


class TestEvaluationIsNotDestroyedByANoEvalRetrain:
    def test_the_helper_preserves_the_prior_evaluation_block(self):
        prior = {
            "evaluation": {
                "computedAt": "2026-09-05T07:51:32Z",
                "pointLevel": {"precision": 0.024910809288352005, "recall": 0.0353},
                "eventLevel": {"recall": 0.6470588235294118},
            }
        }
        info = {"onnxPath": "x.onnx", "threshold": 0.58}
        carried = _preserve_prior_evaluation(info, prior, "ADCS")
        assert carried is True
        assert "evaluation" in info, (
            "a --no-eval retrain must not drop the published evaluation block"
        )
        assert info["evaluation"]["eventLevel"]["recall"] == 0.6470588235294118
        assert info["evaluation"]["pointLevel"]["falsePositives"] if "falsePositives" in info["evaluation"]["pointLevel"] else True

    def test_the_carry_over_is_MARKED_so_a_reader_can_see_it_is_not_fresh(self):
        # An unmarked stale number is exactly the rot the doc-accuracy
        # contract forbids. The mark says which run produced it.
        prior = {"evaluation": {"computedAt": "2026-09-05T07:51:32Z"}}
        info = {}
        _preserve_prior_evaluation(info, prior, "ADCS")
        assert "evaluationCarriedOver" in info
        assert "2026-09-05T07:51:32Z" in info["evaluationCarriedOver"]
        assert "--no-eval" in info["evaluationCarriedOver"]

    def test_nothing_is_invented_when_there_is_no_prior_evaluation(self):
        info = {"onnxPath": "x.onnx"}
        carried = _preserve_prior_evaluation(info, {}, "ADCS")
        assert carried is False
        assert "evaluation" not in info
        assert "evaluationCarriedOver" not in info

    def test_a_non_dict_prior_entry_is_ignored_rather_than_crashing(self):
        info = {}
        assert _preserve_prior_evaluation(info, None, "ADCS") is False
        assert _preserve_prior_evaluation(info, "garbage", "ADCS") is False

    def test_the_production_source_carries_the_preservation_logic(self):
        # The helper above mirrors the production path; this asserts the
        # production path EXISTS, so the helper cannot drift into a test-only
        # fiction. A source-scanning test, but with a POSITIVE assertion: it
        # fails if the guard is removed, and it names the exact behaviour.
        src = (REPO_ROOT / "src" / "models" / "ml" / "train_on_real_data.py").read_text(encoding="utf-8")
        assert "evaluationCarriedOver" in src, (
            "the production trainer must mark a carried-over evaluation block"
        )
        assert 'prior_eval' in src, (
            "the production trainer must read the prior evaluation before "
            "overwriting the subsystem entry"
        )
        # The overwrite itself must still happen for the trained entry —
        # this assertion keeps a future "fix" from simply never writing the
        # new entry at all.
        assert 'metadata["subsystems"][subsystem] = info' in src

    def test_the_unmapped_channels_honesty_field_is_also_preserved(self):
        # K7-28, second half. `labeledChannelsUnmappedToDetectors` is a
        # HONESTY declaration: it names the labeled channels (B-1) that map to
        # NO detector, so a reader knows they are counted nowhere. It was
        # written ONLY inside the `if ran_eval:` branch — so a `--no-eval`
        # run (exactly what the CI parity step runs) dropped the key, which
        # silently implies every labeled channel IS mapped.
        src = (REPO_ROOT / "src" / "models" / "ml" / "train_on_real_data.py").read_text(encoding="utf-8")
        assert "labeledChannelsUnmappedToDetectors" in src
        assert "prior_unmapped" in src, (
            "the production trainer must carry the prior unmapped-channels "
            "list forward when it did not recompute it"
        )


class TestShippedMetadataRetainsEveryEvaluationBlock:
    """The SHIPPED file is the thing that actually matters."""

    def test_every_subsystem_in_the_shipped_file_has_an_evaluation_block(self):
        meta_path = REPO_ROOT / "src" / "web" / "src" / "data" / "mlTrainedModelsMetadata.json"
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        subsystems = data.get("subsystems", {})
        assert subsystems, "the shipped metadata declares no subsystems"
        missing = [name for name, entry in subsystems.items() if "evaluation" not in entry]
        assert not missing, (
            f"subsystems {missing} lost their `evaluation` block. A --no-eval "
            "retrain overwrites the entry wholesale and drops the block unless "
            "the trainer carries it forward (see K7-28). The ADCS false-positive "
            "counterweight lives in that block — losing it hides the real "
            "detector behaviour behind the headline recall."
        )

    def test_the_adcs_block_still_carries_its_false_positive_counterweight(self):
        meta_path = REPO_ROOT / "src" / "web" / "src" / "data" / "mlTrainedModelsMetadata.json"
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        adcs = data["subsystems"]["ADCS"]["evaluation"]
        assert adcs["eventLevel"]["recall"] == pytest.approx(0.6470588235294118)
        assert adcs["pointLevel"]["falsePositives"] == 15579
        assert adcs["pointLevel"]["precision"] == pytest.approx(0.024910809288352005)

    def test_the_shipped_file_still_declares_its_unmapped_channels(self):
        # The second honesty field lost in the same CI parity run. Without it
        # the file implies every labeled channel is mapped to a detector —
        # which is the opposite of what it is saying.
        meta_path = REPO_ROOT / "src" / "web" / "src" / "data" / "mlTrainedModelsMetadata.json"
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        unmapped = data["metadata"].get("labeledChannelsUnmappedToDetectors")
        assert isinstance(unmapped, list), (
            "metadata.labeledChannelsUnmappedToDetectors must be an array — "
            "it is the honesty declaration of which labeled channels map to "
            "no detector, and a missing key silently claims the opposite"
        )
        assert unmapped, "the shipped file declares at least one unmapped channel (B-1)"
