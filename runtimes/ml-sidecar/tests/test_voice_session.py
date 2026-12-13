"""VoiceSessionCore (ADR-0006): the sidecar's turn-taking authority.

Pipecat frames and shell commands go in; the shared reducer decides; audio
effects hit an AudioPort and every transition goes to the shell as
{state, effects, event}. Pure: a fake port and a fake clock, no audio stack.
"""
import json

from jarvis_sidecar.voice_session import VoiceSessionCore


class FakeAudio:
    def __init__(self):
        self.calls = []

    def set_mic(self, open_):
        self.calls.append(("mic", open_))

    def speak(self, text):
        self.calls.append(("speak", text))

    def end_speech(self):
        self.calls.append(("end_speech",))

    def interrupt(self):
        self.calls.append(("interrupt",))


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def make(**kw):
    audio, sent, trace, clock = FakeAudio(), [], [], Clock()
    core = VoiceSessionCore(audio, sent.append, clock=clock, trace=trace.append, **kw)
    return core, audio, sent, trace, clock


def events(sent):
    return [m["event"]["type"] for m in sent]


def test_activate_opens_the_mic_and_tells_the_shell():
    core, audio, sent, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    assert core.state == "listening"
    assert audio.calls == [("mic", True)]
    assert sent == [{"state": "listening", "effects": ["start_capture"], "event": {"type": "activate", "source": "hotkey"}}]


def test_a_spoken_turn_maps_pipeline_frames_to_events_and_hands_the_transcript_to_the_shell():
    core, audio, sent, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_frame("VADUserStartedSpeakingFrame")
    core.on_frame("VADUserStoppedSpeakingFrame")
    core.on_frame("TranscriptionFrame", "what time is it")
    assert events(sent) == ["activate", "vad_speech_start", "vad_speech_end", "final_transcript"]
    assert sent[-1]["state"] == "thinking"
    assert sorted(sent[-1]["effects"]) == ["begin_generation", "stop_capture"]
    assert sent[-1]["event"]["text"] == "what time is it"
    assert audio.calls[-1] == ("mic", False), "mic closes once the turn is final"


def test_speak_streams_to_tts_and_the_first_chunk_is_the_first_token():
    core, audio, sent, _, _ = make()
    for e in ({"type": "activate", "source": "hotkey"}, {"type": "final_transcript", "text": "hi"}):
        core.on_event(e)
    core.on_command({"type": "speak", "text": "Hello "})
    core.on_command({"type": "speak", "text": "there."})
    assert ("speak", "Hello ") in audio.calls and ("speak", "there.") in audio.calls
    assert events(sent).count("llm_first_token") == 1
    assert core.state == "speaking"


def _speaking(core):
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_event({"type": "final_transcript", "text": "hi"})


def test_tts_done_waits_for_the_reply_to_be_flushed_through_the_speaker_not_a_gap():
    core, audio, sent, _, _ = make()
    _speaking(core)
    # A fast LLM: both sentences queued before any audio plays.
    core.on_command({"type": "speak", "text": "One. "})
    core.on_command({"type": "speak", "text": "Two."})
    core.on_frame("BotStartedSpeakingFrame")
    core.on_frame("BotStoppedSpeakingFrame")  # gap between sentences
    core.on_command({"type": "speak_end"})
    assert ("end_speech",) in audio.calls
    assert "tts_done" not in events(sent), "speak_end alone is not the end: 'Two.' is still queued"
    core.on_frame("BotStartedSpeakingFrame")
    core.on_frame("LLMFullResponseEndFrame")  # end marker left the speaker queue...
    assert "tts_done" not in events(sent), "...but the last sentence is still playing"
    core.on_frame("BotStoppedSpeakingFrame")
    assert events(sent)[-1] == "tts_done"
    assert core.state == "idle"


def test_flush_after_the_audio_already_drained_finishes_the_turn():
    core, _, sent, _, _ = make()
    _speaking(core)
    core.on_command({"type": "speak", "text": "Done."})
    core.on_frame("BotStartedSpeakingFrame")
    core.on_frame("BotStoppedSpeakingFrame")
    core.on_command({"type": "speak_end"})
    core.on_frame("LLMFullResponseEndFrame")
    assert events(sent)[-1] == "tts_done"
    assert core.state == "idle"


def test_a_reply_that_produces_no_audio_still_finishes_instead_of_sticking_in_speaking():
    core, _, sent, _, _ = make()
    _speaking(core)
    core.on_command({"type": "speak", "text": "**"})  # markdown only: Piper voices nothing
    core.on_command({"type": "speak_end"})
    core.on_frame("LLMFullResponseEndFrame")
    assert events(sent)[-1] == "tts_done"
    assert core.state == "idle"


def test_whitespace_only_chunks_are_not_a_first_token():
    core, audio, sent, _, _ = make()
    _speaking(core)
    core.on_command({"type": "speak", "text": "  \n"})
    core.on_command({"type": "speak_end"})
    assert "llm_first_token" not in events(sent)
    assert events(sent)[-1] == "llm_done"


def test_the_flush_marker_only_counts_while_speaking():
    core, _, sent, _, _ = make()
    core.on_frame("LLMFullResponseEndFrame")
    assert sent == []


def test_a_reply_with_no_text_ends_as_llm_done():
    core, audio, sent, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_event({"type": "final_transcript", "text": "add milk"})
    core.on_command({"type": "speak_end"})
    assert events(sent)[-1] == "llm_done"
    assert core.state == "idle"
    assert ("end_speech",) not in audio.calls


def test_user_speech_while_speaking_is_ignored_by_default_no_echo_barge_in():
    core, audio, sent, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_event({"type": "final_transcript", "text": "hi"})
    core.on_command({"type": "speak", "text": "Talking."})
    core.on_frame("VADUserStartedSpeakingFrame")
    assert core.state == "speaking"
    assert ("interrupt",) not in audio.calls


def test_spoken_barge_in_when_enabled_interrupts_tts_and_listens():
    core, audio, sent, _, _ = make(barge_in=True)
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_event({"type": "final_transcript", "text": "hi"})
    core.on_command({"type": "speak", "text": "Talking."})
    assert audio.calls[-2:] == [("mic", True), ("speak", "Talking.")], "mic stays open while speaking for barge-in"
    core.on_frame("VADUserStartedSpeakingFrame")
    assert events(sent)[-1] == "barge_in"
    assert core.state == "listening"
    assert ("interrupt",) in audio.calls


def test_explicit_barge_in_from_the_shell_works_without_the_mic_option():
    core, audio, sent, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_event({"type": "final_transcript", "text": "hi"})
    core.on_command({"type": "speak", "text": "Talking."})
    core.on_event({"type": "barge_in"})
    assert ("interrupt",) in audio.calls
    assert core.state == "listening"
    assert audio.calls[-1] == ("mic", True)


def test_speech_for_a_cancelled_turn_is_dropped():
    core, audio, sent, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_event({"type": "final_transcript", "text": "hi"})
    core.on_event({"type": "cancel"})
    core.on_command({"type": "speak", "text": "late tokens"})
    assert ("speak", "late tokens") not in audio.calls
    assert core.state == "idle"


def test_frames_outside_their_state_are_ignored():
    core, _, sent, _, _ = make()
    core.on_frame("TranscriptionFrame", "background chatter")  # idle: mic gated anyway
    core.on_frame("VADUserStoppedSpeakingFrame")
    assert sent == []


def test_every_event_is_traced_at_the_moment_it_happens_with_text_redacted():
    core, _, _, trace, clock = make()
    clock.t = 1.0
    core.on_event({"type": "activate", "source": "hotkey"})
    clock.t = 2.5
    core.on_frame("TranscriptionFrame", "my secret plan")
    rows = [json.loads(line) for line in trace]
    assert [r["at"] for r in rows] == [1000.0, 2500.0]
    assert rows[1]["event"] == {"type": "final_transcript"}
    assert "secret" not in "".join(trace)


def test_a_pipeline_error_ends_the_turn_and_reaches_the_shell():
    # e.g. Whisper failing to load a GPU library mid-turn: must not hang in "listening".
    core, audio, sent, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_frame("ErrorFrame", "WhisperSTTService#0: transcription failed: Library cublas64_12.dll is not found")
    last = sent[-1]
    assert last["state"] == "idle" and "play_error" in last["effects"]
    assert last["event"]["type"] == "error" and last["event"]["code"] == "pipeline_error"
    assert "transcription failed" in last["event"]["message"]
    assert audio.calls[-1] == ("mic", False)


def test_a_pipeline_error_while_idle_is_still_reported():
    core, _, sent, _, _ = make()
    core.on_frame("ErrorFrame", "TTS failed")
    assert sent[-1]["event"]["code"] == "pipeline_error"


# --- wake word + voice setup hooks (P3-04) -----------------------------------

class FakeEnroller:
    def __init__(self):
        self.transcripts, self.started, self.cancelled = [], 0, 0

    def start(self):
        self.started += 1

    def cancel(self):
        self.cancelled += 1

    def on_transcript(self, text):
        self.transcripts.append(text)


def test_wake_activates_only_when_armed_idle_and_not_in_setup():
    core, audio, sent, _, _ = make()
    core.on_wake()
    assert sent == [], "wake word off by default"
    core.on_command({"type": "set_wake_word", "enabled": True})
    assert sent[-1] == {"profile": {"wake_word": True}}
    core.on_wake()
    assert sent[-1]["event"] == {"type": "activate", "source": "wake_word"}
    assert core.state == "listening"
    core.on_wake()  # already listening: ignored
    assert [m for m in sent if "event" in m][-1]["event"]["type"] == "activate"
    assert len([m for m in sent if "event" in m]) == 1


def test_setup_keeps_the_mic_open_and_routes_transcripts_away_from_chat():
    core, audio, sent, _, _ = make()
    enroller = FakeEnroller()
    core.enroller = enroller
    core.on_command({"type": "enroll_start"})
    assert enroller.started == 1 and audio.calls[-1] == ("mic", True)
    core.on_frame("TranscriptionFrame", "the quick brown fox")
    assert enroller.transcripts == ["the quick brown fox"]
    assert core.state == "idle" and not any("event" in m for m in sent), "no chat turn"
    core.on_wake()
    assert not any("event" in m for m in sent), "the wake word is ignored during setup"
    core.on_command({"type": "enroll_cancel"})
    assert enroller.cancelled == 1 and audio.calls[-1] == ("mic", False)


def test_setup_needs_the_voice_stack_and_an_idle_session():
    core, _, sent, _, _ = make()
    core.on_command({"type": "enroll_start"})
    assert sent[-1] == {"enroll": {"status": "error", "message": "Voice setup needs the local voice stack."}}
    core.enroller = FakeEnroller()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_command({"type": "enroll_start"})
    assert sent[-1]["enroll"]["status"] == "error" and core.enroller.started == 0


def test_do_not_disturb_silences_the_wake_word_but_not_the_hotkey():
    core, _, sent, _, _ = make()
    core.on_command({"type": "set_wake_word", "enabled": True})
    core.on_command({"type": "set_dnd", "enabled": True})
    core.on_wake()
    assert core.state == "idle", "wake word ignored in do not disturb"
    core.on_event({"type": "activate", "source": "hotkey"})
    assert core.state == "listening", "an explicit hotkey press still works"
    core.on_event({"type": "cancel"})
    core.on_command({"type": "set_dnd", "enabled": False})
    core.on_wake()
    assert core.state == "listening"


# ---- conversation mode: keep listening after a reply, hang up after silence ----------------


def converse(**kw):
    core, audio, sent, trace, clock = make(conversation_timeout_s=20.0, **kw)
    return core, audio, sent, clock


def finish_reply(core, text="Hello."):
    core.on_command({"type": "speak", "text": text})
    core.on_frame("BotStartedSpeakingFrame")
    core.on_command({"type": "speak_end"})
    core.on_frame("LLMFullResponseEndFrame")
    core.on_frame("BotStoppedSpeakingFrame")


def say(core, text="hi there"):
    core.on_frame("VADUserStartedSpeakingFrame")
    core.on_frame("VADUserStoppedSpeakingFrame")
    core.on_frame("TranscriptionFrame", text)


def test_after_a_spoken_reply_it_listens_again_without_a_wake_word():
    core, audio, sent, _ = converse()
    core.on_event({"type": "activate", "source": "wake_word"})
    say(core)
    assert core.state == "thinking"
    finish_reply(core)
    assert core.state == "listening"
    assert audio.calls[-1] == ("mic", True)
    assert {"type": "activate", "source": "conversation"} in [m["event"] for m in sent if "event" in m]
    # and a second turn works the same way
    say(core, "and another thing")
    assert core.state == "thinking"
    finish_reply(core, "Sure.")
    assert core.state == "listening"


def test_it_hangs_up_after_the_inactivity_timeout_and_closes_the_mic():
    core, audio, sent, clock = converse()
    core.on_event({"type": "activate", "source": "hotkey"})
    say(core)
    finish_reply(core)
    clock.t += 19.0
    core.tick()
    assert core.state == "listening"
    clock.t += 2.0
    core.tick()
    assert core.state == "idle"
    assert audio.calls[-1] == ("mic", False)
    core.tick()  # idle: nothing more happens
    assert core.state == "idle"


def test_someone_mid_sentence_is_not_hung_up_on():
    core, _, _, clock = converse()
    core.on_event({"type": "activate", "source": "hotkey"})
    say(core)
    finish_reply(core)
    core.on_frame("VADUserStartedSpeakingFrame")
    clock.t += 60.0
    core.tick()
    assert core.state == "listening"
    core.on_frame("VADUserStoppedSpeakingFrame")
    core.on_frame("TranscriptionFrame", "sorry, a long thought")
    assert core.state == "thinking"


def test_silence_in_a_conversation_does_not_end_it_early():
    core, _, _, clock = converse()
    core.on_event({"type": "activate", "source": "hotkey"})
    say(core)
    finish_reply(core)
    core.on_frame("VADUserStartedSpeakingFrame")
    core.on_frame("VADUserStoppedSpeakingFrame")
    core.on_frame("TranscriptionFrame", "   ")  # a cough: nothing recognised
    assert core.state == "listening"
    clock.t += 21.0
    core.tick()
    assert core.state == "idle"


def test_cancel_or_sleep_ends_the_conversation_for_good():
    for ending in ({"type": "cancel"}, {"type": "sleep"}):
        core, _, _, _ = converse()
        core.on_event({"type": "activate", "source": "hotkey"})
        core.on_event(ending)
        assert core.state == "idle"
        core.on_event({"type": "activate", "source": "hotkey"})
        say(core)
        finish_reply(core)
        assert core.state == "listening", "a fresh activation starts a fresh conversation"


def test_errors_and_do_not_disturb_end_the_conversation():
    core, _, _, _ = converse()
    core.on_event({"type": "activate", "source": "hotkey"})
    say(core)
    core.on_event({"type": "error", "code": "x", "message": "boom"})
    assert core.state == "idle"
    core2, _, _, _ = converse()
    core2.on_event({"type": "activate", "source": "hotkey"})
    say(core2)
    core2.on_command({"type": "set_dnd", "enabled": True})
    finish_reply(core2)
    assert core2.state == "idle", "do not disturb stops the listening loop"


def test_without_a_timeout_the_old_one_shot_behaviour_remains():
    core, _, _, _, _ = make()
    core.on_event({"type": "activate", "source": "hotkey"})
    say(core)
    finish_reply(core)
    assert core.state == "idle"


def test_talking_over_jarvis_needs_a_sustained_voice_not_a_blip():
    core, audio, _, clock = converse(barge_in=True, barge_confirm_s=0.6)
    core.on_event({"type": "activate", "source": "hotkey"})
    say(core)
    core.on_command({"type": "speak", "text": "A long answer."})
    core.on_frame("BotStartedSpeakingFrame")
    assert core.state == "speaking"
    core.on_frame("VADUserStartedSpeakingFrame")
    clock.t += 0.3
    core.tick()
    assert core.state == "speaking", "too short to count as an interruption"
    core.on_frame("VADUserStoppedSpeakingFrame")
    clock.t += 5
    core.tick()
    assert core.state == "speaking"
    core.on_frame("VADUserStartedSpeakingFrame")
    clock.t += 0.7
    core.tick()
    assert core.state == "listening"
    assert ("interrupt",) in audio.calls


def test_interrupting_is_off_when_the_listener_turns_it_off():
    core, _, _, clock = converse(barge_in=True, barge_confirm_s=0.6)
    core.on_command({"type": "set_interrupt", "enabled": False})
    core.on_event({"type": "activate", "source": "hotkey"})
    say(core)
    core.on_command({"type": "speak", "text": "A long answer."})
    core.on_frame("BotStartedSpeakingFrame")
    core.on_frame("VADUserStartedSpeakingFrame")
    clock.t += 2
    core.tick()
    assert core.state == "speaking"


# ---- speaking voice (Pocket setup): set_tts, tts_sample, fallback ----


def tts_make(engine="piper"):
    core, audio, sent, trace, clock = make()
    changes, applied = [], []
    core.on_tts_change = changes.append
    core.on_tts_apply = lambda e, m, v: applied.append((e, m, v))
    core.configure_tts(engine, "english", "eve", applied="piper")
    return core, sent, changes, applied


def profile_tts(sent):
    return [m["profile"]["tts"] for m in sent if "profile" in m and "tts" in m["profile"]]


def test_set_tts_while_idle_is_saved_and_applied_at_once():
    core, sent, changes, applied = tts_make()
    core.on_command({"type": "set_tts", "engine": "pocket", "model": "english", "voice": "eve"})
    assert changes == [{"tts_engine": "pocket", "pocket_model": "english", "pocket_voice": "eve"}]
    assert applied == [("pocket", "english", "eve")]
    assert profile_tts(sent)[-1] == {"engine": "pocket", "active": "pocket", "model": "english", "voice": "eve"}


def test_set_tts_mid_reply_is_saved_but_waits_for_idle_with_pending_shown():
    core, sent, changes, applied = tts_make()
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_frame("TranscriptionFrame", "hi")  # thinking
    core.on_command({"type": "set_tts", "engine": "pocket", "model": "english", "voice": "eve"})
    assert len(changes) == 1 and applied == []  # saved at once, nothing swapped mid-reply
    last = profile_tts(sent)[-1]
    assert last["engine"] == "pocket" and last["active"] == "piper" and last["pending"] == "pocket"
    core.on_event({"type": "cancel"})  # back to idle: the next reply uses the new engine
    assert applied == [("pocket", "english", "eve")]
    done = profile_tts(sent)[-1]
    assert done["active"] == "pocket" and "pending" not in done


def test_a_pocket_failure_falls_back_to_piper_once_and_keeps_the_saved_engine():
    core, sent, changes, applied = tts_make("pocket")
    core.apply_tts_now()
    assert applied == [("pocket", "english", "eve")]
    n = len(changes)
    core.on_tts_error("model file corrupt")
    assert applied[-1] == ("piper", "english", "eve")
    msg = profile_tts(sent)[-1]
    assert msg["engine"] == "pocket" and msg["active"] == "piper" and msg["fallback"] == {"reason": "model file corrupt"}
    assert len(changes) == n  # the saved choice is not rewritten by a failure
    fallbacks = sum(1 for t in profile_tts(sent) if "fallback" in t)
    core.on_tts_error("again")  # no longer speaking with Pocket: nothing more to fall back from
    core.on_event({"type": "activate", "source": "hotkey"})
    core.on_event({"type": "cancel"})  # idle again must not flip back to Pocket by itself
    assert sum(1 for t in profile_tts(sent) if "fallback" in t) == fallbacks == 1
    assert core.tts_applied[0] == "piper"


def test_try_pocket_again_clears_the_fallback_and_reapplies():
    core, sent, changes, applied = tts_make("pocket")
    core.apply_tts_now()
    core.on_tts_error("boom")
    core.on_command({"type": "set_tts", "engine": "pocket", "model": "english", "voice": "eve"})
    assert applied[-1] == ("pocket", "english", "eve")
    assert "fallback" not in profile_tts(sent)[-1] and profile_tts(sent)[-1]["active"] == "pocket"


def test_a_pocket_that_fails_to_load_at_apply_time_falls_back_instead_of_raising():
    core, sent, changes, applied = tts_make()

    def apply(engine, model, voice):
        if engine == "pocket":
            raise RuntimeError("The Pocket voice isn't downloaded yet.")
        applied.append((engine, model, voice))

    core.on_tts_apply = apply
    core.on_command({"type": "set_tts", "engine": "pocket", "model": "english", "voice": "eve"})
    msg = profile_tts(sent)[-1]
    assert msg["engine"] == "pocket" and msg["active"] == "piper" and "downloaded" in msg["fallback"]["reason"]
    assert applied == [("piper", "english", "eve")]


def test_a_bad_set_tts_is_ignored():
    core, sent, changes, applied = tts_make()
    for bad in ({"engine": "bark"}, {"engine": "pocket", "voice": "alba"}, {"engine": "pocket", "model": "english_18m_2026-10"}):
        core.on_command({"type": "set_tts", **bad})
    assert changes == [] and applied == []


def test_switching_back_to_piper_keeps_pocket_files_choice_and_is_instant_at_idle():
    core, sent, changes, applied = tts_make("pocket")
    core.apply_tts_now()
    core.on_command({"type": "set_tts", "engine": "piper"})
    assert applied[-1][0] == "piper" and changes[-1]["tts_engine"] == "piper"
    assert changes[-1]["pocket_voice"] == "eve"


class FakeSamples:
    def __init__(self):
        self.played, self.stopped = [], 0

    def play(self, model, voice, on_status):
        self.played.append((model, voice))
        on_status("preparing")
        on_status("playing")

    def stop(self):
        self.stopped += 1


def test_tts_sample_plays_only_while_idle():
    core, sent, _, _ = tts_make()
    core.sample_player = FakeSamples()
    core.on_command({"type": "tts_sample", "action": "play", "model": "english", "voice": "eve"})
    samples = [m["tts_sample"] for m in sent if "tts_sample" in m]
    assert core.sample_player.played == [("english", "eve")]
    assert samples == [{"status": "preparing", "voice": "eve"}, {"status": "playing", "voice": "eve"}]
    core.on_event({"type": "activate", "source": "hotkey"})
    assert core.sample_player.stopped == 1  # a turn starting cuts the sample off
    sent.clear()
    core.on_command({"type": "tts_sample", "action": "play", "model": "english", "voice": "eve"})
    assert sent == [{"tts_sample": {"status": "error", "voice": "eve", "message": "JARVIS is busy right now."}}]
    assert core.sample_player.played == [("english", "eve")]


def test_tts_sample_stop_and_unavailable_cases():
    core, sent, _, _ = tts_make()
    core.on_command({"type": "tts_sample", "action": "play", "model": "english", "voice": "eve"})
    assert sent[-1]["tts_sample"]["status"] == "error" and "local voice stack" in sent[-1]["tts_sample"]["message"]
    core.sample_player = FakeSamples()
    core.on_command({"type": "tts_sample", "action": "stop"})
    assert core.sample_player.stopped == 1
    core.on_command({"type": "tts_sample", "action": "play", "model": "english", "voice": "cosette"})
    assert sent[-1]["tts_sample"]["status"] == "error" and core.sample_player.played == []
