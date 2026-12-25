"""Video delle prove nella scheda brano (spec rehearsal-media); gli audio sono ora contenuti (spec song-takes)."""
import os
from datetime import date, timedelta

import httpx
import pytest

TODAY = date.today().isoformat()
AUDIO = b"\x00\x00\x00\x18ftypM4A " + bytes(range(256)) * 8   # contenuto fittizio ma non vuoto


def video_body(**over):
    body = {"url": "https://gopro.com/v/abc123", "title": "Prova generale", "recorded_on": TODAY, "note": "Versione lenta"}
    body.update(over)
    return body


def upload(api, song_id, name="prova.m4a", content=AUDIO, **fields):
    data = {"title": "Take 1", "recorded_on": TODAY, "note": "ok"}
    data.update(fields)
    return api.post(f"/songs/{song_id}/audios", data=data, files={"file": (name, content, "application/octet-stream")})


# ── Video ───────────────────────────────────────────────────────────────────

class TestVideos:
    def test_create_list_order(self, member, song):
        sid = song["id"]
        old = member.post(f"/songs/{sid}/videos", json=video_body(title="Vecchio", recorded_on="2024-01-10"))
        new = member.post(f"/songs/{sid}/videos", json=video_body(title="Nuovo", recorded_on="2024-03-05"))
        assert old.status_code == 201 and new.status_code == 201, old.text + new.text
        v = new.json()
        assert v["user_id"] == member.user["id"] and v["username"] == member.user["username"]
        assert v["note"] == "Versione lenta" and v["thumb_url"] is None
        titles = [x["title"] for x in member.get(f"/songs/{sid}/videos").json()]
        assert titles == ["Nuovo", "Vecchio"]

    def test_thumb_only_https(self, member, song):
        ok = member.post(f"/songs/{song['id']}/videos", json=video_body(thumb_url="https://cdn.example.com/a.jpg"))
        bad = member.post(f"/songs/{song['id']}/videos", json=video_body(thumb_url="http://cdn.example.com/a.jpg"))
        assert ok.json()["thumb_url"] == "https://cdn.example.com/a.jpg"
        assert bad.status_code == 201 and bad.json()["thumb_url"] is None

    @pytest.mark.parametrize("over", [
        {"url": "ftp://example.com/x"},
        {"url": "javascript:alert(1)"},
        {"url": "non un link"},
        {"title": "   "},
        {"title": "x" * 151},
        {"recorded_on": "2024-13-45"},
        {"recorded_on": "10/01/2024"},
        {"recorded_on": (date.today() + timedelta(days=5)).isoformat()},
        {"note": "x" * 1001},
    ])
    def test_validation(self, member, song, over):
        assert member.post(f"/songs/{song['id']}/videos", json=video_body(**over)).status_code == 400

    def test_missing_fields_422(self, member, song):
        assert member.post(f"/songs/{song['id']}/videos", json={"url": "https://x.it"}).status_code == 422

    def test_unknown_song_404(self, member):
        assert member.get("/songs/999999/videos").status_code == 404
        assert member.post("/songs/999999/videos", json=video_body()).status_code == 404

    def test_owner_can_edit_and_delete(self, member, song):
        sid = song["id"]
        vid = member.post(f"/songs/{sid}/videos", json=video_body()).json()["id"]
        r = member.put(f"/songs/{sid}/videos/{vid}", json={"title": "Rinominato", "note": ""})
        assert r.status_code == 200
        assert r.json()["title"] == "Rinominato" and r.json()["note"] is None
        assert r.json()["url"] == "https://gopro.com/v/abc123"
        assert member.delete(f"/songs/{sid}/videos/{vid}").status_code == 204
        assert member.get(f"/songs/{sid}/videos").json() == []

    def test_others_and_admin_cannot_touch(self, member, member2, admin, song):
        sid = song["id"]
        vid = member.post(f"/songs/{sid}/videos", json=video_body()).json()["id"]
        for other in (member2, admin):
            assert other.put(f"/songs/{sid}/videos/{vid}", json={"title": "Hack"}).status_code == 403
            assert other.delete(f"/songs/{sid}/videos/{vid}").status_code == 403
        assert member.get(f"/songs/{sid}/videos").json()[0]["title"] == "Prova generale"
        # ma tutti li vedono
        assert len(member2.get(f"/songs/{sid}/videos").json()) == 1

    def test_requires_auth(self, anon, song):
        assert anon.get(f"/songs/{song['id']}/videos").status_code == 401


class TestPreview:
    def test_invalid_link_400(self, member):
        assert member.post("/media/preview", json={"url": "ftp://example.com"}).status_code == 400

    @pytest.mark.parametrize("url", ["http://127.0.0.1/", "http://localhost/", "http://10.0.0.1/", "http://[::1]/",
                                     "http://169.254.169.254/latest/meta-data/", "https://example.com:8080/"])
    def test_internal_hosts_not_fetched(self, member, url):
        r = member.post("/media/preview", json={"url": url})
        assert r.status_code == 200
        assert r.json() == {"title": None, "image": None}

    def test_requires_auth(self, anon):
        assert anon.post("/media/preview", json={"url": "https://example.com"}).status_code == 401


# ── Audio ───────────────────────────────────────────────────────────────────
# Gli audio delle prove sono diventati contenuti del brano (spec song-takes): i test dei contenuti
# stanno in test_song_takes.py; qui resta solo la verifica che la vecchia API non esista più.

class TestAudios:
    def test_config_exposes_max_upload(self, member):
        assert member.get("/config").json()["max_upload_bytes"] > 0

    def test_old_audio_api_removed(self, member, song):
        sid = song["id"]
        assert member.get(f"/songs/{sid}/audios").status_code == 404
        r = member.post(f"/songs/{sid}/audios", data={"title": "x", "recorded_on": TODAY},
                        files={"file": ("a.m4a", AUDIO, "application/octet-stream")})
        assert r.status_code == 404

    def test_data_dir_not_directly_reachable(self, site_url):
        assert httpx.get(f"{site_url}/api/data/audio/", timeout=60).status_code in (403, 404)


# ── Cascata ─────────────────────────────────────────────────────────────────

def test_delete_song_removes_media_and_files(member, admin, made):
    sid = member.post("/songs", json={"artist": "Cascata", "title": f"Test {os.urandom(4).hex()}"}).json()["id"]
    made["songs"].append(sid)
    member.post(f"/songs/{sid}/videos", json=video_body())
    t = member.post(f"/songs/{sid}/takes", data={"kind": "audio", "title": "Take"},
                    files={"file": ("a.m4a", AUDIO, "application/octet-stream")}).json()
    assert httpx.get(t["file_url"], timeout=60).status_code == 200
    assert member.delete(f"/songs/{sid}").status_code == 204
    assert httpx.get(t["file_url"], timeout=60).status_code == 404
    assert member.get(f"/studio/takes/{t['id']}").status_code == 404
    assert member.get(f"/songs/{sid}/takes").status_code == 404
    assert member.get(f"/songs/{sid}/videos").status_code == 404