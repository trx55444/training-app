"""Account isolation through the real WWW and mobile API routes."""
import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from training_app import main


class MultiAccountTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        for setting, value in {
            "DATA_DIR": root,
            "DB_PATH": root / "app.db",
            "LOGIN_USER": "existing-owner",
            "LOGIN_PASSWORD": "owner-test-password",
        }.items():
            scope = patch.object(main, setting, value)
            scope.start()
            self.addCleanup(scope.stop)
        main.ensure_schema()
        with main.conn() as db:
            db.execute("INSERT INTO training_events(event_date,type,exercise,measured_reps) VALUES (?, 'test', 'pushups', 23)",
                       (main.iso_today(),))

    def http(self, path, body=None, token=None):
        return asyncio.run(self.request(path, body, token))

    async def request(self, path, body=None, token=None):
        messages = []

        async def receive():
            return {"type": "http.request", "body": json.dumps(body).encode() if body is not None else b"", "more_body": False}

        async def send(message):
            messages.append(message)

        headers = [(b"content-type", b"application/json")]
        if token:
            headers.append((b"authorization", ("Bearer " + token).encode()))
        scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"},
                 "http_version": "1.1", "method": "POST" if body is not None else "GET",
                 "scheme": "http", "path": path, "raw_path": path.encode(), "root_path": "",
                 "query_string": b"", "headers": headers,
                 "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000)}
        await main.app(scope, receive, send)
        metadata = next(message for message in messages if message["type"] == "http.response.start")
        output = b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body")
        if b"application/json" in dict(metadata["headers"]).get(b"content-type", b""):
            output = json.loads(output)
        return metadata["status"], output

    def register(self, username, path="/api/auth/register"):
        status, response = self.http(path, {"username": username, "password": "new-tenant-password"})
        self.assertEqual(status, 201)
        return response["access_token"]

    def profile(self, token):
        status, response = self.http("/api/profile", token=token)
        self.assertEqual(status, 200)
        return response

    def test_unconfigured_installation_accepts_registration_without_demo_credentials(self):
        root = Path(main.DB_PATH).parent / "fresh"
        with patch.object(main, "DB_PATH", root / "app.db"), patch.object(main, "DATA_DIR", root), \
             patch.object(main, "LOGIN_USER", ""), patch.object(main, "LOGIN_PASSWORD", ""):
            self.assertEqual(self.http("/api/auth/login", {"username": "demo", "password": "training-demo"})[0], 401)
            registered = self.register("demo")
            self.assertEqual(self.profile(registered)["username"], "demo")

    def test_existing_owner_and_open_registration_share_web_and_mobile_access(self):
        status, response = self.http("/api/auth/login", {"username": "existing-owner", "password": "owner-test-password"})
        self.assertEqual(status, 200)
        owner = response["access_token"]
        new_account = self.register("ada", "/api/mobile/auth/register")
        self.assertEqual(self.profile(new_account)["username"], "ada")
        self.assertEqual(self.http("/api/mobile/history", token=new_account), (200, {"items": []}))
        self.assertEqual(self.http("/api/history", token=owner)[1]["items"][0]["measured_reps"], 23)
        self.assertEqual(self.http("/api/auth/register", {"username": "ADA", "password": "different-password"})[0], 409)
        self.assertEqual(self.http("/api/auth/register", {"username": "existing-owner", "password": "different-password"})[0], 409)

    def test_workout_and_measurement_writes_stay_in_the_signed_in_account(self):
        first, second = self.register("first"), self.register("second")
        _, first_started = self.http("/api/mobile/workout-session/start", {}, first)
        _, second_started = self.http("/api/mobile/workout-session/start", {}, second)
        session = first_started["session"]
        self.assertEqual(second_started["session"]["id"], session["id"])
        done = {}
        for exercise in session["payload"]["items"]:
            for repeats in exercise["sets"]:
                done[str(len(done))] = {"kind": "set", "exercise": exercise["exercise"], "value": repeats, "success": True}
        status, _ = self.http("/api/mobile/workout-session/complete",
                              {"session_id": session["id"], "expected_revision": 0, "progress": {"done": done}}, first)
        self.assertEqual(status, 200)
        self.assertTrue(self.http("/api/history", token=first)[1]["items"])
        self.assertEqual(self.http("/api/history", token=second)[1]["items"], [])
        self.assertEqual(self.http("/api/workout-session/current", token=second)[1]["session"]["status"], "in_progress")

        body = {"measured_on": main.iso_today(), "weight_kg": 75, "request_id": "same-request-id"}
        async def save_both():
            return await asyncio.gather(
                self.request("/api/profile/measurements", body, first),
                self.request("/api/profile/measurements", {**body, "weight_kg": 81}, second),
            )
        self.assertEqual([status for status, _ in asyncio.run(save_both())], [200, 200])
        self.assertEqual(self.profile(first)["latest"]["weight_kg"]["value"], 75)
        self.assertEqual(self.profile(second)["latest"]["weight_kg"]["value"], 81)

    def test_renaming_an_account_preserves_its_data_and_only_revokes_its_tokens(self):
        first, second = self.register("first"), self.register("second")
        body = {"username": "second", "currentPassword": "new-tenant-password", "newPassword": "", "confirmPassword": ""}
        self.assertEqual(self.http("/api/profile/security", body, first)[0], 409)
        self.assertEqual(self.profile(first)["username"], "first")
        status, response = self.http("/api/profile/security", {**body, "username": "renamed"}, first)
        self.assertEqual(status, 200)
        self.assertEqual(self.http("/api/profile", token=first)[0], 401)
        self.assertEqual(self.profile(second)["username"], "second")
        self.assertEqual(self.profile(response["access_token"])["username"], "renamed")
        self.assertEqual(self.http("/api/auth/login", {"username": "RENAMED", "password": "new-tenant-password"})[0], 200)

    def test_downloads_only_include_backups_from_the_current_account(self):
        first, second = self.register("first"), self.register("second")
        status, response = self.http("/api/backups/create", {}, first)
        self.assertEqual(status, 200)
        path = f"/api/backups/{response['id']}/download"
        self.assertEqual(self.http(path, token=second)[0], 404)
        status, binary = self.http(path, token=first)
        self.assertEqual(status, 200)
        self.assertTrue(binary.startswith(b"SQLite format 3"))
