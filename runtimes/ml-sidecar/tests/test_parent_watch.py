import os
import threading

from jarvis_sidecar.parent_watch import pid_alive, watch_parent


def test_current_process_is_alive_and_a_bogus_pid_is_not():
    assert pid_alive(os.getpid())
    assert not pid_alive(0)
    assert not pid_alive(2**22 + 12345)


def test_exits_when_the_parent_disappears_and_not_before():
    state = {"alive": True}
    gone = threading.Event()
    watch_parent(4242, interval_s=0.01, alive=lambda _p: state["alive"], on_gone=gone.set)
    assert not gone.wait(0.1)
    state["alive"] = False
    assert gone.wait(1.0)


def test_no_pid_means_no_watcher():
    assert watch_parent(None) is None
