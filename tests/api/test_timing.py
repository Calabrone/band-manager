"""Teleprompter sincronizzato: tempi delle righe, velocita' condivisa, ricerca LRCLIB (spec teleprompter-sync)."""
import pytest

from conftest import ISO_RE, uniq
from test_studio_extras import move, new_project, projects  # noqa: F401  (fixture riusata)

LYRICS = "[Strofa]\n[Am]Quando sei [G]qui\nquesta stanza non ha piu pareti"
TIMING = {"src": "tap", "lines": [{"k": "quando sei qui", "t": 1200}, {"k": "questa stanza non ha piu pareti", "t": 4800}]}


def put_timing(api, base, timing):
    return api.put(f"{base}/timing", json={"timing": timing})


# ── Cover ───────────────────────────────────────────────────────────────────

class TestSongTiming:
    def test_requires_auth(self, anon):
        assert anon.put("/songs/1/timing", json={"timing": None}).status_code == 401
        assert anon.put("/songs/1/tp-speed", json={"speed": 20}).status_code == 401
        assert anon.get("/songs/1/timing/lrclib").status_code == 401

    def test_new_song_has_no_timing(self, song):
        assert song["lyrics_timing"] is None and song["tp_speed"] is None and song["tp_speed_at"] is None

    def test_save_read_clear_by_any_member(self, member, member2, song):
        base = f"/songs/{song['id']}"
        member.put(f"{base}/lyrics", json={"lyrics": LYRICS})
        r = put_timing(member2, base, TIMING)
        assert r.status_code == 200, r.text
        assert r.json()["lyrics_timing"] == {"v": 1, **TIMING}
        assert member.get(base).json()["lyrics_timing"]["lines"][1]["t"] == 4800
        # anche nella lista dei brani
        listed = next(s for s in member.get("/songs").json() if s["id"] == song["id"])
        assert listed["lyrics_timing"]["src"] == "tap"
        r = put_timing(member, base, None)
        assert r.status_code == 200 and r.json()["lyrics_timing"] is None

    def test_null_times_and_unknown_source(self, member, song):
        r = put_timing(member, f"/songs/{song['id']}", {"src": "boh", "lines": [{"k": "a", "t": None}, {"k": "b", "t": 0}]})
        assert r.status_code == 200, r.text
        assert r.json()["lyrics_timing"] == {"v": 1, "src": "tap", "lines": [{"k": "a", "t": None}, {"k": "b", "t": 0}]}

    def test_long_key_truncated(self, member, song):
        r = put_timing(member, f"/songs/{song['id']}", {"lines": [{"k": "x" * 500, "t": 10}]})
        assert r.status_code == 200 and len(r.json()["lyrics_timing"]["lines"][0]["k"]) == 200

    @pytest.mark.parametrize("bad", [
        "testo",
        {"lines": "no"},
        {"lines": {"a": 1}},
        {"lines": [{"t": 10}]},
        {"lines": [{"k": "a"}]},
        {"lines": [{"k": 1, "t": 10}]},
        {"lines": [{"k": "a", "t": -1}]},
        {"lines": [{"k": "a", "t": 1.5}]},
        {"lines": [{"k": "a", "t": "10"}]},
        {"lines": [{"k": "a", "t": 3600001}]},
        {"lines": [{"k": "a", "t": 5000}, {"k": "b", "t": None}, {"k": "c", "t": 4000}]},   # fuori ordine
        {"lines": [{"k": "a", "t": 1}] * 1001},
    ])
    def test_invalid_timing(self, member, song, bad):
        assert put_timing(member, f"/songs/{song['id']}", bad).status_code == 422

    def test_missing_field(self, member, song):
        assert member.put(f"/songs/{song['id']}/timing", json={}).status_code == 422

    def test_unknown_song(self, member):
        assert put_timing(member, "/songs/99999999", None).status_code == 404
        assert member.put("/songs/99999999/tp-speed", json={"speed": 20}).status_code == 404
        assert member.get("/songs/99999999/timing/lrclib").status_code == 404

    def test_lyrics_change_keeps_timing(self, member, song):
        base = f"/songs/{song['id']}"
        member.put(f"{base}/lyrics", json={"lyrics": LYRICS})
        put_timing(member, base, TIMING)
        r = member.put(f"{base}/lyrics", json={"lyrics": LYRICS + "\nnuova riga"})
        assert r.status_code == 200 and r.json()["lyrics_timing"]["lines"] == TIMING["lines"]

    def test_speed(self, member, song):
        base = f"/songs/{song['id']}"
        r = member.put(f"{base}/tp-speed", json={"speed": 22})
        assert r.status_code == 200, r.text
        assert r.json()["tp_speed"] == 22 and ISO_RE.match(r.json()["tp_speed_at"])
        s = member.get(base).json()
        assert s["tp_speed"] == 22 and s["tp_speed_at"] == r.json()["tp_speed_at"]
        for bad in (3, 61):
            assert member.put(f"{base}/tp-speed", json={"speed": bad}).status_code == 400
        assert member.put(f"{base}/tp-speed", json={"speed": "20"}).status_code == 422
        assert member.put(f"{base}/tp-speed", json={}).status_code == 422


class TestLrclib:
    def _search(self, member, artist, title, made):
        r = member.post("/songs", json={"artist": artist, "title": title, "force": True})
        if r.status_code == 409:
            pytest.skip("brano gia' presente nel DB di prova")
        assert r.status_code == 201, r.text
        made["songs"].append(r.json()["id"])
        res = member.get(f"/songs/{r.json()['id']}/timing/lrclib")
        if res.status_code == 502:
            pytest.skip("LRCLIB non raggiungibile")
        assert res.status_code == 200, res.text
        return res.json()["results"]

    def test_known_song(self, member, made):
        results = self._search(member, "Oasis", "Wonderwall", made)
        assert 1 <= len(results) <= 5
        first = results[0]
        assert set(first) == {"id", "artist", "title", "album", "duration_s", "synced", "lrc"}
        assert first["synced"] is True and first["lrc"].startswith("[")
        # i risultati con tempi vengono prima
        synced = [r["synced"] for r in results]
        assert synced == sorted(synced, reverse=True)

    def test_unknown_song(self, member, made):
        assert self._search(member, uniq("Nessuno"), uniq("Titolo inesistente zzqx"), made) == []


# ── Brani di prova ──────────────────────────────────────────────────────────

class TestProjectTiming:
    def test_requires_auth(self, anon):
        assert anon.put("/studio/projects/1/timing", json={"timing": None}).status_code == 401

    def test_save_speed_and_flag(self, member, member2, projects):
        p = new_project(member, projects)
        base = f"/studio/projects/{p['id']}"
        assert p["has_timing"] is False
        r = put_timing(member2, base, TIMING)
        assert r.status_code == 200, r.text
        assert r.json()["lyrics_timing"]["lines"] == TIMING["lines"]
        assert r.json()["has_timing"] is True
        assert put_timing(member, base, {"lines": [{"k": "a", "t": -5}]}).status_code == 422
        r = member2.put(f"{base}/tp-speed", json={"speed": 30})
        assert r.status_code == 200 and r.json()["tp_speed"] == 30
        assert member.get(base).json()["tp_speed"] == 30
        assert put_timing(member, "/studio/projects/99999999", None).status_code == 404

    def test_promote_copies_timing_and_speed(self, member, projects, made):
        p = new_project(member, projects)
        base = f"/studio/projects/{p['id']}"
        member.put(f"{base}/lyrics", json={"lyrics": LYRICS})
        put_timing(member, base, TIMING)
        member.put(f"{base}/tp-speed", json={"speed": 18})
        member.put(f"{base}/status", json={"status": "pronto"})
        r = member.post(f"{base}/promote", json={"title": uniq("Inedito"), "artist": "La Band", "category": "proposta"})
        assert r.status_code == 201, r.text
        made["songs"].append(r.json()["song_id"])
        s = member.get(f"/songs/{r.json()['song_id']}").json()
        assert s["lyrics_timing"]["lines"] == TIMING["lines"] and s["tp_speed"] == 18 and s["tp_speed_at"]

    def test_move_song_brings_timing_and_speed(self, member, song, projects):
        base = f"/songs/{song['id']}"
        member.put(f"{base}/lyrics", json={"lyrics": LYRICS})
        put_timing(member, base, TIMING)
        member.put(f"{base}/tp-speed", json={"speed": 26})
        r = move(member, song["id"], projects)
        assert r.status_code == 200, r.text
        pr = member.get(f"/studio/projects/{r.json()['project_id']}").json()
        assert pr["lyrics_timing"]["lines"] == TIMING["lines"] and pr["tp_speed"] == 26
