"""Voice setup (P3-04, ADR-0007): read a few sentences, then say "Hey Jarvis"
a few times. Sentences check the mic and transcription and become negative
examples; the wake takes train the speaker verifier and set a personal
threshold. Pure: clips arrive as 16 kHz int16 bytes with what the runtime
measured (transcript, wake score)."""
import math
import struct

from jarvis_sidecar.enrollment import EnrollmentFlow, personal_threshold

SR = 16000


def tone(seconds, amplitude=6000):
    n = int(SR * seconds)
    return struct.pack(f"<{n}h", *(int(amplitude * math.sin(2 * math.pi * 220 * i / SR)) for i in range(n)))


def flow(**kw):
    return EnrollmentFlow(sentences=["One two three four five.", "Six seven eight."], wake_takes=2, **kw)


def test_walks_through_sentences_then_wake_takes():
    f = flow()
    p = f.prompt()
    assert (p["kind"], p["step"], p["total"], p["text"]) == ("sentence", 1, 4, "One two three four five.")
    r = f.on_utterance(tone(2.0), transcript="one two three four five", wake_score=0.0)
    assert r["status"] == "accepted" and r["heard"] == "one two three four five"
    f.on_utterance(tone(1.5), transcript="six seven eight", wake_score=0.0)
    p = f.prompt()
    assert (p["kind"], p["step"], p["take"], p["text"]) == ("wake", 3, 1, "Hey Jarvis")
    f.on_utterance(tone(0.9), transcript="hey jarvis", wake_score=0.97)
    r = f.on_utterance(tone(0.8), transcript="hey jarvis", wake_score=0.91)
    assert r["status"] == "accepted" and f.done
    assert len(f.positives) == 2 and len(f.negatives) == 2
    assert f.wake_scores == [0.97, 0.91]


def test_a_too_short_or_too_quiet_sentence_is_retried_with_a_reason():
    f = flow()
    r = f.on_utterance(tone(0.4), transcript="one", wake_score=0.0)
    assert r["status"] == "retry" and "longer" in r["reason"]
    r = f.on_utterance(tone(2.0, amplitude=40), transcript="", wake_score=0.0)
    assert r["status"] == "retry" and "quiet" in r["reason"]
    assert f.prompt()["step"] == 1


def test_a_wake_take_the_model_does_not_recognise_is_retried():
    f = flow()
    for _ in range(2):
        f.on_utterance(tone(2.0), transcript="x", wake_score=0.0)
    r = f.on_utterance(tone(0.8), transcript="hey travis", wake_score=0.05)
    assert r["status"] == "retry" and "Hey Jarvis" in r["reason"]
    assert f.prompt()["take"] == 1


def test_after_three_misses_the_take_is_kept_but_flagged_so_setup_never_traps_you():
    f = flow()
    for _ in range(2):
        f.on_utterance(tone(2.0), transcript="x", wake_score=0.0)
    for _ in range(2):
        assert f.on_utterance(tone(0.8), transcript="?", wake_score=0.05)["status"] == "retry"
    r = f.on_utterance(tone(0.8), transcript="?", wake_score=0.05)
    assert r["status"] == "accepted" and r.get("weak") is True
    assert f.weak_takes == 1


def test_personal_threshold_sits_below_your_own_takes_within_safe_bounds():
    assert personal_threshold([0.95, 0.9, 0.97]) == 0.68  # 0.75 x weakest take
    assert personal_threshold([0.2, 0.25]) == 0.3  # a quiet mic: never below the floor that setup itself accepts
    assert personal_threshold([0.6, 0.9]) == 0.45
    assert personal_threshold([1.0, 1.0]) == 0.75
    assert personal_threshold([]) == 0.5  # nothing learned: the model default


# --- EnrollmentSession: pairs clips with transcripts, scores, trains ---------

from jarvis_sidecar.enrollment import EnrollmentSession  # noqa: E402


class Harness:
    def __init__(self, scores=None):
        self.sent, self.trained, self.finished = [], [], []
        self.scores = list(scores or [])
        self.session = EnrollmentSession(
            flow(),
            send=self.sent.append,
            score=lambda pcm: self.scores.pop(0) if self.scores else 0.0,
            train=lambda pos, neg, scores: self.trained.append((len(pos), len(neg), scores)),
            on_finish=self.finished.append,
        )

    def enroll(self):
        return [m["enroll"] for m in self.sent]


def test_session_announces_the_first_prompt_on_start():
    h = Harness()
    h.session.start()
    assert h.enroll()[-1]["status"] == "prompt" and h.enroll()[-1]["prompt"]["text"] == "One two three four five."


def test_a_clip_waits_for_its_transcript_then_is_judged():
    h = Harness()
    h.session.start()
    h.session.on_clip(tone(2.0))
    assert len(h.sent) == 1, "nothing judged until the transcript arrives"
    h.session.on_transcript("one two three four five")
    last = h.enroll()[-1]
    assert last["status"] == "prompt" and last["result"]["status"] == "accepted"
    assert last["result"]["heard"] == "one two three four five"
    assert last["prompt"]["text"] == "Six seven eight."


def test_flush_judges_a_clip_whisper_heard_nothing_in():
    h = Harness()
    h.session.start()
    h.session.on_clip(tone(2.0, amplitude=40))
    h.session.flush()
    assert h.enroll()[-1]["result"]["status"] == "retry"


def test_wake_takes_are_scored_and_training_starts_when_done():
    h = Harness(scores=[0.95, 0.9])  # only wake takes are scored
    h.session.start()
    for clip, text in [(tone(2.0), "one two three four five"), (tone(1.5), "six seven eight"), (tone(0.8), "hey jarvis"), (tone(0.8), "hey jarvis")]:
        h.session.on_clip(clip)
        h.session.on_transcript(text)
    assert h.enroll()[-1]["status"] == "training"
    assert h.trained == [(2, 2, [0.95, 0.9])]
    h.session.trained(verifier="verifier.pkl", threshold=0.68)
    assert h.enroll()[-1] == {"status": "done", "threshold": 0.68, "weak_takes": 0}
    assert h.finished == [{"verifier": "verifier.pkl", "threshold": 0.68}]


def test_a_training_failure_is_reported_and_nothing_is_saved():
    h = Harness(scores=[0.95, 0.9])  # only wake takes are scored
    h.session.start()
    for clip, text in [(tone(2.0), "a b c d"), (tone(1.5), "e f g"), (tone(0.8), "hey"), (tone(0.8), "hey")]:
        h.session.on_clip(clip)
        h.session.on_transcript(text)
    h.session.failed("disk full")
    assert h.enroll()[-1] == {"status": "error", "message": "disk full"}
    assert h.finished == []
