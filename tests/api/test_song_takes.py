"""Contenuti dei brani del repertorio: upload, sovraincisione, permessi, ciclo di vita (spec song-takes)."""
import httpx
import pytest

from conftest import uniq

M4A = b"\x00\x00\x00\x18ftypM4A " + bytes(range(256)) * 8
MP4 = b"\x00\x00\x00\x18ftypisom" + bytes(range(256)) * 8


def upload(api, sid, name="riff.m4a", content=M4A, kind="audio", **fields):
    data = {"kind": kind, "title": "Take brano"}
    data.update(fields)
    return api.post(f"/songs/{sid}/takes", data=data, files={"file": (name, content, "application/octet-stream")})


def take(api, sid, **kw):
    r = upload(api, sid, **kw)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture()
def projects(admin):
    created = []
    yield created
    for pid in created:
        pr = admin.get(f"/studio/projects/{pid}")
        if pr.status_code != 200:
            continue
        if pr.json()["song_id"]:
            admin.post(f"/songs/{pr.json()['song_id']}/to-studio")  # torna in Prove: l'admin non elimina i brani altrui
        admin.delete(f"/studio/projects/{pid}")


def new_project(api, projects):
    r = api.post("/studio/projects", json={"title": uniq("Idea")})
    assert r.status_code == 201, r.text
    projects.append(r.json()["id"])
    return r.json()


def promoted(api, projects, made, with_take=True):
    """Brano di prova promosso, con un contenuto; restituisce (progetto, id brano, contenuto)."""
    p = new_project(api, projects)
    t = None
    if with_take:
        r = api.post(f"/studio/projects/{p['id']}/takes", data={"kind": "audio", "title": "Dal progetto"},
                     files={"file": ("a.m4a", M4A, "application/octet-stream")})
        assert r.status_code == 201, r.text
        t = r.json()
    api.put(f"/studio/projects/{p['id']}/status", json={"status": "pronto"})
    r = api.post(f"/studio/projects/{p['id']}/promote", json={"title": uniq("Inedito"), "artist": "La Band", "category": "proposta"})
    assert r.status_code == 201, r.text
    made["songs"].append(r.json()["song_id"])
    return p, r.json()["song_id"], t


class TestSongTakes:
    def test_requires_auth_and_song(self, anon, member, song):
        assert anon.get(f"/songs/{song['id']}/takes").status_code == 401
        assert member.get("/songs/99999999/takes").status_code == 404
        assert upload(member, 99999999).status_code == 404

    def test_upload_audio_video_and_list(self, member, member2, song):
        sid = song["id"]
        a = take(member, sid, duration_ms="30000", peaks="[1,2,3]")
        v = take(member2, sid, name="sala.mp4", content=MP4, kind="video", title="Video sala")
        assert a["song_id"] == sid and a["project_id"] is None and a["kind"] == "audio" and a["has_peaks"] is True
        assert v["kind"] == "video" and v["mime"] == "video/mp4"
        listed = member2.get(f"/songs/{sid}/takes").json()
        assert [t["id"] for t in listed] == [a["id"], v["id"]]
        full = member.get(f"/studio/takes/{a['id']}").json()
        assert full["owner"] == {"type": "song", "id": sid, "title": song["title"], "bpm": None}
        f = httpx.get(full["file_url"], timeout=60)
        assert f.status_code == 200 and f.content == M4A

    def test_validation_like_studio(self, member, song):
        sid = song["id"]
        assert upload(member, sid, name="virus.exe").status_code == 400
        assert upload(member, sid, kind="boh").status_code == 400
        assert upload(member, sid, title="  ").status_code == 400
        assert upload(member, sid, content=b"").status_code == 400
        assert upload(member, sid, trim_start_ms="1000").status_code == 422
        assert member.get(f"/songs/{sid}/takes").json() == []

    def test_overdub_same_song_only(self, member, member2, song, made, projects):
        sid = song["id"]
        base = take(member, sid, title="Base")
        other = member.post("/songs", json={"artist": "Altro", "title": uniq("Altro")}).json()
        made["songs"].append(other["id"])
        foreign = take(member, other["id"], title="Altrove")
        p = new_project(member, projects)
        ptake = member.post(f"/studio/projects/{p['id']}/takes", data={"kind": "audio", "title": "P"},
                            files={"file": ("a.m4a", M4A, "application/octet-stream")}).json()
        sync = {"sync_ms": "850", "base_start_ms": "4000", "base_loop_start_ms": "4000", "base_loop_end_ms": "9000"}
        assert upload(member2, sid, base_take_id=str(foreign["id"]), **sync).status_code == 422   # altro brano
        assert upload(member2, sid, base_take_id=str(ptake["id"]), **sync).status_code == 422     # brano di prova
        # e viceversa: un contenuto del brano non fa da base in un brano di prova
        r = member2.post(f"/studio/projects/{p['id']}/takes", data={"kind": "audio", "title": "X", "base_take_id": str(base["id"])},
                         files={"file": ("a.m4a", M4A, "application/octet-stream")})
        assert r.status_code == 422
        assert upload(member2, sid, offset_ms="40").status_code == 422                            # senza base
        over = take(member2, sid, title="Basso", base_take_id=str(base["id"]), offset_ms="40", **sync)
        assert over["base_take_id"] == base["id"] and over["offset_ms"] == 40 and over["sync_ms"] == 850
        full = member.get(f"/studio/takes/{over['id']}").json()
        assert full["base"]["id"] == base["id"] and full["base"]["file_url"]
        assert member2.put(f"/studio/takes/{over['id']}", json={"offset_ms": -120}).json()["offset_ms"] == -120

    def test_permissions_markers_comments(self, member, member2, admin, song):
        t = take(member, song["id"])
        url = f"/studio/takes/{t['id']}"
        assert member.put(url, json={"title": "Rinominato"}).status_code == 200
        for other in (member2, admin):
            assert other.put(url, json={"title": "Hack"}).status_code == 403
            assert other.delete(url).status_code == 403
        m = member2.post(f"{url}/markers", json={"time_ms": 500, "label": "entra"})
        c = member2.post(f"{url}/comments", json={"content": "ok"})
        assert m.status_code == 201 and c.status_code == 201
        listed = member.get(f"/songs/{song['id']}/takes").json()[0]
        assert listed["marker_count"] == 1 and listed["comment_count"] == 1
        assert member.delete(url).status_code == 204
        assert member.get(url).status_code == 404
        assert httpx.get(t["file_url"], timeout=60).status_code == 404


class TestLifecycle:
    def test_promotion_moves_takes_to_song(self, member, member2, projects, made):
        p, sid, t = promoted(member, projects, made)
        member2.post(f"/studio/takes/{t['id']}/markers", json={"time_ms": 100, "label": "m"})
        listed = member.get(f"/songs/{sid}/takes").json()
        assert [x["id"] for x in listed] == [t["id"]] and listed[0]["song_id"] == sid and listed[0]["marker_count"] == 1
        pr = member.get(f"/studio/projects/{p['id']}").json()
        assert pr["takes"] == [] and pr["take_count"] == 0
        r = member.post(f"/studio/projects/{p['id']}/takes", data={"kind": "audio", "title": "Tardi"},
                        files={"file": ("a.m4a", M4A, "application/octet-stream")})
        assert r.status_code == 409
        # sovraincisione dal brano sul contenuto arrivato dal progetto
        over = take(member2, sid, base_take_id=str(t["id"]), sync_ms="0", base_start_ms="0")
        assert over["base_take_id"] == t["id"]

    def test_delete_promoted_song_returns_takes(self, member, admin, projects, made):
        p, sid, t = promoted(member, projects, made)
        extra = take(member, sid, title="Aggiunto nel brano")
        assert member.delete(f"/songs/{sid}").status_code == 204
        pr = member.get(f"/studio/projects/{p['id']}").json()
        assert pr["status"] == "pronto" and {x["id"] for x in pr["takes"]} == {t["id"], extra["id"]}
        assert httpx.get(member.get(f"/studio/takes/{extra['id']}").json()["file_url"], timeout=60).status_code == 200

    def test_delete_plain_song_deletes_takes(self, member, made):
        s = member.post("/songs", json={"artist": "Via", "title": uniq("Via")}).json()
        made["songs"].append(s["id"])
        t = take(member, s["id"])
        member.post(f"/studio/takes/{t['id']}/comments", json={"content": "x"})
        assert member.delete(f"/songs/{s['id']}").status_code == 204
        assert member.get(f"/studio/takes/{t['id']}").status_code == 404
        assert httpx.get(t["file_url"], timeout=60).status_code == 404

    def test_move_to_studio_moves_takes(self, member, member2, song, projects):
        sid = song["id"]
        base = take(member, sid, title="Base")
        over = take(member2, sid, title="Sopra", base_take_id=str(base["id"]), sync_ms="0", base_start_ms="0")
        r = member.post(f"/songs/{sid}/to-studio")
        assert r.status_code == 200, r.text
        pid = r.json()["project_id"]
        projects.append(pid)
        pr = member.get(f"/studio/projects/{pid}").json()
        assert {x["id"] for x in pr["takes"]} == {base["id"], over["id"]}
        moved = member.get(f"/studio/takes/{over['id']}").json()
        assert moved["project_id"] == pid and moved["song_id"] is None and moved["base"]["id"] == base["id"]
        assert moved["owner"]["type"] == "project" and moved["owner"]["id"] == pid
