#!/usr/bin/env python3
"""Exercise the installed stdio transport, CLI and both catalog adapters."""
import base64
import concurrent.futures
import contextlib
import http.client
import http.server
import json
import os
from pathlib import Path
import queue
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import zlib
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[3]
SUFFIX = ".exe" if os.name == "nt" else ""
MCP, CLI, SERVER = [ROOT / ("soret-" + name + SUFFIX) for name in ("mcp", "cli", "server")]
RAW = Path(os.environ.get("SORET_RAWS_DIR", Path.home() / "Desktop/raws"))
TOOLS = set("""ai_status select_mask ai_denoise catalog_info query_photos get_photo list_controls render_preview render_contact_grid
photo_history list_snapshots save_snapshot apply_snapshot rename_snapshot delete_snapshot
sample_photo batch_cull trash_photos restore_photos manage_stacks create_virtual_copy
manage_smart_albums import_folder patch_recipe reset_recipe auto_develop edit_spots
edit_masks copy_paste_recipe export_photos""".split())


class Session:
    def __init__(self, *args):
        self.proc = subprocess.Popen([MCP, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE)
        self.frames = queue.Queue()
        self.seq = 0
        self.progress = []
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.reader.start()

    def read(self):
        for line in self.proc.stdout:
            self.frames.put(line)
        self.frames.put(None)

    def next(self):
        raw = self.frames.get(timeout=120)
        assert raw and raw.startswith(b"{") and raw.endswith(b"\n"), raw
        frame = json.loads(raw)
        assert frame["jsonrpc"] == "2.0" and ("id" in frame or "method" in frame), frame
        return frame

    def send(self, method, params, notify=False):
        frame = dict(jsonrpc="2.0", method=method, params=params)
        if not notify:
            self.seq += 1
            frame["id"] = self.seq
        self.proc.stdin.write(json.dumps(frame).encode() + b"\n")
        self.proc.stdin.flush()
        return self.seq

    def request(self, method, params, code=None):
        seq = self.send(method, params)
        self.progress = []
        while True:
            frame = self.next()
            if frame.get("method") == "notifications/progress":
                self.progress.append(frame["params"])
                continue
            assert frame["id"] == seq, frame
            if code is not None:
                assert frame["error"]["code"] == code, frame
                return frame["error"]
            assert "result" in frame, frame
            return frame["result"]

    def call(self, tool, *, invalid=False, image=False, tool_error=False, **args):
        result = self.request("tools/call", {"name": tool, "arguments": args,
                              "_meta": {"progressToken": "step"}}, -32602 if invalid else None)
        if invalid:
            return result
        assert bool(result.get("isError")) == tool_error, result.get("content", [None])[0]
        data = result["structuredContent"]
        assert json.loads(result["content"][0]["text"]) == data
        if image:
            block = result["content"][1]
            assert block["type"] == "image" and block["mimeType"] == "image/jpeg"
            jpg = base64.b64decode(block["data"], validate=True)
            assert jpg.startswith(b"\xff\xd8") and jpg.endswith(b"\xff\xd9")
        return data

    def __enter__(self):
        self.proc.stdin.write(b"{\n")
        self.proc.stdin.flush()
        assert self.next()["error"]["code"] == -32700
        self.request("initialize", dict(protocolVersion="2025-11-25", capabilities={},
                                        clientInfo=dict(name="soret-test", version="1")))
        self.send("notifications/initialized", {}, True)
        return self

    def __exit__(self, kind, *_):
        self.proc.stdin.close()
        try:
            self.proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            raise
        finally:
            self.reader.join(timeout=5)
            err = self.proc.stderr.read().decode(errors="replace")
            if err:
                print(err)
        if kind is None:
            assert self.proc.returncode == 0
            assert self.frames.get(timeout=5) is None, "extra bytes on stdout"


def api(port, path, body=None, expected=(200,)):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
    try:
        conn.request("GET" if body is None else "POST", path,
                     None if body is None else json.dumps(body).encode(),
                     {"Content-Type": "application/json"})
        res = conn.getresponse()
        data = res.read()
        assert res.status in expected, (res.status, path, data[:300])
        return res.status, json.loads(data)
    finally:
        conn.close()


@contextlib.contextmanager
def server(data, root):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    proc = subprocess.Popen([SERVER, "--port", str(port), "--data", data, "--allow-import", root])
    try:
        for _ in range(200):
            assert proc.poll() is None
            try:
                _, health = api(port, "/health")
                assert health["capabilities"]["cas_recipe"] and health["import_restricted"]
                caps = health["capabilities"]
                assert isinstance(caps["libraw_version"], str)
                assert caps["libraw_available"] is bool(caps["libraw_version"])
                assert "import_roots" not in health and str(root) not in json.dumps(health)
                break
            except OSError:
                time.sleep(.05)
        else:
            raise TimeoutError("server startup")
        yield port
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def schema_checks(s):
    tools = {tool["name"]: tool for tool in s.request("tools/list", {})["tools"]}
    assert set(tools) == TOOLS
    ai = s.call("ai_status")
    assert ai == s.call("catalog_info")["capabilities"]["ai"]
    assert {"vision_available", "ort_available", "ort_version", "models_installed"} <= ai.keys()
    for name, tool in tools.items():
        assert tool["inputSchema"]["additionalProperties"] is False
        hints = tool["annotations"]
        assert all(isinstance(hints[k], bool) for k in ("destructiveHint", "readOnlyHint", "idempotentHint"))
    assert "deleted" not in tools["batch_cull"]["inputSchema"]["properties"]
    assert tools["trash_photos"]["annotations"]["destructiveHint"]
    assert not tools["restore_photos"]["annotations"]["destructiveHint"]
    assert "optics" in tools["patch_recipe"]["inputSchema"]["properties"]["patch"]["properties"]
    modules = {m["name"]: m["fields"] for m in s.call("list_controls")["modules"]}
    film = {spec["path"]: spec for spec in s.call("list_controls", section="film")["controls"]}
    assert set(modules["color"]) == {"color.vibrance", "color.saturation", "color.lut_key", "color.lut_name", "color.lut_strength"}
    assert modules["film"] == ["film"] and "Halation800T" in film["film.stock"]["enum_values"]
    assert len(modules) == 18 and set(modules["detail"]) == {
        "detail.clarity", "detail.dehaze", "detail.texture", "detail.sharpen_amount",
        "detail.sharpen_masking", "detail.sharpen_radius", "detail.vignette"}
    for tool in ("reset_recipe", "copy_paste_recipe"):
        schema = tools[tool]["inputSchema"]["properties"]["modules"]["properties"]
        assert {k: v["description"].split(", ") for k, v in schema.items()} == modules
    s.call("missing_tool", invalid=True)
    s.call("query_photos", invalid=True, unexpected=3)
    s.call("batch_cull", photo_ids=["0"*64], deleted=True, invalid=True)
    s.call("batch_cull", photo_ids=["0"*64], rating=6, invalid=True)
    s.call("get_photo", photo_id="0"*64, tool_error=True)


def race(port, photo, epoch):
    path = f"/api/photos/{photo}/recipe"
    rev = api(port, f"/api/photos/{photo}")[1]["state"]["recipe_rev"]
    bodies = [dict(client_id="race", op_id=f"race-{i}", epoch=epoch, expected_recipe_rev=rev,
                   recipe={"tone": {"contrast": i+11}}) for i in range(2)]
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(lambda b: api(port, path, b, (200, 412)), bodies))
    assert sorted(r[0] for r in replies) == [200, 412], replies
    winner = next(i for i, res in enumerate(replies) if res[0] == 200)
    stale = replies[1-winner][1]
    assert stale["current_recipe_rev"] == rev+1 and stale["updated_at_ms"] > 0
    assert stale["error"] == stale["code"] == "CONFLICT"
    assert api(port, path, bodies[winner])[1]["status"] == "duplicate"
    assert "op_id" in api(port, path, dict(bodies[winner], recipe={}), (400,))[1]["message"]
    api(port, path, dict(bodies[winner], epoch="other", op_id="other"), (409,))
    api(port, path, dict(bodies[winner], expected_recipe_rev=rev+1, op_id="bad",
                          recipe={"tone": {"exposure_ev": 12}}), (400,))
    assert api(port, f"/api/photos/{photo}")[1]["state"]["recipe"]['tone']['contrast'] == winner+11


def verify_sync(port, epoch):
    at = 0
    while True:
        _, page = api(port, f"/api/sync?epoch={epoch}&since={at}&limit=2")
        assert not page["reset_required"] and page["epoch"] == epoch
        for op in page["ops"]:
            at += 1
            assert op["seq"] == at and "source_path" not in str(op)
        if not page["has_more"]:
            assert at == page["seq"] and at > 6
            return
        assert len(page["ops"]) == 2


def cli(args, *command):
    return json.loads(subprocess.check_output([CLI, *args, "--json", *command], timeout=120))


def missing_lut_checks(port, data, photo, work):
    args = ["--server", f"http://127.0.0.1:{port}"]
    cli(args, "render", photo, "-o", work/"clean.jpg", "--max-edge", "128")
    with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=30)) as conn:
        conn.request("POST", "/api/luts", b"LUT_1D_SIZE 2\n1 0 0\n1 0 0\n", {"X-Soret-Client": "1"})
        reply = conn.getresponse()
        assert reply.status == 200
        key = json.loads(reply.read())
    assert re.fullmatch(r"luts/[0-9a-f]{64}\.cube", key)
    record = cli(args, "get", photo)
    recipe = record["state"]["recipe"]
    recipe["color"].update(lut_key=key, lut_name="red.cube")
    api(port, f"/api/photos/{photo}/recipe",
        dict(client_id="test", op_id="with-lut", epoch=cli(args, "info")["epoch"],
             expected_recipe_rev=record["state"]["recipe_rev"], recipe=recipe))
    cli(args, "render", photo, "-o", work/"red.jpg", "--max-edge", "128")
    assert (work/"red.jpg").read_bytes() != (work/"clean.jpg").read_bytes()
    (data/key).unlink()
    cli(args, "render", photo, "-o", work/"fallback.jpg", "--max-edge", "128")
    assert (work/"fallback.jpg").read_bytes() == (work/"clean.jpg").read_bytes()


def cancellation(s, photo, copy):
    token = s.send("tools/call", {"name": "render_contact_grid",
                   "arguments": {"photo_ids": [photo, copy], "tile_px": 448},
                   "_meta": {"progressToken": "grid"}})
    first = s.next()
    assert first["method"] == "notifications/progress" and first["params"]["progress"] == 1
    ping = s.send("ping", {})
    s.send("notifications/cancelled", {"requestId": token, "reason": "stop"}, True)
    follow = s.send("tools/call", {"name": "catalog_info", "arguments": {}})
    got_ping = False
    while True:
        frame = s.next()
        if frame.get("method") == "notifications/progress":
            continue
        assert frame["id"] != token, "cancelled tool replied"
        if frame["id"] == ping:
            got_ping = True
        else:
            assert frame["id"] == follow and got_ping and "result" in frame
            break


def exercise(s, photo, root, out):
    tab = s.call("render_contact_grid", photo_ids=[photo], image=True)
    assert tab["items"][0]["photo_id"] == photo and "focal_mm" in tab["items"][0]
    assert s.progress[-1]["progress"] == 1
    copy = s.call("create_virtual_copy", source_photo_id=photo)["photo_id"]
    assert re.fullmatch("[0-9a-f]{64}", copy) and photo != copy
    original = s.call("photo_history", photo_id=copy)["entries"]
    assert len(original) == 1 and original[0]["label"] == "Virtual Copy"
    saved = s.call("save_snapshot", photo_id=copy, name="Initial")["snapshot_id"]
    s.call("rename_snapshot", photo_id=copy, snapshot=saved, name="Baseline")
    assert s.call("list_snapshots", photo_id=copy)["snapshots"][0]["name"] == "Baseline"
    s.call("patch_recipe", photo_id=copy, patch={"tone": {"contrast": 37}})
    restored = s.call("apply_snapshot", photo_id=copy, snapshot="Baseline")
    assert restored["recipe"] == original[0]["recipe"]
    s.call("delete_snapshot", photo_id=copy, snapshot=saved)
    assert not s.call("list_snapshots", photo_id=copy)["snapshots"]
    steps = s.call("photo_history", photo_id=copy)["entries"]
    assert steps[-1]["label"] == "Baseline" and steps[-1]["is_current"] and not steps[0]["is_current"]
    cancellation(s, photo, copy)
    auto = s.call("auto_develop", photo_id=copy, mode="both")
    assert auto["status"] == "preview"
    s.call("auto_develop", photo_id=copy, mode="both", apply=True)
    edit = dict(optics=dict(remove_ca=False), tone=dict(exposure_ev=.75),
                film=dict(enabled=True, stock="Halation800T", process="Theater23", grain=40, halation=65))
    rev = s.call("patch_recipe", photo_id=copy, patch=edit)["recipe_rev"]
    conflict = s.call("patch_recipe", photo_id=copy, patch=edit, expected_recipe_rev=rev-1, tool_error=True)
    assert conflict["error"] == "CONFLICT" and conflict["current_recipe_rev"] == rev
    for patch in ({"wb": {"x": 2}}, {"tone": None}, {"tone": {"contrast": 105}}):
        s.call("patch_recipe", invalid=True, photo_id=copy, patch=patch)
    s.call("reset_recipe", photo_id=copy, modules={}, invalid=True)
    s.call("reset_recipe", photo_id=copy, modules={"optics": True})
    assert s.call("patch_recipe", photo_id=copy, patch=edit)["recipe_rev"] == rev+2
    spot = dict(action="add", x=.45, y=.55, radius=.03, auto_source=True)
    s.call("edit_spots", photo_id=copy, ops=[spot])
    shape = {"Linear": dict(x0=.15, x1=.45, y0=.2, y1=.7)}
    mask = dict(action="add", name="Sky", components=[dict(shape=shape)], adjustments={"exposure_ev": .33})
    local_rev = s.call("edit_masks", photo_id=copy, ops=[mask])["recipe_rev"]
    for tool, actions in (("edit_spots", ("update", "remove")),
                          ("edit_masks", ("update", "remove", "add_component", "update_component", "remove_component"))):
        for action in actions:
            error = s.call(tool, photo_id=copy, ops=[dict(action=action, index=0)], invalid=True)
            assert "expected_recipe_rev" in error["message"]
        assert s.call(tool, photo_id=copy, ops=[dict(action="remove", index=0)],
                      expected_recipe_rev=local_rev-1, tool_error=True)["error"] == "CONFLICT"
    local_rev = s.call("edit_masks", photo_id=copy, expected_recipe_rev=local_rev,
                       ops=[dict(action="update", index=0, name="Revised sky")])["recipe_rev"]
    s.call("edit_spots", photo_id=copy, expected_recipe_rev=local_rev, ops=[dict(action="update", index=0, opacity=95)])
    s.call("edit_masks", photo_id=copy, expected_recipe_rev=rev, ops=[dict(action="clear")], tool_error=True)
    before = s.call("render_preview", image=True, photo_id=copy, include_histogram=True)
    after = s.call("render_preview", image=True, photo_id=copy, mask_overlay_index=0, clipping_overlay=True)
    assert "image_base64" not in before and "histogram_256" not in after
    assert before["luma_bins_16"] == after["luma_bins_16"]
    assert sum(before["histogram_256"]) == sum(before["luma_bins_16"]) == before["width"]*before["height"]
    assert len(before["histogram_256"]) == 256 and len(before["luma_bins_16"]) == 16
    assert s.call("sample_photo", photo_id=copy, x=.4, y=.5, kind="map_coords")["x"] > 0
    s.call("sample_photo", photo_id=copy, x=.4, y=.5, kind="spot_source", radius=.03)
    s.call("sample_photo", photo_id=copy, x=.4, y=.5, kind="color_range")
    s.call("sample_photo", photo_id=copy, x=.4, y=.5, kind="wb")
    result = s.call("copy_paste_recipe", source_photo_id=photo, target_photo_ids=[copy], modules={"wb": True})
    assert result["results"][0]["status"] == "applied"
    saved = s.call("get_photo", photo_id=copy)["state"]["recipe"]
    assert edit["film"].items() <= saved["film"].items()
    assert len(saved["spots"]) == len(saved["masks"]) == 1 and not saved["optics"]["remove_ca"]
    batch = s.call("batch_cull", photo_ids=[copy, "1"*64, copy, "1"*64], rating=5, flag="Pick")["results"]
    assert [b["status"] for b in batch] == ["applied", "applied", "rejected", "rejected"]
    assert [b["photo_id"] for b in batch] == [copy, copy, "1"*64, "1"*64]
    for action, args in (("auto_stack", {"photo_ids": [copy]}), ("auto_stack", {"cover_id": copy}),
                         ("auto_stack", {"stack_id": "burst"}), ("auto_stack", {"unstack_all": False}),
                         ("stack", {"photo_ids": [copy], "threshold_secs": 2}),
                         ("stack", {"photo_ids": [copy], "unstack_all": False}),
                         ("unstack", {"photo_ids": [copy], "stack_id": "burst"}),
                         ("unstack", {"photo_ids": [copy], "cover_id": copy}),
                         ("unstack", {"photo_ids": [copy], "unstack_all": True, "stack_id": "burst"}),
                         ("set_cover", {"photo_ids": [copy], "stack_id": "burst", "cover_id": copy}),
                         ("set_cover", {"stack_id": "burst", "cover_id": copy, "threshold_secs": 0})):
        assert "applicable" in s.call("manage_stacks", action=action, invalid=True, **args)["message"]
    s.call("manage_stacks", action="stack", photo_ids=[copy, photo], stack_id="burst")
    s.call("manage_stacks", action="set_cover", stack_id="burst", cover_id=copy)
    assert len(s.call("manage_stacks", action="unstack", stack_id="burst", unstack_all=True)["results"]) == 2
    s.call("manage_smart_albums", action="save", name=" Picks ", query="rating:5")
    assert s.call("catalog_info")["smart_albums"][0]["name"] == "Picks"
    s.call("manage_smart_albums", action="delete", name="Picks")
    for dest in (root, root.parent):
        s.call("export_photos", photo_ids=[copy], out_dir=str(dest), format="jpeg", invalid=True)
    results = s.call("export_photos", photo_ids=[copy,copy], out_dir=str(out), format="jpeg", max_edge=256)["results"]
    assert [r["status"] for r in results] == ["exported"], results
    results.extend(s.call("export_photos", photo_ids=[copy], out_dir=str(out), format="jpeg", max_edge=256)["results"])
    assert results[1]["path"].endswith(" (2).jpg")
    assert all(Path(r["path"]).stat().st_size == r["bytes"] > 0 for r in results)
    s.call("trash_photos", photo_ids=[photo])
    assert s.call("import_folder", path=str(root / "in"))["skipped"] >= 1
    assert s.call("get_photo", photo_id=photo)["state"]["deleted"]
    s.call("restore_photos", photo_ids=[photo])
    return copy


def transport(work):
    """Fault-inject a lost acknowledgement, overload, conflicts and a large paste."""
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def respond(self, status, body):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            if status == 503:
                self.send_header("Retry-After", "60" if state["busy"] else "0")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/health":
                return self.respond(200, dict(photos=201, seq=1, capabilities={"cas_recipe": state["cas"], "import_scan": True, "import_restricted": True}))
            if self.path.startswith("/api/sync?"):
                return self.respond(200, dict(epoch="pinned", seq=1, ops=[], has_more=False, reset_required=False))
            if self.path == "/api/facets":
                return self.respond(200, {})
            if self.path.startswith("/api/photos/"):
                if state["read_error"]:
                    return self.respond(state["read_error"], {"error": "short_code", "message": "specific server message"})
                state["reads"] += 1
                if state["reads"] == 1:
                    return self.respond(503, {})
                photo = self.path.split("/")[-1]
                recipe = {}
                if photo == source:
                    brush = dict(Brush=dict(radius=.01, points=[dict(x=.5, y=.3)]*512))
                    recipe = dict(masks=[dict(components=[dict(shape=brush)]*2)])
                return self.respond(200, dict(meta=dict(id=photo, filename="two.jpg", width=16, height=12),
                                              state=dict(recipe=recipe, recipe_rev=7)))
            self.respond(404, {})

        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            assert self.headers["Content-Type"].startswith("application/json")
            assert self.headers["Host"] == f"127.0.0.1:{self.server.server_port}"
            if self.path.endswith("/export"):
                state["exports"] += 1
                if state["busy"]:
                    waiting.set()
                    return self.respond(503, {})
                if state["exports"] <= 5:
                    return self.respond(503, {})
                return self.respond(200, b"export")
            data = json.loads(body)
            if self.path == "/api/import/folder":
                if data["scan_only"]:
                    return self.respond(200, dict(files=["one.jpg", "two.jpg", "three.jpg", "four.jpg"], ignored=4))
                imports.append(data["selected_file"])
                if len(imports) == 1:
                    return self.respond(200, dict(added=1, skipped=2, storage_errors=0, failed=1,
                                                  photo_ids=[source], errors=["previous error"]))
                if len(imports) == 2:
                    return self.respond(400, {"message": "file changed"})
                return self.respond(503, {"message": "import busy"})
            assert data["epoch"] == "pinned"
            if state["fault"]:
                attempts.append(body)
                if state["fault"] == "disconnect":
                    self.close_connection = True
                    return
                if state["fault"] == "retry" and len(attempts) == 1:
                    return self.respond(503, {"message": "busy"})
                if state["fault"] == "partial" and len(attempts) > 1:
                    return self.respond(503, {"message": "chunk busy"})
            if self.path == "/api/ops":
                chunks.append(len(body))
                results = [dict(op_id=o["op_id"], status="applied") for o in data["ops"]]
                return self.respond(200, dict(seq=2, applied=[], results=results))
            assert self.path.endswith("/recipe") and data["expected_recipe_rev"] == 7
            posts.append(body)
            if len(posts) == 1:
                # The commit was accepted, but the connection disappeared.
                self.close_connection = True
                return
            code = state["code"]
            result = dict(seq=2, status="duplicate" if len(posts) == 2 else "applied",
                          current_recipe_rev=8, updated_at_ms=100)
            if code == 412:
                result.update(status="conflict", error="CONFLICT")
            self.respond(code, result)

    posts, chunks = [], []
    state = dict(cas=False, code=200, reads=0, exports=0, busy=False, read_error=0, fault=None)
    waiting = threading.Event()
    attempts, imports = [], []
    source = "a"*64
    ids = [f"{i:064x}" for i in range(1,201)]
    dest = work/"retry"
    dest.mkdir()
    with http.server.HTTPServer(("127.0.0.1",0),Handler) as mock:
        thread = threading.Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{mock.server_port}"
            with Session("--server",url,"--allow-export",work,"--allow-import",work) as s:
                edit = dict(photo_id=ids[0],patch={"tone":{"contrast":4}})
                s.call("patch_recipe",tool_error=True,**edit)
                assert not posts
                state["cas"] = True
                assert s.call("patch_recipe",**edit)["status"] == "duplicate"
                assert posts[0] == posts[1]
                s.call("patch_recipe",**edit)
                assert json.loads(posts[-1])["op_id"] != json.loads(posts[0])["op_id"]
                state["code"] = 412
                assert s.call("edit_masks",tool_error=True,photo_id=ids[0],ops=[dict(action="clear")])["current_recipe_rev"] == 8
                state["code"] = 409
                s.call("patch_recipe",tool_error=True,**edit)
                assert len(posts) == 5
                state["code"] = 200
                results = s.call("copy_paste_recipe",source_photo_id=source,target_photo_ids=ids,modules=dict(masks=True))
                assert len(results["results"]) == 200 and len(posts[5:]) == 200
                assert sum(map(len,posts[5:])) > 2**21 and max(map(len,posts)) <= 2**21
                assert len({json.loads(body)["op_id"] for body in posts[5:]}) == 200
                s.call("batch_cull",photo_ids=ids,caption="z"*16000)
                assert len(chunks) == 2 and max(chunks) <= 2**21
                s.call("export_photos",photo_ids=ids[:1],out_dir=str(dest),format="jpeg")
                assert state["exports"] == 6 and (dest/"two.jpg").read_bytes() == b"export"
                for code in (400, 403, 404, 409, 412, 503):
                    state["read_error"] = code
                    err = s.call("get_photo", photo_id=source, invalid=code == 400, tool_error=code != 400)
                    assert "specific server message" in err["message"], err
                state["read_error"] = 0
                for name, args in (("patch_recipe", edit), ("batch_cull", dict(photo_ids=ids[:3], rating=3)),
                                   ("create_virtual_copy", dict(source_photo_id=source))):
                    for fault in ("retry", "disconnect"):
                        attempts.clear()
                        state["fault"] = fault
                        result = s.call(name, **args, tool_error=fault == "disconnect")
                        assert len(attempts) == 2 and attempts[0] == attempts[1]
                        if fault == "disconnect":
                            assert result["code"] == "OUTCOME_UNKNOWN"
                            if name == "create_virtual_copy":
                                assert result["photo_id"] == json.loads(attempts[0])["ops"][0]["photo_id"]
                            if name == "batch_cull":
                                assert [r["status"] for r in result["results"]] == ["unknown"]*3
                attempts.clear()
                state["fault"] = "partial"
                partial = s.call("batch_cull", photo_ids=ids, rating=2, flag="Pick", color_label="Blue", tool_error=True)
                assert partial["code"] == "OUTCOME_UNKNOWN" and partial["message"] == "chunk busy"
                assert [r["status"] for r in partial["results"]] == ["applied"]*200 + ["unknown"]*200 + ["not_attempted"]*200
                assert len(attempts) == 5 and len(set(attempts[1:])) == 1
                state["fault"] = None
                report = s.call("import_folder", path=str(work), tool_error=True)
                assert imports == ["one.jpg", "two.jpg", "three.jpg"] and report["photo_ids"] == [source]
                assert (report["added"], report["skipped"], report["failed"], report["ignored"]) == (1, 2, 3, 4)
                assert report["not_attempted"] == 1
                assert report["errors"] == ["previous error", "two.jpg: file changed", "three.jpg: import busy"]
                state["busy"] = True
                token = s.send("tools/call", dict(name="export_photos", arguments=dict(
                    photo_ids=ids[:1], out_dir=str(dest), format="jpeg")))
                assert waiting.wait(timeout=5)
                start = time.monotonic()
                s.send("notifications/cancelled", {"requestId": token}, True)
                assert s.call("catalog_info")["total"] == 201
                assert time.monotonic()-start < 3 and not (dest/"two (2).jpg").exists()
                state["busy"] = False
        finally:
            mock.shutdown()
            thread.join()
    print("PASS capabilities, frozen retries, 409/412 handling, 503 recovery and 200-photo batches")


def offline_checks(work, data):
    for path in (work/"typo", work/"empty"):
        if path.name == "empty":
            path.mkdir()
        for cmd in ([MCP, "--data", path], [CLI, "--data", path, "info"]):
            result = subprocess.run(cmd, input=b"", capture_output=True, timeout=10)
            assert result.returncode and b"--init" in result.stderr and not result.stdout
            assert not (path/"sync.ndjson").exists()
        assert not path.exists() or not list(path.iterdir())
    assert cli(["--data", work/"cli-init", "--init"], "info")["total"] == 0
    with subprocess.Popen([MCP, "--data", data, "--init"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE) as proc:
        try:
            proc.stdin.write(b"{\n")
            proc.stdin.flush()
            assert json.loads(proc.stdout.readline())["error"]["code"] == -32700
            proc.stdout.close()
            proc.stdin.write(b"{\n")
            proc.stdin.flush()
            assert proc.wait(timeout=5) == 0, proc.stderr.read()
            assert not proc.stdin.closed and cli(["--data", data], "info")["total"] == 0
        finally:
            if proc.poll() is None:
                proc.kill()
    print("PASS offline initialization safeguards and broken-stdout lock release")


def resources(s, photo):
    items = s.request("resources/list", {})["resources"]
    assert {r["uri"] for r in items} == {"soret://catalog", "soret://controls"}
    templates = s.request("resources/templates/list", {})["resourceTemplates"]
    assert {t["uriTemplate"] for t in templates} == {"soret://photo/{id}", "soret://photo/{id}/recipe"}

    def read(uri):
        content, = s.request("resources/read", dict(uri=uri))["contents"]
        assert content["mimeType"] == "application/json" and content["uri"] == uri
        return json.loads(content["text"])

    assert read("soret://catalog") == s.call("catalog_info")
    assert read("soret://controls") == s.call("list_controls")["controls"]
    record = read("soret://photo/" + photo)
    assert "source_path" not in record["meta"] and record == s.call("get_photo", photo_id=photo)
    assert read(f"soret://photo/{photo}/recipe") == record["state"]["recipe"]
    for uri in ("soret://other", "soret://photo/" + "0"*64, "soret://photo/invalid/recipe",
                f"soret://photo/{photo}/extra"):
        s.request("resources/read", dict(uri=uri), -32002)


def lost_control_reply(url):
    if os.name == "nt":
        return
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="soret-rpc-") as root, socket.socket(socket.AF_UNIX) as sock:
        path = str(Path(root)/"test.sock")
        sock.bind(path)
        os.chmod(path, 0o600)
        sock.listen(5)
        sock.settimeout(10)
        calls = []

        def hello():
            with sock.accept()[0] as client:
                request = json.loads(client.makefile("rb").readline())
                assert request["method"] == "hello"
                endpoint = dict(version=1, pid=os.getpid(), transport="unix", socket_path=path,
                                mode="server", http_url=url)
                client.sendall(json.dumps(dict(id=request["id"], result=endpoint)).encode() + b"\n")

        def disconnect():
            hello()  # startup
            hello()  # refresh before dispatch
            with sock.accept()[0] as client:
                calls.append(json.loads(client.makefile("rb").readline())["method"])
            sock.settimeout(1)
            try:
                with sock.accept()[0] as client:
                    calls.append("unexpected retry")
            except socket.timeout:
                pass

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            completed = pool.submit(disconnect)
            with Session("--control", path) as s:
                result = s.call("ui_trigger", action="toggle_pick", tool_error=True)
                assert result["code"] == "OUTCOME_UNKNOWN" and "ui_inspect" in result["message"]
            completed.result(timeout=15)
        assert calls == ["ui_trigger"]
    print("PASS Unix socket mid-write disconnect reports OUTCOME_UNKNOWN without replay")


def check_capture(png, w, h):
    assert png.startswith(b"\x89PNG\r\n\x1a\n") and struct.unpack_from(">II", png, 16) == (w, h)
    assert png[24:26] == b"\x08\x02"  # RGB8
    chunks = []
    offset = 8
    while offset < len(png):
        length, name = struct.unpack_from(">I4s", png, offset)
        if name == b"IDAT":
            chunks.append(png[offset+8:offset+8+length])
        offset += length+12
    raw = zlib.decompress(b"".join(chunks))
    assert len(raw) == h*(3*w+1)
    # Even with PNG row filters, a uniform framebuffer has no more than
    # three channel values plus the filter codes and a few edge residuals.
    assert len(set(raw)) > 32, "blank live window"


def discovery_errors(work, data):
    cache = work/"discovery-errors"
    cache.mkdir()
    args = [CLI, "--control", "auto", "--cache", cache, "--when-closed", "headless"]
    missing = subprocess.run([*args, "info"], capture_output=True, timeout=10)
    assert missing.returncode and b"--data" in missing.stderr
    fallback = [*args, "--data", data, "info"]
    absent = subprocess.run(fallback, capture_output=True, timeout=10)
    assert absent.returncode == 0 and b"headless" in absent.stderr and os.fsencode(data) in absent.stderr
    entry = cache/"agent-control.json"
    entry.write_text(json.dumps(dict(version=999, pid=5)))
    entry.chmod(0o600)
    mismatch = subprocess.run(fallback, capture_output=True, timeout=10)
    assert mismatch.returncode and b"version" in mismatch.stderr and not mismatch.stdout, mismatch
    if os.name != "nt":
        entry.chmod(0o644)
        insecure = subprocess.run(fallback, capture_output=True, timeout=10)
        assert insecure.returncode and b"0600" in insecure.stderr and not insecure.stdout, insecure
        entry.chmod(0o600)
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp, socket.socket(socket.AF_UNIX) as stalled:
            path = str(Path(tmp)/"stalled.sock")
            stalled.bind(path)
            os.chmod(path, 0o600)
            stalled.listen()
            entry.write_text(json.dumps(dict(version=1, pid=5, socket_path=path)))
            timeout = subprocess.run(fallback, capture_output=True, timeout=8)
            assert timeout.returncode and not timeout.stdout and b"headless" not in timeout.stderr, timeout
    print("PASS explicit headless fallback, private discovery, version and handshake errors")


def parked_control(work, desktop):
    if os.name == "nt":
        return
    # Leave the first catalog browse pending so captures cannot settle.
    cache = work/"parked-cache"
    with socket.socket() as catalog, contextlib.ExitStack() as clients:
        catalog.bind(("127.0.0.1", 0))
        catalog.listen()
        url = f"http://127.0.0.1:{catalog.getsockname()[1]}"
        proc = subprocess.Popen([desktop, "--server", url, "--cache", cache, "--control", "auto"],
                                stdout=subprocess.DEVNULL)
        try:
            current = cache/"agent-control.json"
            for _ in range(300):
                assert proc.poll() is None, proc.returncode
                if current.exists():
                    break
                time.sleep(.05)
            path = json.loads(current.read_bytes())["socket_path"]

            def call(method, request_id):
                sock = clients.enter_context(socket.socket(socket.AF_UNIX))
                sock.settimeout(2)
                sock.connect(path)
                sock.sendall(json.dumps(dict(method=method, id=request_id, params={})).encode()+b"\n")
                return clients.enter_context(sock.makefile("rb"))

            waiting = [call("ui_screenshot", i) for i in range(2)]
            assert json.loads(call("hello", 2).readline())["result"]["pid"] == proc.pid
            assert json.loads(call("ui_inspect", 3).readline())["result"]["busy"]
            proc.terminate()
            for i, client in enumerate(waiting):
                answer = json.loads(client.readline())
                assert answer["id"] == i and answer["error"] and answer["result"]["code"] == "BUSY"
            assert proc.wait(timeout=4) == 0
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    print("PASS hello, inspect and quit frames with two parked captures")


def multiple_windows(work, desktop, cache, discovery):
    args = ["--control", "auto", "--cache", cache]
    with contextlib.ExitStack() as idle:
        for _ in range(6):
            if os.name == "nt":
                idle.enter_context(socket.create_connection(("127.0.0.1", discovery["port"]), timeout=4))
            else:
                sock = idle.enter_context(socket.socket(socket.AF_UNIX))
                sock.settimeout(4)
                sock.connect(discovery["socket_path"])
        started = time.monotonic()
        assert "busy" in cli(args, "ui", "inspect")
        assert time.monotonic()-started < 2
    # Reclaim a dead explicit endpoint, publish a newer PID and then leave
    # the older window as the only live instance, without the current alias.
    with tempfile.TemporaryDirectory(dir=None if os.name == "nt" else "/tmp") as tmp:
        path = Path(tmp)/"second"
        if os.name != "nt":
            with socket.socket(socket.AF_UNIX) as stale:
                stale.bind(str(path))
                path.chmod(0o600)
        else:
            with socket.socket() as stale:
                stale.bind(("127.0.0.1", 0))
                path.write_text(json.dumps(dict(discovery, port=stale.getsockname()[1])))
        second = subprocess.Popen([desktop, "--control", path, "--cache", cache, "--data", work/"second-db"],
                                  stdout=subprocess.DEVNULL)
        try:
            specific = cache/f"agent-control-{second.pid}.json"
            for _ in range(300):
                assert second.poll() is None, second.returncode
                if specific.exists():
                    break
                time.sleep(.05)
            assert specific.exists()
            assert cli(args, "info")["total"] == 0
            assert cli(["--control", path], "info")["total"] == 0
        finally:
            second.terminate()
            second.wait(timeout=10)
        if os.name != "nt":
            assert not (cache/"agent-control.json").exists()
            # A killed process leaves both a PID file and an orphan socket.
            with socket.socket(socket.AF_UNIX) as stale:
                stale.bind(str(path))
                path.chmod(0o600)
            specific.write_text(json.dumps(dict(discovery, pid=second.pid, socket_path=str(path))))
            specific.chmod(0o600)
        result = cli([*args, "--when-closed", "headless", "--data", work/"second-db"], "info")
        assert result["total"] == 1 and result["capabilities"]["desktop_control"]
    print("PASS idle connections, stale endpoint recovery and newest live Desktop discovery")


def filtered_control(s, photo, copy):
    s.call("ui_navigate", mode="grid", photo_id=photo, query="")
    assert not s.call("ui_navigate", photo_id=photo)["changed"]
    s.call("ui_navigate", query="nomatch")
    assert s.call("ui_inspect")["photo_id"] == ""
    assert s.call("patch_recipe", photo_id=photo, patch={"tone":{"contrast":21}})["status"] == "applied"
    assert s.call("reset_recipe", photo_id=photo, all=True)["status"] == "applied"
    s.call("ui_navigate", query="edited:false", photo_id=photo)
    assert not s.call("ui_trigger", action="reset_recipe")["changed"]
    result = s.call("patch_recipe", photo_id=photo, patch={"tone":{"contrast":19}})
    assert result["status"] == "applied" and result["presented"] is False, result
    s.call("ui_navigate", query="flag:none", photo_id=photo)
    result = s.call("ui_trigger", action="toggle_pick")
    assert result["changed"] and result["presented"] is False, result
    assert s.call("get_photo", photo_id=photo)["state"]["flag"] == "Pick"
    s.call("ui_navigate", query="", photo_id=photo)
    paste = s.call("copy_paste_recipe", source_photo_id=copy, target_photo_ids=[photo], modules={"tone":True})
    assert paste["results"][0]["status"] == "applied"
    changed = s.call("patch_recipe", photo_id=photo, patch={"wb":{"temp":11}})
    assert changed["status"] == "applied" and changed["recipe"]["tone"]["contrast"] == 23
    assert changed["recipe"]["wb"]["temp"] == 11
    print("PASS filtered edit acknowledgement, inactive HTTP fallback and paste immediately followed by patch")


def headless_control(work, desktop):
    cache = work/"headless-cache"
    cache.mkdir()
    prefs = cache/"preferences.json"
    prefs.write_text('{"control_enabled":true}')
    # A live launch would replace the alias even if it cleaned up on exit.
    alias = cache/"agent-control.json"
    alias.write_text("sentinel")
    out = work/"integrations.png"
    subprocess.run([desktop, "--cache", cache, "--data", work/"headless-data",
                    "--view", "integrations", "--headless-render", out],
                   check=True, timeout=120)
    assert out.stat().st_size > 0 and alias.read_text() == "sentinel"
    assert not list(cache.glob("agent-control-*.json"))
    assert prefs.read_text() == '{"control_enabled":true}'
    print("PASS headless Integrations ignores persisted live control")


def live_control(work, server_url=None):
    desktop = ROOT / ("soret-desktop" + SUFFIX)
    if not server_url:
        headless_control(work, desktop)
    if sys.platform.startswith("linux") and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        print("SKIP live GPU window without a display")
        return
    if server_url:
        parked_control(work, desktop)
    cache = work/("remote-cache" if server_url else "local-cache")
    data = work/"live-catalog"
    args = ["--control", "auto", "--cache", cache]
    source = ["--server", server_url] if server_url else ["--data", data, "--import", ROOT/"scripts/ci_fixture.png"]
    # Cover both persisted startup without a flag and the one-session CLI override.
    cache.mkdir()
    prefs = cache/"preferences.json"
    prefs.write_text(json.dumps({"control_enabled": bool(server_url)}))
    launch_args = ["--cache", cache] if server_url else args
    proc = subprocess.Popen([desktop, *launch_args, *source], stdout=subprocess.DEVNULL)
    current = cache/"agent-control.json"
    specific = cache/f"agent-control-{proc.pid}.json"
    try:
        for _ in range(300):
            assert proc.poll() is None, proc.returncode
            if current.exists():
                break
            time.sleep(.05)
        discovery = json.loads(current.read_bytes())
        assert json.loads(specific.read_bytes()) == discovery and discovery["version"] == 1
        assert discovery["pid"] == proc.pid
        if os.name != "nt":
            path = Path(discovery["socket_path"])
            assert discovery["transport"] == "unix" and len(os.fsencode(path)) < 100
            assert path.stat().st_mode & 0o777 == 0o600
            assert path.parent.stat().st_mode & 0o777 == 0o700
            assert all(f.stat().st_mode & 0o777 == 0o600 for f in (specific, current))
            assert "token" not in discovery
        else:
            assert discovery["transport"] == "tcp" and len(bytes.fromhex(discovery["token"])) == 32
            with socket.create_connection(("127.0.0.1", discovery["port"]), timeout=4) as client:
                client.sendall(b'{"auth":"wrong"}\n')
                assert not client.recv(16)
        if server_url:
            assert discovery["http_url"] == server_url and discovery["mode"] == "server"
        else:
            assert discovery["mode"] == "local" and discovery["http_url"].startswith("http://127.0.0.1:")
            port = int(discovery["http_url"].split(":")[-1])
            assert api(port, "/health")[1]["photos"] == 1
            multiple_windows(work, desktop, cache, discovery)
            api(port, "/api/import/folder", {"path":str(work)}, (403,))
            locked = subprocess.run([CLI, "--data", data, "info"], capture_output=True, timeout=10)
            assert locked.returncode != 0 and b"locked" in locked.stderr
        with Session(*args, "--allow-export", work) as s:
            tools = {t["name"]: t for t in s.request("tools/list", {})["tools"]}
            assert TOOLS | set("ui_inspect ui_navigate ui_apply_recipe ui_undo ui_redo ui_screenshot ui_trigger".split()) == set(tools)
            for name in ("ui_inspect", "ui_screenshot"):
                assert tools[name]["annotations"]["readOnlyHint"]
            for name in ("ui_undo", "ui_redo"):
                assert not tools[name]["annotations"]["idempotentHint"]
            info = s.call("catalog_info")
            assert info["capabilities"]["desktop_control"] and info["mode"] == discovery["mode"]
            s.call("ui_trigger", action="unknown", invalid=True)
            for _ in range(300):
                state = s.call("ui_inspect")
                if state["loaded"] and not state["busy"]:
                    break
                time.sleep(.05)
            assert state["loaded"] and not state["busy"], state
            photo = state["photo_id"]
            record = s.call("get_photo", photo_id=photo)
            initial = record["state"]["recipe"]
            rev = record["state"]["recipe_rev"]
            target = -13 if initial["tone"]["contrast"] != -13 else 8
            assert s.call("ui_navigate", mode="loupe", photo_id=photo, panel="history",
                          wait_settled=True)["state"]["panel"] == "history"
            saved = s.call("save_snapshot", photo_id=photo, name="Before control")["snapshot_id"]
            assert s.call("ui_navigate", mode="loupe", photo_id=photo, panel="curves",
                          query="", clipping=True, rail=False, wait_settled=True)["state"]["panel"] == "curves"
            result = s.call("ui_apply_recipe", photo_id=photo, expected_recipe_rev=rev, patch={"tone":{"contrast":target}})
            assert result["current_recipe_rev"] == rev+1 and result["changed"], result
            assert result["state"]["undo_depth"] == 1
            conflict = s.call("ui_apply_recipe", expected_recipe_rev=rev, recipe=initial, tool_error=True)
            assert conflict["code"] == conflict["error"] == "CONFLICT"
            assert conflict["current_recipe_rev"] == rev+1 and conflict["updated_at_ms"] > 0
            assert s.call("ui_undo")["redo_depth"] == 1
            assert s.call("get_photo", photo_id=photo)["state"]["recipe"] == initial
            assert s.call("ui_redo")["undo_depth"] == 1
            assert s.call("get_photo", photo_id=photo)["state"]["recipe"]["tone"]["contrast"] == target
            assert s.call("patch_recipe", photo_id=photo, patch={"tone":{"contrast":17}})["status"] == "applied"
            assert s.call("ui_inspect")["undo_depth"] == 2
            assert cli(["--control", specific], "ui", "undo")["redo_depth"] == 1
            assert cli(args, "ui", "redo")["undo_depth"] == 2
            assert cli(args, "ui", "trigger", "toggle_rail")["state"]["rail"]
            assert not s.call("ui_trigger", action="toggle_clipping")["state"]["clipping"]
            applied = s.call("apply_snapshot", photo_id=photo, snapshot=saved)
            assert applied["recipe"] == initial and s.call("ui_inspect")["undo_depth"] == 3
            assert s.call("photo_history", photo_id=photo)["entries"][-1]["label"] == "Before control"
            assert s.call("ui_undo")["undo_depth"] == 2
            s.call("delete_snapshot", photo_id=photo, snapshot=saved)
            if server_url:
                print("PASS server-mode Desktop URL, conditional control edit and Undo")
                return
            for name, params in (("reset_recipe", dict(all=True)),
                                 ("edit_spots", dict(ops=[dict(action="add", x=.3, y=.3, src_x=.6, src_y=.6, radius=.04)])),
                                 ("edit_masks", dict(ops=[dict(action="add", name="Sky",
                                    components=[dict(shape={"Linear": dict(x0=.2,y0=.1,x1=.5,y1=.7)})])])),
                                 ("auto_develop", dict(mode="tone",apply=True))):
                before = s.call("ui_inspect")["undo_depth"]
                result = s.call(name, photo_id=photo, **params)
                assert result["status"] == "applied", result
                assert s.call("ui_inspect")["undo_depth"] == before + bool(result["diff"])
            s.call("render_contact_grid", photo_ids=[photo], image=True)
            dest = work/"live-export"
            dest.mkdir()
            exported = s.call("export_photos",photo_ids=[photo],out_dir=str(dest),format="jpeg",max_edge=128)
            assert Path(exported["results"][0]["path"]).is_file()
            cli(args, "ui", "navigate", "--mode", "loupe", "--tool", "masks", "--inspector", "true")
            assert cli(args, "ui", "inspect")["tool"] == "masks"
            result = s.request("tools/call", dict(name="ui_screenshot",arguments=dict(max_edge=640)))
            content = result["content"][1]
            assert content["mimeType"] == "image/png"
            stats = result["structuredContent"]
            assert max(stats["width"],stats["height"]) == 640
            check_capture(base64.b64decode(content["data"]), stats["width"], stats["height"])
            s.call("ui_screenshot", image=True, format="jpeg", max_edge=300)
            shot = work/"live.png"
            size = cli(args,"ui","screenshot","-o",shot,"--max-edge","440")
            check_capture(shot.read_bytes(),size["width"],size["height"])
            jpg = work/"live.JpEg"
            assert cli(args,"ui","screenshot","-o",jpg,"--max-edge","200")["format"] == "jpeg"
            assert jpg.read_bytes().startswith(b"\xff\xd8")
            assert cli(args,"ui","screenshot","-o",jpg,"--max-edge","200","--format","png")["format"] == "png"
            assert jpg.read_bytes().startswith(b"\x89PNG")
            copy = s.call("create_virtual_copy", source_photo_id=photo)["photo_id"]
            depth = s.call("ui_inspect")["undo_depth"]
            inactive = s.call("patch_recipe", photo_id=copy, patch={"tone":{"contrast":23}})
            assert inactive["status"] == "applied" and s.call("ui_inspect")["undo_depth"] == depth
            pair = s.call("ui_navigate", mode="compare", photo_id=photo, compare_photo_id=copy, wait_settled=True)["state"]
            assert pair["compare_photo_id"] == copy and pair["mode"] == "compare"
            s.call("ui_navigate",mode="grid")
            cli(args,"cull","--ids",copy,"--rating","4","--flag","Pick","--add-tags","agent,test")
            assert s.call("get_photo",photo_id=copy)["state"]["rating"] == 4
            cli(args,"stack","--ids",f"{photo},{copy}","--cover-id",photo)
            cli(args,"stack","unstack","--ids",f"{photo},{copy}")
            cli(args,"trash","--ids",copy)
            assert s.call("get_photo",photo_id=copy)["state"]["deleted"]
            cli(args,"restore","--ids",copy)
            assert not s.call("get_photo",photo_id=copy)["state"]["deleted"]
            filtered_control(s, photo, copy)
        if os.name != "nt":
            with socket.create_connection(("127.0.0.1", port), timeout=4) as partial:
                partial.sendall(f"POST /api/ops HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: 400\r\n\r\n{{".encode())
                assert api(port, "/health")[0] == 200
                proc.terminate()
                proc.wait(timeout=3)
        print("PASS live control, local catalog lock, async settlement, active edits, CLI and GPU screenshots")
    finally:
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(timeout=12)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise
        if os.name != "nt" and proc.returncode == 0:
            assert not specific.exists() and not current.exists() and not path.exists()
    if os.name != "nt":
        assert proc.returncode == 0
    assert json.loads(prefs.read_bytes())["control_enabled"] == bool(server_url)
    with Session(*args, "--when-closed", "headless", "--data", data) as s:
        assert not s.call("catalog_info")["capabilities"]["desktop_control"]
        assert len(s.request("tools/list", {})["tools"]) == len(TOOLS)



def remote_ai_cancellation(work):
    if sys.platform not in ("darwin", "linux"):
        return
    from unittest.mock import patch

    root = work / "cancel-ai"
    photos = root / "photos"
    photos.mkdir(parents=True)
    runtime = root / "slow.so"
    log = root / "tiles"
    data = root / "catalog"
    shared = "-dynamiclib" if sys.platform == "darwin" else "-shared"
    subprocess.run([os.environ.get("CC", "cc"), shared, "-fPIC", ROOT / "pkg/ai/tests/slow_runtime.c",
                    "-ldl", "-lpthread", "-lm", "-o", runtime], check=True)
    (root / "model_rgb.onnx").write_bytes(b"test")
    shutil.copyfile(ROOT / "scripts/ci_fixture.png", photos / "small.png")

    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))

    # Sixteen 384 px tile cores, each delayed by 250 ms in the mock runtime.
    header = struct.pack(">2I5B", 1536, 1536, 8, 2, 0, 0, 0)
    (photos / "large.png").write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) +
                                      chunk(b"IDAT", zlib.compress(bytes(1536 * (1 + 3 * 1536)))) + chunk(b"IEND", b""))

    def wait_for(marker, timeout):
        deadline = time.monotonic() + timeout
        while not log.exists() or marker not in log.read_text():
            assert time.monotonic() < deadline, f"missing inference event {marker}"
            time.sleep(.01)

    with patch.dict(os.environ, SORET_AI="1", SORET_MODELS_DIR=str(root), SORET_ORT_PATH=str(runtime),
                    SORET_TEST_TILE_LOG=str(log)), server(data, photos) as port, \
            Session("--server", f"http://127.0.0.1:{port}", "--allow-import", photos) as s:
        assert s.call("import_folder", path=str(photos))["added"] == 2
        ids = {item["filename"]: item["id"] for item in s.call("query_photos")["items"]}
        small = f"/api/photos/{ids['small.png']}/ai"
        large = f"/api/photos/{ids['large.png']}/ai"
        missing = subprocess.run([CLI, "--server", f"http://127.0.0.1:{port}", "ai", "mask", ids["small.png"], "sky"],
                                 capture_output=True, timeout=15)
        assert missing.returncode and b"soret-cli ai download sky-skyseg on the server host" in missing.stderr, missing

        # Hold the original connection open. Cancellation must work even
        # without a disconnect, including for callers that omit the ID.
        for headers, cancel in [({"X-Soret-Job-Id": "direct"}, {"job_id": "direct"}), ({}, {})]:
            log.write_text("")
            with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=5)) as conn:
                conn.request("POST", large, b'{"kind":"denoise"}', {"Content-Type": "application/json", **headers})
                wait_for("T", 5)
                api(port, "/api/ai/cancel", {"job_id": "wrong"}, (404,))
                api(port, "/api/ai/cancel", cancel)
                response = conn.getresponse()
                assert response.status == 400 and b"cancelled" in response.read()
                assert log.read_text() in ("TF", "TTF")

        log.write_text("")
        with subprocess.Popen([CLI, "--server", f"http://127.0.0.1:{port}", "ai", "denoise", ids["large.png"]],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as cli_job:
            wait_for("T", 5)
            cli_job.send_signal(signal.SIGINT)
            assert cli_job.wait(timeout=3) != 0
            wait_for("F", 1.5)
            assert log.read_text() in ("TF", "TTF")

        log.write_text("")
        token = s.send("tools/call", {"name": "ai_denoise", "arguments": {"photo_id": ids["large.png"]}})
        wait_for("T", 10)
        api(port, "/api/ai/cancel", {"job_id": "stale"}, (404,))
        api(port, small, {"kind": "denoise"}, (503,))
        s.send("notifications/cancelled", {"requestId": token}, True)
        wait_for("F", 1.5)
        assert log.read_text() in ("TF", "TTF")
        assert not any(p.is_file() for p in (data / "ai-denoise").rglob("*"))
        model = api(port, small, {"kind": "denoise"})[1]["model"]
        (root / "model_rgb.onnx").unlink()
        assert api(port, small, {"kind": "denoise", "model": model})[1]["model"] == model
        assert s.call("get_photo", photo_id=ids["large.png"])["state"]["recipe_rev"] == 0
        assert len([p for p in (data / "ai-denoise").rglob("*") if p.is_file()]) == 2
    print("PASS remote AI cancellation releases admission between tiles without publishing derivatives")


def denoise_checks(work):
    # Opt in with an existing runtime. The graph is a synthetic ONNX opset 17
    # Sub(input, input) on [1,3,512,512] float32, with no trained parameters.
    runtime = os.environ.get("SORET_TEST_ORT_PATH")
    if not runtime:
        return
    from unittest.mock import patch

    root = work / "denoise"
    photos, out = root / "photos", root / "export"
    photos.mkdir(parents=True)
    out.mkdir()
    shutil.copyfile(ROOT / "scripts/ci_fixture.png", photos / "test.png")
    model = root / "model_rgb.onnx"
    model.write_bytes(base64.b64decode(
        "CAg6WwoSCgJpbgoCaW4SA291dCIDU3ViEgR0ZXN0Wh4KAmluEhgKFggBEhIKAggBCgIIAwoDCIAE"
        "CgMIgARiHwoDb3V0EhgKFggBEhIKAggBCgIIAwoDCIAECgMIgARCAhAR"))
    with patch.dict(os.environ, SORET_MODELS_DIR=str(root), SORET_ORT_PATH=runtime), \
            server(work / "ort-data", root) as port, \
            Session("--server", f"http://127.0.0.1:{port}", "--allow-import", root, "--allow-export", root) as s:
        assert s.call("ai_status")["ort_available"]
        s.call("import_folder", path=str(photos))
        photo = s.call("query_photos")["items"][0]["id"]
        result = s.call("ai_denoise", photo_id=photo, strength=100)
        model_id = result["recipe"]["denoise"]["ai_model"]
        assert model_id.startswith("denoise-rgb-")
        copy = s.call("create_virtual_copy", source_photo_id=photo)["photo_id"]
        cache = work / "ort-data" / "ai-denoise"
        files = {p for p in cache.rglob("*") if p.is_file()}
        assert len(files) == 2
        again = s.call("ai_denoise", photo_id=copy, model=model_id, strength=100)
        assert again["recipe"]["denoise"]["ai_model"] == model_id
        assert {p for p in cache.rglob("*") if p.is_file()} == files
        model.unlink()

        def export(target=photo):
            result = s.call("export_photos", photo_ids=[target], out_dir=str(out), format="png")["results"][0]
            return Path(result["path"]).read_bytes()

        black = export()
        assert export(copy) == black
        s.call("patch_recipe", photo_id=photo, patch={"denoise": {"ai_strength": 50}})
        half = export()
        s.call("patch_recipe", photo_id=photo, patch={"denoise": {"ai_strength": 0}})
        original = export()
        assert len(black) < len(half) and half != original
    print("PASS remote ONNX denoise and cached export with model removed")


def linked_folder_checks(work, fixture):
    data, root, moved = work/"linked-db", work/"Iceland", work/"Moved"
    sub, out = root/"Day 1", work/"exports"/"linked"
    sub.mkdir(parents=True)
    out.mkdir(parents=True)
    shutil.copyfile(fixture, sub/fixture.name)
    args = ["--data", data]
    report = cli(args, "add-folder", root)
    assert report["added"] == 1 and not (data/"originals").exists()
    photo = report["photo_ids"][0]
    alias = work/"ICELAND"
    if alias.exists() and alias.samefile(root):
        assert cli(args, "add-folder", alias)["skipped"] == 1
        nested = subprocess.run([CLI, *args, "add-folder", alias/sub.name], capture_output=True, timeout=30)
        assert nested.returncode == 1 and json.loads(nested.stdout)["failed"] == 1
        assert len(cli(args, "folders")) == 1
    assert cli(args, "rescan")["skipped"] == 1
    with Session(*args) as s:
        facets = s.call("catalog_info")["facets"]
        assert facets["linked"] == 1 and facets["managed"] == 0
        assert len(facets["folders"]) == 2 and str(work) not in json.dumps(facets)
        assert s.call("query_photos", query=f"folder:{json.dumps(str(sub))}")["total"] == 1
        record = s.call("get_photo", photo_id=photo)
        assert record["storage"] == "linked" and "linked_path" not in record["meta"]
        copy = s.call("create_virtual_copy", source_photo_id=photo)["photo_id"]
        s.call("batch_cull", photo_ids=[copy], rating=5, flag="Pick")
        s.call("manage_stacks", action="stack", photo_ids=[copy, photo], stack_id="linked")
    root.rename(moved)
    assert cli(args, "rescan", root)["offline"] == 1
    assert cli(args, "folders")[0]["offline"]
    export = dict(photo_ids=[copy], out_dir=str(out), format="jpeg", max_edge=128)
    with Session(*args, "--allow-export", out.parent) as s:
        assert s.call("catalog_info")["facets"]["folders"][0]["offline"]
        s.call("render_preview", photo_id=copy, image=True, max_edge=128)
        result = s.call("export_photos", tool_error=True, **export)["results"][0]
        assert result["error"] == f"Original offline: {fixture.name}"
    failure = subprocess.run([CLI, *args, "--allow-export", out.parent, "--json", "export",
                              "--ids", copy, "--out", out], capture_output=True, timeout=30)
    assert failure.returncode == 1
    assert json.loads(failure.stdout)["results"][0]["error"] == f"Original offline: {fixture.name}"
    assert not cli(args, "relocate", root, moved)[0]["offline"]
    with Session(*args, "--allow-export", out.parent) as s:
        state = s.call("get_photo", photo_id=copy)["state"]
        assert state["rating"] == 5 and state["flag"] == "Pick" and state["stack_id"] == "linked"
        assert s.call("export_photos", **export)["results"][0]["bytes"] > 0
    assert not (data/"originals").exists()
    assert cli(args, "remove-folder", moved) == []
    assert (moved/sub.name/fixture.name).is_file()
    assert cli(args, "query", "deleted:true")["total"] == 2
    assert cli(args, "add-folder", moved)["added"] == 1
    assert cli(args, "get", copy)["state"]["deleted"] is False
    print("PASS linked folders, offline virtual copy, relocation, removal and MCP export")


def run(work):
    remote_ai_cancellation(work)
    denoise_checks(work)
    transport(work)
    root, data = work/"allowed", work/"catalog"
    offline_checks(work, data)
    folder, out = root/"in", root/"out"
    folder.mkdir(parents=True)
    out.mkdir()
    fixture = next(iter(sorted(RAW.glob("*.ARW"))), ROOT/"scripts/ci_fixture.png")
    shutil.copyfile(fixture, folder/fixture.name)
    linked_folder_checks(work, fixture)
    with Session("--data", data) as s:
        schema_checks(s)
        s.call("query_photos", invalid=True, unexpected="f"*75000)
        s.call("import_folder", path=str(folder), tool_error=True)
        s.call("export_photos", photo_ids=["0"*64], format="jpeg", out_dir=str(out), tool_error=True)
    with server(data,root) as port:
        locked = subprocess.run([MCP,"--data",data], capture_output=True, timeout=10)
        assert locked.returncode and not locked.stdout and b"connect via --server instead" in locked.stderr, locked
        args = ["--server",f"http://127.0.0.1:{port}"]
        with Session(*args,"--allow-import",root,"--allow-export",root) as s:
            info = s.call("catalog_info")
            assert info["capabilities"]["cas_recipe"] and info["capabilities"]["import_enabled"]
            health = api(port, "/health")[1]["capabilities"]
            cli_caps = cli(args, "info")["capabilities"]
            for key in ("libraw_version", "libraw_available"):
                assert info["capabilities"][key] == cli_caps[key] == health[key]
            s.call("import_folder", path=str(work), invalid=True)
            api(port, "/api/import/folder", {"path":str(root/"..")}, (400,))
            try:
                (root/"escape").symlink_to(work,target_is_directory=True)
            except OSError:
                if os.name != "nt":
                    raise
            else:
                s.call("import_folder", path=str(root/"escape"), invalid=True)
                s.call("import_folder", path=str(root), recursive=True, invalid=True)
                s.call("export_photos", photo_ids=["0"*64], out_dir=str(root/"escape"), format="jpeg", invalid=True)
                (root/"escape").unlink()
            with contextlib.closing(http.client.HTTPConnection("127.0.0.1",port,timeout=90)) as events:
                events.request("GET","/api/events")
                stream = events.getresponse()
                assert stream.status == 200
                report = s.call("import_folder", path=str(folder))
                assert report["added"] == 1, report
                assert s.progress[-1]["progress"] == 1
                for _ in range(12):
                    if stream.readline().strip().replace(b" ",b"") == b"event:sync":
                        break
                else:
                    raise AssertionError("missing SSE wake")
            photo = s.call("query_photos")["items"][0]["id"]
            assert "source_path" not in s.call("get_photo",photo_id=photo)["meta"]
            resources(s,photo)
            race(port,photo,info["epoch"])
            copy = exercise(s,photo,root,out)
            verify_sync(port,info["epoch"])
            assert cli(args,"query")["total"] == 2
            assert cli(args,"controls","optics")["controls"][0]["default"]
            assert cli(args,"info")["total"] == 2
            assert cli(args,"auto",photo,"--mode","tone")["status"] == "preview"
            cli(args,"contact","--ids",f"{photo},{copy}","-o",work/"sheet.jpg")
            assert (work/"sheet.jpg").read_bytes()[:2] == b"\xff\xd8"
            c = cli(args,"copy",photo,"--label","scripted")
            assert c["copy_label"] == "scripted"
            target = c["photo_id"]
            key = cli(args, "snapshot", target, "save", "First")["snapshot_id"]
            cli(args, "snapshot", target, "rename", key, "Original look")
            assert cli(args, "snapshot", target, "list")["snapshots"][0]["name"] == "Original look"
            cli(args, "develop", target, "--set", "tone.contrast=-32")
            cli(args, "snapshot", target, "apply", "Original look")
            assert cli(args, "history", target)["entries"][-1]["label"] == "Original look"
            cli(args, "snapshot", target, "delete", key)
            assert not cli(args, "snapshot", target, "list")["snapshots"]
            exported = cli(args,"--allow-export",root,"export","--out",out,"--ids",c["photo_id"],"--format","png","--max-edge","128")
            assert Path(exported["results"][0]["path"]).read_bytes()[:4] == b"\x89PNG"
            assert cli(args,"develop",copy,"--set","tone.exposure_ev=1","--set","tone.contrast=5","--dry-run")["status"] == "preview"
            cli(args,"render",photo,"-o",work/"preview.jpg","--max-edge","128","--quality","91")
            assert (work/"preview.jpg").read_bytes()[:2] == b"\xff\xd8"
        lost_control_reply(args[1])
        live_control(work,args[1])
        missing_lut_checks(port, data, c["photo_id"], work)
    cli(["--data", data], "render", c["photo_id"], "-o", work/"local-fallback.jpg", "--max-edge", "128")
    assert (work/"local-fallback.jpg").read_bytes() == (work/"clean.jpg").read_bytes()
    with Session("--data",data,"--allow-import",root,"--allow-export",root) as s:
        resources(s,photo)
        r = s.call("get_photo",photo_id=photo)
        assert "source_path" not in r["meta"]
        s.call("import_folder",path=str(work),invalid=True)
        assert s.call("import_folder",path=str(folder))["skipped"] == 1
        assert s.call("export_photos",photo_ids=[copy],out_dir=str(out),format="jpeg",max_edge=128)["results"][0]["bytes"] > 0
        s.call("render_preview",photo_id=photo,image=True,max_edge=128)
        s.call("patch_recipe",photo_id=photo,patch={"tone":{"contrast":-1}})
    assert cli(["--data",data],"get",photo)["state"]["recipe"]["tone"]["contrast"] == -1
    env = dict(os.environ, SORET_AI="1", SORET_MODELS_DIR=str(work/"empty-models"))
    missing = subprocess.run([CLI, "--data", data, "ai", "mask", photo, "sky"], env=env, capture_output=True, timeout=30)
    assert missing.returncode and b"soret-cli ai download sky-skyseg" in missing.stderr, missing
    assert b"server host" not in missing.stderr
    if fixture.suffix == ".ARW":
        missing = subprocess.run([CLI, "--data", data, "ai", "denoise", photo], env=env, capture_output=True, timeout=60)
        assert missing.returncode and b"soret-cli ai download denoise-rawnind-bayer" in missing.stderr, missing
    discovery_errors(work,data)
    live_control(work)
    print(f"PASS MCP framing, tools, loopback CAS/SSE, headless lock, CLI and {fixture.name}")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="soret-mcp-") as temp:
        run(Path(temp).resolve())
