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
import socket
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[3]
SUFFIX = ".exe" if os.name == "nt" else ""
MCP, CLI, SERVER = [ROOT / ("soret-" + name + SUFFIX) for name in ("mcp", "cli", "server")]
RAW = Path(os.environ.get("SORET_RAWS_DIR", Path.home() / "Desktop/raws"))
TOOLS = set("""catalog_info query_photos get_photo list_controls render_preview render_contact_grid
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
    for name, tool in tools.items():
        assert tool["inputSchema"]["additionalProperties"] is False
        hints = tool["annotations"]
        assert all(isinstance(hints[k], bool) for k in ("destructiveHint", "readOnlyHint", "idempotentHint"))
    assert "deleted" not in tools["batch_cull"]["inputSchema"]["properties"]
    assert tools["trash_photos"]["annotations"]["destructiveHint"]
    assert not tools["restore_photos"]["annotations"]["destructiveHint"]
    assert "optics" in tools["patch_recipe"]["inputSchema"]["properties"]["patch"]["properties"]
    modules = {m["name"]: m["fields"] for m in s.call("list_controls")["modules"]}
    assert len(modules) == 17 and set(modules["detail"]) == {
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
    cancellation(s, photo, copy)
    auto = s.call("auto_develop", photo_id=copy, mode="both")
    assert auto["status"] == "preview"
    s.call("auto_develop", photo_id=copy, mode="both", apply=True)
    edit = dict(optics=dict(remove_ca=False), tone=dict(exposure_ev=.75))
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
                    return self.respond(200, dict(files=["one.jpg", "two.jpg", "three.jpg"], ignored=4))
                imports.append(data["selected_file"])
                if len(imports) == 1:
                    return self.respond(200, dict(added=1, skipped=2, storage_errors=0, failed=1,
                                                  photo_ids=[source], errors=["previous error"]))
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
                assert imports == ["one.jpg", "two.jpg"] and report["photo_ids"] == [source]
                assert (report["added"], report["skipped"], report["failed"], report["ignored"]) == (1, 2, 2, 4)
                assert report["errors"] == ["previous error", "two.jpg: import busy"]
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


def run(work):
    transport(work)
    root, data = work/"allowed", work/"catalog"
    offline_checks(work, data)
    folder, out = root/"in", root/"out"
    folder.mkdir(parents=True)
    out.mkdir()
    fixture = next(iter(sorted(RAW.glob("*.ARW"))), ROOT/"scripts/ci_fixture.png")
    shutil.copyfile(fixture, folder/fixture.name)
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
            exported = cli(args,"--allow-export",root,"export","--out",out,"--ids",c["photo_id"],"--format","png","--max-edge","128")
            assert Path(exported["results"][0]["path"]).read_bytes()[:4] == b"\x89PNG"
            assert cli(args,"develop",copy,"--set","tone.exposure_ev=1","--set","tone.contrast=5","--dry-run")["status"] == "preview"
            cli(args,"render",photo,"-o",work/"preview.jpg","--max-edge","128","--quality","91")
            assert (work/"preview.jpg").read_bytes()[:2] == b"\xff\xd8"
    with Session("--data",data,"--allow-import",root,"--allow-export",root) as s:
        r = s.call("get_photo",photo_id=photo)
        assert "source_path" not in r["meta"]
        s.call("import_folder",path=str(work),invalid=True)
        assert s.call("import_folder",path=str(folder))["skipped"] == 1
        assert s.call("export_photos",photo_ids=[copy],out_dir=str(out),format="jpeg",max_edge=128)["results"][0]["bytes"] > 0
        s.call("render_preview",photo_id=photo,image=True,max_edge=128)
        s.call("patch_recipe",photo_id=photo,patch={"tone":{"contrast":-1}})
    assert cli(["--data",data],"get",photo)["state"]["recipe"]["tone"]["contrast"] == -1
    print(f"PASS MCP framing, tools, loopback CAS/SSE, headless lock, CLI and {fixture.name}")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="soret-mcp-") as temp:
        run(Path(temp).resolve())
