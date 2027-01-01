"""Copertina caricata da file (cover e brani di prova) e scelta della sorgente (spec cover-upload-multipage-ocr)."""
import struct
import zlib

import httpx
import pytest

from conftest import uniq


def png(size=2, rgb=(200, 30, 30)):
    """PNG valido minimo (size x size, tinta unita)."""
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes(rgb) * size for _ in range(size))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def upload(api, path, data=None, name="c.png", mime="image/png"):
    return api.post(path, files={"image": (name, data if data is not None else png(), mime)})


def fetch(url):
    return httpx.get(url, timeout=60)


def video(api, sid, day, thumb):
    r = api.post(f"/songs/{sid}/videos", json={
        "url": "https://gopro.com/v/" + uniq("v").replace(" ", ""), "title": "V", "recorded_on": day, "thumb_url": thumb,
    })
    assert r.status_code == 201, r.text
    return r.json()


class TestSongCoverImage:
    def test_upload_serves_image_and_wins_over_video(self, song, member):
        sid = song["id"]
        video(member, sid, "2024-03-05", "https://cdn.example.com/new.jpg")
        r = upload(member, f"/songs/{sid}/cover/image")
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["cover_uploaded"] is True and d["cover_source"] == "upload" and d["cover_pref"] == "auto"
        assert d["cover_from_video"] is False and f"/songs/{sid}/cover/image" in d["cover_url"]
        img = fetch(d["cover_url"])
        assert img.status_code == 200 and img.headers["content-type"] == "image/png"
        assert img.content == png()
        assert "immutable" in img.headers["cache-control"]

    def test_tampered_signature_and_missing_image(self, song, member):
        sid = song["id"]
        assert member.get(f"/songs/{sid}/cover/image").status_code in (403, 404)
        url = upload(member, f"/songs/{sid}/cover/image").json()["cover_url"]
        bad = url[:-3] + ("AAA" if not url.endswith("AAA") else "BBB")
        assert fetch(bad).status_code == 403
        assert fetch(url.split("&s=")[0]).status_code == 403   # senza firma

    def test_rejects_wrong_formats_and_big_files(self, song, member):
        sid = song["id"]
        assert upload(member, f"/songs/{sid}/cover/image", b"GIF89a" + b"\x00" * 50, "c.gif", "image/gif").status_code == 400
        assert upload(member, f"/songs/{sid}/cover/image", b"non sono un'immagine", "c.png").status_code == 400
        assert upload(member, f"/songs/{sid}/cover/image", png() + b"\x00" * (2 * 1024 * 1024 + 10)).status_code == 413
        assert member.get(f"/songs/{sid}").json()["cover_uploaded"] is False

    def test_replace_invalidates_old_url_and_remove_falls_back(self, song, member):
        sid = song["id"]
        v = video(member, sid, "2024-03-05", "https://cdn.example.com/new.jpg")
        first = upload(member, f"/songs/{sid}/cover/image", png(2, (1, 2, 3))).json()["cover_url"]
        second = upload(member, f"/songs/{sid}/cover/image", png(3, (9, 9, 9))).json()["cover_url"]
        assert first != second
        assert fetch(first).status_code == 403
        assert fetch(second).status_code == 200
        d = member.delete(f"/songs/{sid}/cover/image").json()
        assert d["cover_uploaded"] is False and d["cover_url"].endswith("new.jpg") and d["cover_source"] == "video"
        assert v["id"]

    def test_source_choice_and_fallbacks(self, song, member):
        sid = song["id"]
        old = video(member, sid, "2024-01-10", "https://cdn.example.com/old.jpg")
        video(member, sid, "2024-03-05", "https://cdn.example.com/new.jpg")
        # senza immagine né copertina ufficiale
        assert member.put(f"/songs/{sid}/cover", json={"source": "upload"}).status_code == 400
        assert member.put(f"/songs/{sid}/cover", json={"source": "official"}).status_code == 400
        assert member.put(f"/songs/{sid}/cover", json={"source": "boh"}).status_code == 400
        upload(member, f"/songs/{sid}/cover/image")
        d = member.put(f"/songs/{sid}/cover", json={"source": "video", "video_id": old["id"]}).json()
        assert d["cover_url"].endswith("old.jpg") and d["cover_pref"] == "video" and d["cover_source"] == "video"
        assert d["cover_uploaded"] is True and d["has_video_cover"] is True and d["has_official_cover"] is False
        d = member.put(f"/songs/{sid}/cover", json={"source": "upload"}).json()
        assert d["cover_pref"] == "upload" and d["cover_source"] == "upload"
        assert d["cover_video_id"] == old["id"]   # il video scelto si ricorda
        d = member.put(f"/songs/{sid}/cover", json={"source": "auto"}).json()
        assert d["cover_pref"] == "auto" and d["cover_source"] == "upload" and d["cover_video_id"] is None
        # una scelta che non esiste più torna all'automatica
        member.put(f"/songs/{sid}/cover", json={"source": "upload"})
        d = member.delete(f"/songs/{sid}/cover/image").json()
        assert d["cover_pref"] == "auto" and d["cover_source"] == "video"

    def test_new_upload_resets_choice_to_automatic(self, song, member):
        sid = song["id"]
        video(member, sid, "2024-03-05", "https://cdn.example.com/new.jpg")
        member.put(f"/songs/{sid}/cover", json={"source": "video"})
        d = upload(member, f"/songs/{sid}/cover/image").json()
        assert d["cover_pref"] == "auto" and d["cover_source"] == "upload"

    def test_requires_login_and_existing_song(self, song, member, anon):
        sid = song["id"]
        assert anon.post(f"/songs/{sid}/cover/image", files={"image": ("c.png", png(), "image/png")}).status_code == 401
        assert anon.delete(f"/songs/{sid}/cover/image").status_code == 401
        assert upload(member, "/songs/99999999/cover/image").status_code == 404

    def test_deleting_song_removes_image(self, member, made):
        r = member.post("/songs", json={"artist": uniq("Art"), "title": uniq("Tit")})
        sid = r.json()["id"]
        url = upload(member, f"/songs/{sid}/cover/image").json()["cover_url"]
        assert fetch(url).status_code == 200
        assert member.delete(f"/songs/{sid}").status_code == 204
        assert fetch(url).status_code == 404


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


class TestProjectCoverImage:
    def test_upload_list_serve_replace_delete(self, member, member2, projects):
        p = new_project(member, projects)
        assert p["cover_url"] is None
        # chiunque può cambiarla (non solo il creatore)
        d = upload(member2, f"/studio/projects/{p['id']}/cover/image").json()
        assert d["cover_url"] and f"/studio/projects/{p['id']}/cover/image" in d["cover_url"]
        listed = [x for x in member.get("/studio/projects").json() if x["id"] == p["id"]][0]
        assert listed["cover_url"] == d["cover_url"]
        assert member.get(f"/studio/projects/{p['id']}").json()["cover_url"] == d["cover_url"]
        img = fetch(d["cover_url"])
        assert img.status_code == 200 and img.headers["content-type"] == "image/png"
        new = upload(member, f"/studio/projects/{p['id']}/cover/image", png(3)).json()["cover_url"]
        assert fetch(d["cover_url"]).status_code == 403 and fetch(new).status_code == 200
        assert member.delete(f"/studio/projects/{p['id']}/cover/image").json()["cover_url"] is None
        assert fetch(new).status_code == 404

    def test_validation(self, member, projects):
        p = new_project(member, projects)
        base = f"/studio/projects/{p['id']}/cover/image"
        assert upload(member, base, b"testo", "c.png").status_code == 400
        assert upload(member, base, png() + b"\x00" * (2 * 1024 * 1024 + 10)).status_code == 413
        assert upload(member, "/studio/projects/99999999/cover/image").status_code == 404

    def test_deleting_project_removes_image(self, member, projects):
        p = new_project(member, projects)
        url = upload(member, f"/studio/projects/{p['id']}/cover/image").json()["cover_url"]
        assert member.delete(f"/studio/projects/{p['id']}").status_code == 204
        assert fetch(url).status_code == 404

    def test_promote_copies_image_to_song(self, admin, projects):
        p = new_project(admin, projects)
        url = upload(admin, f"/studio/projects/{p['id']}/cover/image").json()["cover_url"]
        assert admin.put(f"/studio/projects/{p['id']}/status", json={"status": "pronto"}).status_code == 200
        r = admin.post(f"/studio/projects/{p['id']}/promote", json={"title": uniq("Pro"), "artist": uniq("Art"), "category": "proposta"})
        assert r.status_code == 201, r.text
        song = admin.get(f"/songs/{r.json()['song_id']}").json()
        assert song["cover_uploaded"] is True and song["cover_source"] == "upload"
        assert fetch(song["cover_url"]).status_code == 200
        assert fetch(url).status_code == 200   # il progetto tiene la sua
        # eliminando il brano il progetto torna "pronto" e conserva la copertina
        assert admin.delete(f"/songs/{song['id']}").status_code == 204
        assert fetch(song["cover_url"]).status_code == 404
        assert fetch(url).status_code == 200


class TestMoveToStudioKeepsCover:
    def test_cover_follows_song_to_project(self, member, projects):
        r = member.post("/songs", json={"artist": uniq("Art"), "title": uniq("Tit")})
        sid = r.json()["id"]
        upload(member, f"/songs/{sid}/cover/image")
        m = member.post(f"/songs/{sid}/to-studio")
        assert m.status_code == 200, m.text
        projects.append(m.json()["project_id"])
        pr = member.get(f"/studio/projects/{m.json()['project_id']}").json()
        assert pr["cover_url"] and fetch(pr["cover_url"]).status_code == 200
        assert member.get(f"/songs/{sid}").status_code == 404

    def test_song_without_image_leaves_project_cover(self, admin, member, projects):
        p = new_project(admin, projects)
        url = upload(admin, f"/studio/projects/{p['id']}/cover/image").json()["cover_url"]
        admin.put(f"/studio/projects/{p['id']}/status", json={"status": "pronto"})
        r = admin.post(f"/studio/projects/{p['id']}/promote", json={"title": uniq("Pro"), "artist": uniq("Art"), "category": "proposta"})
        sid = r.json()["song_id"]
        admin.delete(f"/songs/{sid}/cover/image")
        assert admin.post(f"/songs/{sid}/to-studio").status_code == 200
        assert fetch(url).status_code == 200
        assert admin.get(f"/studio/projects/{p['id']}").json()["cover_url"] == url
