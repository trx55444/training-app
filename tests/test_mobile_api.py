"""Exercise the real ASGI router on a temporary database, never production."""
import asyncio
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from training_app import main, account


class MobileApiTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        self.patches = [patch.object(main, "DATA_DIR", root), patch.object(main, "DB_PATH", root / "app.db"),
                        patch.object(main, "LOGIN_USER", "mobile-test"), patch.object(main, "LOGIN_PASSWORD", "synthetic-password-for-mobile-tests")]
        for item in self.patches:
            item.start()
        main.ensure_schema()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.directory.cleanup()

    def http(self, path, body=None, token=None, method=None, content_type="application/json"):
        messages = []

        async def receive():
            return {"type": "http.request", "body": json.dumps(body).encode() if body is not None else b"", "more_body": False}

        async def send(message):
            messages.append(message)

        clean, _, query = path.partition("?")
        headers = [(b"content-type", content_type.encode())]
        if token:
            headers.append((b"authorization", ("Bearer " + token).encode()))
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method or ("POST" if body is not None else "GET"),
                 "scheme": "http", "path": clean, "raw_path": clean.encode(), "query_string": query.encode(), "root_path": "", "headers": headers,
                 "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000)}
        asyncio.run(main.app(scope, receive, send))
        start = next(item for item in messages if item["type"] == "http.response.start")
        raw = b"".join(item.get("body", b"") for item in messages if item["type"] == "http.response.body")
        self.assertIn(b"application/json", dict(start["headers"]).get(b"content-type", b""))
        return start["status"], json.loads(raw)

    def token(self):
        status, response = self.http("/api/mobile/auth/login", {"username": "mobile-test", "password": "synthetic-password-for-mobile-tests"})
        self.assertEqual(status, 200)
        return response["access_token"]

    def test_mobile_reads_require_an_account_session(self):
        for path in ("dashboard", "profile", "progress", "plan", "history", "analytics", "workout-session/current"):
            with self.subTest(path=path):
                self.assertEqual(self.http("/api/mobile/" + path)[0], 401)
                self.assertEqual(self.http("/api/mobile/" + path, token=main.TOKEN)[0], 401)

    def test_login_uses_the_same_account_and_revocable_session(self):
        token = self.token()
        status, profile = self.http("/api/mobile/profile", token=token)
        self.assertEqual(status, 200); self.assertEqual(profile["username"], "mobile-test")
        self.assertEqual(self.http("/api/profile", token=token)[0], 200)
        self.assertEqual(self.http("/api/mobile/auth/logout", {}, token)[0], 200)
        self.assertEqual(self.http("/api/mobile/profile", token=token)[0], 401)

    def test_reads_have_the_same_payload_as_the_existing_api_without_moving_plan(self):
        token = self.token()
        with main.conn() as db:
            before = [tuple(row) for row in db.execute("SELECT * FROM exercise_state ORDER BY exercise")]
        for path in ("dashboard", "profile", "progress", "plan", "history", "analytics?mode=month"):
            with self.subTest(path=path):
                self.assertEqual(self.http("/api/mobile/" + path, token=token), self.http("/api/" + path, token=token))
        with main.conn() as db:
            self.assertEqual(before, [tuple(row) for row in db.execute("SELECT * FROM exercise_state ORDER BY exercise")])

    def test_admin_backup_security_and_unknown_paths_are_not_public_mobile_routes(self):
        token = self.token()
        for path in ("backups", "backups/create", "backups/1/download", "debug/state", "admin/new-start", "profile/security", "profile/other", "unknown"):
            for method in ("GET", "POST"):
                with self.subTest(path=path, method=method):
                    self.assertEqual(self.http("/api/mobile/" + path, {}, token, method)[0], 404)

    def test_mobile_writes_reject_unauthenticated_and_legacy_requests(self):
        for path in ("auth/logout", "profile/measurements", "workout-session/start", "workout-session/progress", "workout-session/complete"):
            with self.subTest(path=path):
                self.assertEqual(self.http("/api/mobile/" + path, {})[0], 401)
                self.assertEqual(self.http("/api/mobile/" + path, {}, main.TOKEN)[0], 401)

    def test_expired_token_cannot_read_or_write(self):
        token = self.token()
        with main.conn() as db:
            db.execute("UPDATE auth_sessions SET expires_at=? WHERE token_hash=?", (int(time.time()) - 1, account.token_hash(token)))
        self.assertEqual(self.http("/api/mobile/profile", token=token)[0], 401)
        self.assertEqual(self.http("/api/mobile/workout-session/start", {}, token)[0], 401)

    def test_mobile_login_retains_failed_attempt_lockout(self):
        for _ in range(10):
            self.assertEqual(self.http("/api/mobile/auth/login", {"username": "mobile-test", "password": "wrong"})[0], 401)
        self.assertEqual(self.http("/api/mobile/auth/login", {"username": "mobile-test", "password": "synthetic-password-for-mobile-tests"})[0], 429)

    def test_weight_measurement_replay_is_shared_with_www_and_does_not_duplicate(self):
        token = self.token()
        body = {"measured_on": main.iso_today(), "weight_kg": 71.2, "request_id": "synthetic-mobile-measurement-1"}
        self.assertEqual(self.http("/api/mobile/profile/measurements", body, token)[0], 200)
        self.assertEqual(self.http("/api/profile/measurements", body, token)[0], 200)
        with main.conn() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM body_measurements").fetchone()[0], 1)

    def test_mobile_progress_and_completion_keep_revision_checks_and_replay(self):
        token = self.token()
        now = main.dt.datetime.now().isoformat(timespec="seconds")
        payload = {"items": [{"exercise": "pushups", "displayName": "Pompki", "sets": [8], "restSeconds": 60}]}
        with main.conn() as db:
            session = db.execute("INSERT INTO workout_sessions(session_date,status,current_step_index,payload_json,progress_json,created_at,updated_at) VALUES(?, 'in_progress', 0, ?, ?, ?, ?)",
                                 (main.iso_today(), json.dumps(payload), json.dumps({"done": {}}), now, now)).lastrowid
        body = {"session_id": session, "expected_revision": 0, "current_step_index": 1, "request_id": "synthetic-progress-request", "progress": {"done": {"0": {"exercise": "pushups", "kind": "set", "value": 9, "success": True}}}}
        first = self.http("/api/mobile/workout-session/progress", body, token)
        self.assertEqual(first[0], 200); self.assertEqual(first[1]["revision"], 1)
        self.assertEqual(self.http("/api/mobile/workout-session/progress", body, token), first)
        stale = {**body, "request_id": "different-request"}
        self.assertEqual(self.http("/api/mobile/workout-session/progress", stale, token)[0], 409)
        finish = {**body, "expected_revision": 1, "request_id": "synthetic-completion-request"}
        self.assertEqual(self.http("/api/mobile/workout-session/complete", finish, token)[0], 200)
        self.assertEqual(self.http("/api/mobile/workout-session/complete", finish, token)[0], 200)
        with main.conn() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM training_events WHERE type='workout'").fetchone()[0], 1)

    def test_only_health_is_anonymous_and_does_not_expose_user_data(self):
        status, payload = self.http("/api/mobile/health")
        self.assertEqual(status, 200)
        self.assertEqual(set(payload), {"ok", "date"})
