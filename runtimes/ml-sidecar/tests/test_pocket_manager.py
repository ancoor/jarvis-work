"""PocketManager: every transition, illegal moves, progress, cancel/resume, errors, remove. No network."""
import pytest

from jarvis_sidecar.pocket import DiskFullError, IllegalMove, OfflineError, PocketError, eta_round
from pocket_fakes import MB, make_manager

STD = "english"


def test_states_follow_the_diagram_from_install_to_active():
    h = make_manager(installed=False)
    m = h["mgr"]
    assert m.status()["state"] == "not_installed"
    m.install()
    assert m.status()["state"] == "installed_no_model"
    assert m.status()["task"]["status"] == "done"
    m.download(STD, "eve")
    s = m.status()
    assert s["state"] == "ready" and s["downloadedModel"] == STD and h["verifier"].calls == [(STD, "eve")]
    assert h["downloaded"] == [(STD, "eve")]
    h["choice"][0] = "pocket"
    assert m.status()["state"] == "active"
    h["choice"][0] = "piper"  # "use Piper again": files stay, state returns to ready
    assert m.status()["state"] == "ready"


def test_while_a_task_runs_the_state_is_installing_or_downloading():
    h = make_manager(installed=False)
    seen = []
    orig = h["installer"].install

    def spy(on_progress, cancel):
        seen.append(h["mgr"].status()["state"])
        orig(on_progress, cancel)

    h["installer"].install = spy
    h["mgr"].install()
    h2 = make_manager()
    orig_fetch = h2["downloader"].fetch

    def spy_fetch(*a, **k):
        seen.append(h2["mgr"].status()["state"])
        return orig_fetch(*a, **k)

    h2["downloader"].fetch = spy_fetch
    h2["mgr"].download(STD, "eve")
    assert seen[0] == "installing" and seen[1] == "downloading"


def test_illegal_moves_are_rejected():
    h = make_manager(installed=False)
    m = h["mgr"]
    with pytest.raises(IllegalMove):
        m.download(STD, "eve")  # download before install
    with pytest.raises(IllegalMove):
        m.cancel()  # nothing to cancel
    with pytest.raises(IllegalMove):
        m.remove()  # nothing to remove
    h["installer"].installed = True
    with pytest.raises(IllegalMove):
        m.install()  # already installed
    with pytest.raises(IllegalMove):
        m.download("english_18m_2026-10", "eve")  # not offered
    with pytest.raises(IllegalMove):
        m.download(STD, "alba")  # voice not offered


def test_two_tasks_cannot_run_at_once():
    h = make_manager()
    m = h["mgr"]
    errors = []
    orig = h["downloader"].fetch

    def fetch(file, size, on_progress, cancel):
        for call in (lambda: m.download(STD, "eve"), m.remove, m.install):
            with pytest.raises(IllegalMove) as e:
                call()
            errors.append(str(e.value))
        return orig(file, size, on_progress, cancel)

    h["downloader"].fetch = fetch
    m.download(STD, "eve")
    assert len(errors) == 9 and m.status()["state"] == "ready"


def test_cannot_install_reports_a_blocker_and_refuses():
    h = make_manager(installed=False, blocker="Run the setup script with -Pocket.")
    s = h["mgr"].status()
    assert s["canInstall"] is False and s["installBlocker"] == "Run the setup script with -Pocket."
    with pytest.raises(IllegalMove):
        h["mgr"].install()
    assert make_manager(installed=False)["mgr"].status()["canInstall"] is True


def test_install_progress_is_an_estimate_and_failure_returns_to_not_installed():
    h = make_manager(installed=False)
    h["installer"].fail = PocketError("The install stopped (no space). Try again.")
    h["mgr"].install()
    s = h["mgr"].status()
    assert s["state"] == "not_installed"
    assert s["task"]["status"] == "error" and "no space" in s["task"]["error"] and s["task"]["estimated"] is True


def test_install_cancel_returns_to_not_installed_without_an_error():
    h = make_manager(installed=False)
    h["installer"].cancel_after = 1
    h["mgr"].install()
    s = h["mgr"].status()
    assert s["state"] == "not_installed" and s["task"]["status"] == "cancelled" and s["task"]["error"] is None


def test_download_percent_is_real_monotonic_and_within_range():
    h = make_manager()
    m = h["mgr"]
    percents = []
    orig = h["downloader"].fetch

    def fetch(file, size, on_progress, cancel):
        def spy(n):
            on_progress(n)
            on_progress(max(0, n - 1000))  # a stale report must not move the bar back
            t = m.status()["task"]
            percents.append(t["percent"])
            assert t["estimated"] is False and t["totalBytes"] == 107 * MB

        return orig(file, size, spy, cancel)

    h["downloader"].fetch = fetch
    m.download(STD, "eve")
    assert percents == sorted(percents)
    assert all(0 <= p <= 100 for p in percents) and percents[-1] == 100.0
    final = m.status()["task"]
    assert final["status"] == "done" and final["percent"] == 100.0 and final["doneBytes"] == final["totalBytes"]


def test_eta_is_absent_before_five_seconds_and_three_percent_then_rounded():
    h = make_manager()
    h["downloader"].steps = 20
    m = h["mgr"]
    etas = []
    orig = h["downloader"].fetch

    def fetch(file, size, on_progress, cancel):
        def spy(n):
            on_progress(n)
            t = m.status()["task"]
            etas.append((t["elapsedS"], t["percent"], t["etaS"]))

        return orig(file, size, spy, cancel)

    h["downloader"].fetch = fetch
    m.download(STD, "eve")
    early = [e for e in etas if e[0] < 5 or e[1] < 3]
    assert early and all(e[2] is None for e in early)
    late = [e for e in etas if e[0] >= 5 and e[1] >= 3 and e[1] < 100]
    assert late and all(isinstance(e[2], int) and e[2] % 5 == 0 or e[2] % 60 == 0 for e in late)


def test_eta_rounding():
    assert eta_round(3) == 5 and eta_round(42) == 40 and eta_round(59) == 60
    assert eta_round(100) == 120 and eta_round(200) == 180  # whole minutes after a minute


def test_cancel_keeps_the_partial_and_resume_continues_from_the_bytes_done():
    h = make_manager()
    m = h["mgr"]
    h["downloader"].cancel_at_tick = (0, 5)  # halfway through the weights
    m.download(STD, "eve")
    s = m.status()
    assert s["state"] == "installed_no_model"
    t = s["task"]
    assert t["status"] == "cancelled" and t["error"] is None and 0 < t["doneBytes"] < t["totalBytes"]
    kept = t["doneBytes"]
    assert s["partialBytes"] == kept  # still on disk: the button can say Resume
    # Press the same button again.
    h["downloader"].cancel_at_tick = None
    h["downloader"].fetched.clear()
    m.download(STD, "eve")
    t2 = m.status()["task"]
    assert t2["status"] == "done"
    assert h["store"].partial == {}  # nothing left half-done
    assert h["store"].complete[(STD, "languages/english/model.safetensors")] == 100 * MB


def test_offline_error_is_in_words_and_keeps_what_was_downloaded():
    h = make_manager()
    h["downloader"].raise_at = (0, OfflineError())
    h["mgr"].download(STD, "eve")
    s = h["mgr"].status()
    t = s["task"]
    assert t["status"] == "error" and t["errorKind"] == "offline"
    assert t["error"] == "Can't reach the download site. Check your internet and try again. What's already downloaded is kept."
    assert s["partialBytes"] > 0 and s["state"] == "installed_no_model"


def test_offline_before_the_size_lookup_is_also_the_offline_message():
    h = make_manager()
    h["downloader"].size_error = OfflineError()
    h["mgr"].download(STD, "eve")
    assert h["mgr"].status()["task"]["errorKind"] == "offline"


def test_other_failures_get_a_short_reason_and_never_a_stack_trace():
    h = make_manager()
    h["downloader"].raise_at = (0, RuntimeError("503 Server Error\nTraceback..."))
    h["mgr"].download(STD, "eve")
    t = h["mgr"].status()["task"]
    assert t["error"] == "The download stopped (503 Server Error). Try again." and "Traceback" not in t["error"]


def test_not_enough_disk_refuses_before_any_download():
    h = make_manager(free=100 * MB)
    h["mgr"].download(STD, "eve")
    t = h["mgr"].status()["task"]
    assert t["status"] == "error" and t["errorKind"] == "disk"
    assert t["error"] == "Not enough free space. This needs 128 MB and you have 100 MB free."
    assert h["downloader"].fetched == []


def test_disk_check_needs_one_point_two_times_what_is_left():
    ok = make_manager(free=int(107 * 1.2 * MB) + 1)
    ok["mgr"].download(STD, "eve")
    assert ok["mgr"].status()["task"]["status"] == "done"
    short = make_manager(free=int(107 * 1.2 * MB) - 1000)
    short["mgr"].download(STD, "eve")
    assert short["mgr"].status()["task"]["status"] == "error"


def test_a_voice_that_fails_the_check_is_reported_and_its_files_are_removed():
    h = make_manager()
    h["verifier"].fail = RuntimeError("bad tensor")
    h["mgr"].download(STD, "eve")
    s = h["mgr"].status()
    assert s["task"]["status"] == "error" and "didn't pass the check" in s["task"]["error"]
    assert h["store"].deleted == [STD] and s["state"] == "installed_no_model"
    assert h["downloaded"] == []


def test_verification_is_a_step_that_cannot_be_cancelled():
    h = make_manager()
    m = h["mgr"]
    seen = {}

    def verify(model, voice):
        t = m.status()["task"]
        seen.update(phase=t["phase"], cancellable=t["cancellable"], estimated=t["estimated"])
        with pytest.raises(IllegalMove):
            m.cancel()

    h["verifier"].verify = verify
    m.download(STD, "eve")
    assert seen == {"phase": "verifying", "cancellable": False, "estimated": True}


def test_changing_model_deletes_the_old_one_only_after_the_new_one_verifies():
    h = make_manager()
    m = h["mgr"]
    m.download(STD, "eve")
    assert h["store"].downloaded_model() == STD
    order = []
    h["verifier"].verify = lambda model, voice: order.append(("verify", model, list(h["store"].deleted)))
    m.download("english_2m_2026-10", "eve")
    assert order == [("verify", "english_2m_2026-10", [])]  # old model still there while verifying
    assert h["store"].deleted == [STD]
    assert h["store"].models_on_disk() == ["english_2m_2026-10"]


def test_a_failed_new_model_leaves_the_old_one_alone():
    h = make_manager()
    m = h["mgr"]
    m.download(STD, "eve")
    h["verifier"].fail = RuntimeError("corrupt")
    m.download("english_7m_2026-10", "eve")
    assert STD in h["store"].models_on_disk() and h["store"].deleted == ["english_7m_2026-10"]


def test_remove_reports_freed_bytes_resets_engine_to_piper_and_uninstalls():
    h = make_manager()
    m = h["mgr"]
    m.download(STD, "eve")
    h["choice"][0] = "pocket"
    used = h["store"].used_bytes()
    m.remove()
    t = m.status()["task"]
    assert t["kind"] == "remove" and t["status"] == "done"
    assert t["freedBytes"] == used + 700 * MB
    assert h["store"].wiped and h["installer"].uninstalled and h["removed"] == [True]
    assert h["choice"][0] == "piper" and m.status()["state"] == "not_installed"


def test_remove_is_refused_while_a_task_runs():
    h = make_manager()
    seen = []
    orig = h["downloader"].fetch

    def fetch(*a, **k):
        try:
            h["mgr"].remove()
        except IllegalMove as e:
            seen.append(str(e))
        return orig(*a, **k)

    h["downloader"].fetch = fetch
    h["mgr"].download(STD, "eve")
    assert seen and "cancel" in seen[0].lower()


def test_remove_failure_is_reported_in_words():
    h = make_manager()
    h["installer"].uninstall = lambda: (_ for _ in ()).throw(PocketError("The voice files were removed, but the add-on is still in use. Restart JARVIS and press Remove again."))
    h["mgr"].remove()
    t = h["mgr"].status()["task"]
    assert t["status"] == "error" and "Restart JARVIS" in t["error"]


def test_status_shape_models_voices_memory_and_credit():
    h = make_manager()
    h["memory"].available, h["memory"].total = 2300, 16000
    s = h["mgr"].status()
    assert [m["id"] for m in s["models"]] == ["english", "english_7m_2026-10", "english_2m_2026-10"]
    assert [m["recommended"] for m in s["models"]] == [False, False, True]  # nothing fits in 2.3 GB: Small
    assert [m["fitsMemory"] for m in s["models"]] == [False, False, False]
    assert len(s["voices"]) == 12 and {v["licence"] for v in s["voices"]} == {"CC BY 4.0", "CC0"}
    assert s["memory"] == {"availableMb": 2300, "totalMb": 16000}
    assert s["credit"].startswith("Pocket voice by Kyutai") and s["task"] is None
    roomy = make_manager()["mgr"].status()
    assert [m["recommended"] for m in roomy["models"]] == [True, False, False]


def test_a_finished_task_stays_in_the_snapshot_until_the_next_action():
    h = make_manager()
    h["mgr"].download(STD, "eve")
    assert h["mgr"].status()["task"]["status"] == "done"
    assert h["mgr"].status()["task"]["status"] == "done"
