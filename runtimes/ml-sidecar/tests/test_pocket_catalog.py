"""Pocket catalog: the voice allow-list, licences, the file table and the RAM recommendation."""
import pytest

from jarvis_sidecar import pocket
from jarvis_sidecar.pocket import (
    CREDIT, POCKET_MODELS, POCKET_VOICES, REPO, REV_TOKENIZER_DISTILLED, REV_TOKENIZER_ENGLISH, REV_WEIGHTS,
    file_table, fits_memory, model_by_id, recommend,
)

EXPECTED = {"anna", "azelma", "charles", "eponine", "eve", "fantine", "george", "jane", "mary", "michael", "javert", "marius"}


def test_voice_allow_list_is_exactly_the_twelve_licensed_voices():
    assert set(POCKET_VOICES) == EXPECTED
    assert len(POCKET_VOICES) == 12


@pytest.mark.parametrize("name", ["cosette", "jean", "giovanni", "lola", "juergen", "rafael", "alba"])
def test_excluded_voices_are_never_offered(name):
    assert name not in POCKET_VOICES
    with pytest.raises(ValueError):
        pocket.voice_file("english", name)


def test_every_voice_has_a_commercial_safe_licence_and_there_is_a_credit_line():
    assert {POCKET_VOICES[v] for v in EXPECTED} == {"CC BY 4.0", "CC0"}
    assert {v for v, lic in POCKET_VOICES.items() if lic == "CC0"} == {"javert", "marius"}
    assert "Kyutai" in CREDIT and "CC BY 4.0" in CREDIT and "VCTK" in CREDIT and "CC0" in CREDIT


def test_default_voice_is_eve_and_piper_is_the_default_engine():
    assert pocket.DEFAULT_VOICE == "eve"
    assert pocket.DEFAULT_MODEL == "english"
    assert pocket.ENGINES[0] == "piper"


def test_file_table_uses_only_the_open_repo_at_pinned_revisions():
    files = file_table("english_2m_2026-10", "eve")
    assert [f.path for f in files] == [
        "languages/english_2m_2026-10/model.safetensors",
        "languages/english_2m_2026-10/tokenizer.model",
        "languages/english_2m_2026-10/embeddings/eve.safetensors",
    ]
    assert [f.revision for f in files] == [REV_WEIGHTS, REV_TOKENIZER_DISTILLED, REV_WEIGHTS]
    assert REPO == "kyutai/pocket-tts-without-voice-cloning"  # never the gated repo
    std = file_table("english", "javert")
    assert std[1].path == "languages/english/tokenizer.json" and std[1].revision == REV_TOKENIZER_ENGLISH


def test_models_are_the_three_documented_ones():
    assert [(m.id, m.disk_mb, m.ram_mb) for m in POCKET_MODELS] == [
        ("english", 219, 1100), ("english_7m_2026-10", 66, 600), ("english_2m_2026-10", 47, 500),
    ]
    with pytest.raises(ValueError):
        model_by_id("english_18m_2026-10")


@pytest.mark.parametrize("available_mb,expected", [
    (900, "english_2m_2026-10"),   # nothing fits: Small
    (1800, "english_2m_2026-10"),
    (2700, "english_7m_2026-10"),  # 0.6 GB + 2 GB headroom fits, 1.1 GB does not
    (3200, "english"),
    (8000, "english"),
])
def test_recommendation_is_the_largest_model_that_fits_with_headroom(available_mb, expected):
    assert recommend(available_mb) == expected


def test_fits_memory_includes_the_two_gigabyte_headroom():
    std = model_by_id("english")
    assert fits_memory(std, 3148) and not fits_memory(std, 3147)
