import asyncio
from contextlib import closing
import datetime as dt
import json
import sqlite3
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from training_app import account, main


class AccountTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        root = Path(self.work.name)
        self.patches = [patch.object(main, "DATA_DIR", root), patch.object(main, "DB_PATH", root / "app.db"),
                        patch.object(main, "LOGIN_USER", "pi"), patch.object(main, "LOGIN_PASSWORD", "old-test-password-2026"),
                        patch.object(main, "profile_day", return_value=dt.date(2026, 10, 7))]
        for item in self.patches: item.start()
        main.ensure_schema()

    def tearDown(self):
        for item in reversed(self.patches): item.stop()
        self.work.cleanup()

    def http(self, path, payload=None, token=None, authorized=True):
        messages = []
        async def receive():
            return {"type": "http.request", "body": json.dumps(payload).encode() if payload is not None else b"", "more_body": False}
        async def send(message): messages.append(message)
        headers = [(b"content-type", b"application/json")]
        if authorized: headers.append((b"authorization", ("Bearer " + (token or main.TOKEN)).encode()))
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST" if payload is not None else "GET",
                 "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "", "headers": headers,
                 "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000)}
        asyncio.run(main.app(scope, receive, send))
        status = next(message["status"] for message in messages if message["type"] == "http.response.start")
        body = json.loads(b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body"))
        return status, body

    def training(self):
        with main.conn() as db:
            return {name: [dict(row) for row in db.execute(f"SELECT * FROM {name} ORDER BY rowid")]
                    for name in ("training_events", "exercise_state", "workout_sessions", "history_corrections")}

    def personal(self, **changes):
        return {"revision": main.profile()["revision"], "displayName": "Maks", "birthDate": "1995-10-08", "sex": "male", "avatar": "barbell", "avatarColor": "blue", **changes}

    def measurement(self, **changes):
        return {"measured_on": "2026-10-07", "weight_kg": 80.5, "height_cm": 180, "waist_cm": None,
                "note": "rano", "request_id": str(uuid4()), **changes}

    def security(self, **changes):
        return {"username": "maks", "currentPassword": "old-test-password-2026", "newPassword": "new-test-password-2026", "confirmPassword": "new-test-password-2026", **changes}

    def test_bootstrap_preserves_old_login_and_bearer_until_user_changes_credentials(self):
        status, session = self.http("/api/auth/login", {"username": "pi", "password": "old-test-password-2026"}, authorized=False)
        self.assertEqual(status, 200)
        self.assertNotEqual(session["access_token"], main.TOKEN)
        self.assertEqual(self.http("/api/profile", token=session["access_token"])[0], 200)
        self.assertEqual(self.http("/api/profile")[0], 200)
        main.ensure_schema()
        self.assertEqual(main.profile()["username"], "pi")

    def test_public_profile_never_exposes_credentials_sessions_or_failures(self):
        profile = main.profile()
        self.assertIsNone(profile["age"])
        self.assertEqual(profile["measurements"], [])
        for field in ("password_hash", "token_hash", "legacy_enabled", "failures", "locked_until"):
            self.assertNotIn(field, profile)

    def test_login_locks_verification_and_session_creation_against_credential_changes(self):
        original = account.password_matches
        def check_lock(password, encoded):
            with closing(sqlite3.connect(main.DB_PATH, timeout=0)) as other:
                with self.assertRaises(sqlite3.OperationalError):
                    other.execute("BEGIN IMMEDIATE")
            return original(password, encoded)
        with patch.object(account, "password_matches", side_effect=check_lock):
            session = main.login({"username": "pi", "password": "old-test-password-2026"})
        self.assertEqual(self.http("/api/profile", token=session["access_token"])[0], 200)

    def test_password_is_salted_slow_hash_and_not_plaintext(self):
        with main.conn() as db:
            stored = db.execute("SELECT password_hash FROM user_account").fetchone()[0]
        self.assertTrue(stored.startswith("pbkdf2_sha256$600000$"))
        self.assertNotIn("old-test-password", stored)
        self.assertTrue(account.password_matches("old-test-password-2026", stored))
        self.assertNotEqual(stored, account.password_hash("old-test-password-2026"))

    def test_profile_and_age_update_without_touching_training(self):
        before = self.training()
        saved = main.save_profile(self.personal())
        self.assertEqual(saved["age"], 30)
        self.assertEqual(saved["avatar"], "barbell")
        with patch.object(main, "profile_day", return_value=dt.date(2026, 10, 8)):
            self.assertEqual(main.profile()["age"], 31)
        self.assertEqual(self.training(), before)

    def test_profile_conflict_and_invalid_fields_do_not_overwrite(self):
        draft = self.personal(); main.save_profile(draft)
        with self.assertRaises(HTTPException) as error: main.save_profile(draft)
        self.assertEqual(error.exception.status_code, 409)
        for fields in ({"birthDate": "2027-01-01"}, {"sex": []}, {"avatar": "https://example.com/a.svg"}, {"avatarColor": "bad"}, {"password_hash": "bad"}):
            with self.assertRaises(HTTPException) as error: main.save_profile(self.personal(**fields))
            self.assertEqual(error.exception.status_code, 400)

    def test_profile_backup_failure_does_not_save(self):
        before = main.profile()
        with patch.object(main, "create_backup", side_effect=OSError("full")):
            with self.assertRaises(HTTPException): main.save_profile(self.personal())
        self.assertEqual(main.profile(), before)

    def test_measurements_are_chronological_and_latest_non_null_per_metric(self):
        before = self.training()
        main.save_measurement(self.measurement())
        saved = main.save_measurement(self.measurement(measured_on="2026-09-01", weight_kg=82, height_cm=None, waist_cm=90))
        self.assertEqual(saved["latest"]["weight_kg"]["value"], 80.5)
        self.assertEqual(saved["latest"]["height_cm"]["value"], 180)
        self.assertEqual(saved["latest"]["waist_cm"]["value"], 90)
        self.assertEqual([row["measured_on"] for row in saved["measurements"]], ["2026-10-07", "2026-09-01"])
        self.assertEqual(self.training(), before)

    def test_measurement_retry_does_not_duplicate_or_back_up_again(self):
        payload = self.measurement(); main.save_measurement(payload)
        with patch.object(main, "create_backup", side_effect=AssertionError("duplicate backup")):
            saved = main.save_measurement(payload)
        self.assertEqual(len(saved["measurements"]), 1)
        with self.assertRaises(HTTPException) as error: main.save_measurement({**payload, "weight_kg": 81})
        self.assertEqual(error.exception.status_code, 409)

    def test_same_date_requires_explicit_edit_with_revision(self):
        entry = main.save_measurement(self.measurement())["measurements"][0]
        with self.assertRaises(HTTPException) as error: main.save_measurement(self.measurement(weight_kg=81))
        self.assertEqual(error.exception.status_code, 409)
        payload = self.measurement(id=entry["id"], revision=entry["revision"], weight_kg=81)
        saved = main.save_measurement(payload)
        self.assertEqual(saved["latest"]["weight_kg"]["value"], 81)
        self.assertEqual(saved["measurements"][0]["revision"], 2)
        with self.assertRaises(HTTPException) as error: main.save_measurement({**payload, "request_id": str(uuid4())})
        self.assertEqual(error.exception.status_code, 409)

    def test_invalid_measurements_dates_and_empty_entry_are_rejected(self):
        for change in ({"weight_kg": True}, {"weight_kg": float("nan")}, {"weight_kg": 0}, {"weight_kg": 80.55},
                       {"height_cm": 500}, {"measured_on": "2026-10-08"}, {"measured_on": "20261007"},
                       {"weight_kg": None, "height_cm": None, "waist_cm": None}, {"request_id": "bad"}, {"updated_at": "bad"}):
            with self.assertRaises(HTTPException) as error: main.save_measurement(self.measurement(**change))
            self.assertEqual(error.exception.status_code, 400)
        self.assertEqual(main.profile()["measurements"], [])

    def test_measurement_backup_failure_does_not_write(self):
        with patch.object(main, "create_backup", side_effect=OSError("full")):
            with self.assertRaises(HTTPException): main.save_measurement(self.measurement())
        self.assertEqual(main.profile()["measurements"], [])

    def test_changing_password_and_login_revokes_old_sessions_and_legacy_token(self):
        before = self.training()
        old = main.login({"username": "pi", "password": "old-test-password-2026"})["access_token"]
        auth = main.require_auth("Bearer " + old)
        result = main.change_security(self.security(), auth=auth)
        self.assertEqual(result["profile"]["username"], "maks")
        for token in (old, main.TOKEN):
            with self.assertRaises(HTTPException): main.require_auth("Bearer " + token)
        main.require_auth("Bearer " + result["access_token"])
        self.assertEqual(self.http("/api/auth/login", {"username": "pi", "password": "old-test-password-2026"}, authorized=False)[0], 401)
        self.assertEqual(self.http("/api/auth/login", {"username": "maks", "password": "new-test-password-2026"}, authorized=False)[0], 200)
        main.ensure_schema()
        self.assertEqual(main.profile()["username"], "maks")
        self.assertEqual(self.training(), before)

    def test_username_only_change_keeps_password_but_revokes_legacy(self):
        result = main.change_security(self.security(newPassword="", confirmPassword=""), auth={"legacy": True})
        self.assertTrue(result["access_token"])
        main.login({"username": "maks", "password": "old-test-password-2026"})
        with self.assertRaises(HTTPException): main.require_auth("Bearer " + main.TOKEN)

    def test_wrong_current_password_bad_confirmation_and_short_new_password_are_rejected(self):
        for change in ({"currentPassword": "wrong"}, {"confirmPassword": "wrong"}, {"newPassword": "short", "confirmPassword": "short"}, {"username": "invalid name"}):
            status, _ = self.http("/api/profile/security", self.security(**change))
            self.assertEqual(status, 400)
        self.assertEqual(main.profile()["username"], "pi")

    def test_wrong_current_password_does_not_expire_authenticated_session(self):
        token = main.login({"username": "pi", "password": "old-test-password-2026"})["access_token"]
        status, body = self.http("/api/profile/security", self.security(currentPassword="wrong"), token=token)
        self.assertEqual(status, 400)
        self.assertEqual(body["detail"], "Obecne haslo jest nieprawidlowe.")
        self.assertEqual(self.http("/api/profile", token=token)[0], 200)

    def test_account_change_is_blocked_by_active_workout(self):
        with main.conn() as db:
            db.execute("INSERT INTO workout_sessions(session_date,status,payload_json,created_at,updated_at) VALUES('2026-10-07','in_progress','{}','now','now')")
        status, _ = self.http("/api/profile/security", self.security())
        self.assertEqual(status, 409)
        self.assertEqual(main.profile()["username"], "pi")

    def test_failed_account_backup_preserves_credentials(self):
        with patch.object(main, "create_backup", side_effect=OSError("full")):
            status, _ = self.http("/api/profile/security", self.security())
        self.assertEqual(status, 500)
        main.login({"username": "pi", "password": "old-test-password-2026"})

    def test_logout_revokes_only_current_session_and_expiry_is_enforced(self):
        tokens = [main.login({"username": "pi", "password": "old-test-password-2026"})["access_token"] for _ in range(2)]
        main.logout(main.require_auth("Bearer " + tokens[0]))
        with self.assertRaises(HTTPException): main.require_auth("Bearer " + tokens[0])
        main.require_auth("Bearer " + tokens[1])
        with patch.object(account.time, "time", return_value=account.time.time() + account.SESSION_SECONDS + 1):
            with self.assertRaises(HTTPException): main.require_auth("Bearer " + tokens[1])

    def test_lockout_persists_and_expires_after_repeated_wrong_passwords(self):
        for _ in range(10):
            self.assertEqual(self.http("/api/auth/login", {"username": "pi", "password": "wrong"}, authorized=False)[0], 401)
        self.assertEqual(self.http("/api/auth/login", {"username": "pi", "password": "old-test-password-2026"}, authorized=False)[0], 429)
        with patch.object(account.time, "time", return_value=account.time.time() + 301):
            self.assertEqual(self.http("/api/auth/login", {"username": "pi", "password": "old-test-password-2026"}, authorized=False)[0], 200)

    def test_all_profile_routes_and_logout_require_auth(self):
        for path, payload in (("/api/profile", None), ("/api/profile", {}), ("/api/profile/measurements", {}), ("/api/profile/security", {}), ("/api/auth/logout", {})):
            self.assertEqual(self.http(path, payload, authorized=False)[0], 401)

    def test_backup_contains_profile_measurements_and_hashed_credentials(self):
        main.save_profile(self.personal()); main.save_measurement(self.measurement())
        backup = main.create_backup("manual")
        self.assertTrue(main.check_backup(backup["id"])["ok"])


if __name__ == "__main__": unittest.main()
