"""Catena delle basi di una sovraincisione in GET /studio/takes/{tid} (spec overdub-download)."""
import httpx

from conftest import uniq  # noqa: F401
from test_song_takes import M4A, new_project, projects, take  # noqa: F401  (fixture riusata)

CHAIN_KEYS = {"id", "title", "username", "kind", "mime", "original_name", "size", "duration_ms", "trim_start_ms",
              "trim_end_ms", "file_url", "base_take_id", "offset_ms", "sync_ms", "base_start_ms",
              "base_loop_start_ms", "base_loop_end_ms"}


def project_take(api, pid, **fields):
    data = {"kind": "audio", "title": "Take"}
    data.update(fields)
    r = api.post(f"/studio/projects/{pid}/takes", data=data, files={"file": ("a.m4a", M4A, "application/octet-stream")})
    assert r.status_code == 201, r.text
    return r.json()


def three_levels(make):
    """a ← b ← c (c registrato sopra b, b sopra a), con parametri di allineamento diversi per livello."""
    a = make(title="Batteria")
    b = make(title="Basso", base_take_id=str(a["id"]), sync_ms="800", offset_ms="30", base_start_ms="100",
             base_loop_start_ms="0", base_loop_end_ms="4000")
    c = make(title="Voce", base_take_id=str(b["id"]), sync_ms="1200", offset_ms="-20", base_start_ms="0")
    return a, b, c


def check_chain(api, a, b, c):
    full = api.get(f"/studio/takes/{c['id']}").json()
    chain = full["chain"]
    assert [x["id"] for x in chain] == [b["id"], a["id"]]
    assert all(set(x) == CHAIN_KEYS for x in chain)
    # ogni voce porta i propri parametri verso la sua base
    assert chain[0]["base_take_id"] == a["id"] and chain[0]["sync_ms"] == 800 and chain[0]["offset_ms"] == 30
    assert chain[0]["base_start_ms"] == 100 and chain[0]["base_loop_start_ms"] == 0 and chain[0]["base_loop_end_ms"] == 4000
    assert chain[1]["base_take_id"] is None and chain[1]["sync_ms"] is None
    assert chain[1]["title"] == "Batteria" and chain[1]["original_name"].endswith(".m4a") and chain[1]["size"] == len(M4A)
    # il campo base resta quello di prima (solo la base diretta)
    assert full["base"]["id"] == b["id"] and "peaks" in full["base"]
    # gli URL firmati rispondono e scaricano il file originale
    for x in chain:
        r = httpx.get(x["file_url"] + "&dl=1", timeout=30)
        assert r.status_code == 200 and r.content == M4A
        assert "attachment" in r.headers.get("content-disposition", "")
    return full


class TestTakeChain:
    def test_project_chain(self, member, projects):  # noqa: F811
        p = new_project(member, projects)
        a, b, c = three_levels(lambda **f: project_take(member, p["id"], **f))
        check_chain(member, a, b, c)
        # livello intermedio: la catena parte dalla sua base
        mid = member.get(f"/studio/takes/{b['id']}").json()
        assert [x["id"] for x in mid["chain"]] == [a["id"]]

    def test_song_chain(self, member, member2, song):
        sid = song["id"]
        a, b, c = three_levels(lambda **f: take(member2, sid, **f))
        check_chain(member, a, b, c)

    def test_no_base(self, member, projects):  # noqa: F811
        p = new_project(member, projects)
        t = project_take(member, p["id"])
        full = member.get(f"/studio/takes/{t['id']}").json()
        assert full["chain"] == [] and full["base"] is None
        # la lista non porta la catena (solo il dettaglio)
        lst = member.get(f"/studio/projects/{p['id']}").json()
        assert all("chain" not in x for x in lst.get("takes", []))

    def test_deleted_base_cuts_chain(self, member, projects):  # noqa: F811
        p = new_project(member, projects)
        a, b, c = three_levels(lambda **f: project_take(member, p["id"], **f))
        assert member.delete(f"/studio/takes/{a['id']}").status_code == 204
        assert [x["id"] for x in member.get(f"/studio/takes/{c['id']}").json()["chain"]] == [b["id"]]
        assert member.delete(f"/studio/takes/{b['id']}").status_code == 204
        assert member.get(f"/studio/takes/{c['id']}").json()["chain"] == []
