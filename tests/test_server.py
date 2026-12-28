"""The analysis queue: a song still waiting can be taken out, a running one cannot."""
import threading
import time

from swaralens import server


def _wait(check, seconds=5.0):
    end = time.time() + seconds
    while time.time() < end:
        if check():
            return True
        time.sleep(0.01)
    return False


def _held(monkeypatch):
    """Stand in for the analysis: each job waits until `release` is set."""
    release, seen = threading.Event(), []

    def analyse(self, sid, src, title):
        seen.append(sid)
        release.wait(5)
        self.state[sid].update(status="done", progress=1.0, stage="Done")
        src.unlink(missing_ok=True)

    monkeypatch.setattr(server.Jobs, "_analyse", analyse)
    return release, seen


def _upload(tmp_path, name):
    f = tmp_path / f"{name}.mp3"
    f.write_bytes(b"x")
    return f


def test_a_waiting_song_can_be_removed_and_is_never_analysed(tmp_path, monkeypatch):
    release, seen = _held(monkeypatch)
    jobs = server.Jobs(tmp_path)
    files = {n: _upload(tmp_path, n) for n in ("one", "two", "three")}
    for n, f in files.items():
        jobs.submit(n, f, n.title())
    assert _wait(lambda: seen == ["one"])
    assert [j["status"] for j in jobs.active()] == ["running", "queued", "queued"]

    assert jobs.remove("two") == "removed"
    assert [j["id"] for j in jobs.active()] == ["one", "three"]
    assert not files["two"].exists(), "the upload of a removed song is deleted"
    assert files["three"].exists()

    assert jobs.remove("one") == "running", "the song being analysed stays"
    assert jobs.remove("two") == "gone"
    assert [j["id"] for j in jobs.active()] == ["one", "three"]

    release.set()
    assert _wait(lambda: not jobs.active())
    assert seen == ["one", "three"]


def test_the_api_removes_a_waiting_song_and_refuses_a_running_one(tmp_path, monkeypatch):
    release, seen = _held(monkeypatch)
    monkeypatch.setattr("swaralens.audio_io.tag_title", lambda path: None)
    client = server.create_app(tmp_path / "library").test_client()

    def add(name):
        import io
        r = client.post("/api/songs", data={"file": (io.BytesIO(b"x"), name)})
        assert r.status_code == 200
        return r.get_json()["id"]

    first = add("first song.mp3")
    assert _wait(lambda: len(seen) == 1)
    second = add("second song.mp3")
    assert [j["status"] for j in client.get("/api/songs").get_json()["jobs"]] == ["running", "queued"]

    r = client.delete(f"/api/jobs/{first}")
    assert r.status_code == 409 and "already" in r.get_json()["error"]
    assert client.delete(f"/api/jobs/{second}").status_code == 200
    assert [j["id"] for j in client.get("/api/songs").get_json()["jobs"]] == [first]
    assert not list((tmp_path / "library" / ".uploads").glob("second*"))

    release.set()
    assert _wait(lambda: not client.get("/api/songs").get_json()["jobs"])
    assert seen == [first]


def test_only_requests_from_this_computer_to_the_apps_names_are_answered(tmp_path):
    client = server.create_app(tmp_path / "library").test_client()

    def status(host, remote="127.0.0.1"):
        return client.get("/api/songs", headers={"Host": host},
                          environ_base={"REMOTE_ADDR": remote}).status_code

    for host in ("localhost:8642", "127.0.0.1:8642", "swaralens.xyz", "[::1]:80", "swaralens.localhost"):
        assert status(host) in (200, 302), host
    assert status("localhost", remote="::1") == 200
    assert status("swaralens.xyz", remote="192.168.1.20") == 403, "another machine on the network"
    assert status("evil.example") == 403, "a page that points its own name at this computer"


def test_the_local_name_forwards_to_localhost_where_audio_is_allowed(tmp_path):
    client = server.create_app(tmp_path / "library").test_client()
    r = client.get("/media/demo/meta.json?x=1", headers={"Host": "swaralens.xyz"})
    assert r.status_code == 302 and r.headers["Location"] == "http://localhost/media/demo/meta.json?x=1"
    r = client.get("/", headers={"Host": "www.swaralens.xyz:8642"})
    assert r.headers["Location"] == "http://localhost:8642/"
    assert client.get("/", headers={"Host": "localhost"}).status_code == 200
