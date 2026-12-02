"""Tests for the authoritative Origin Server."""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.common.security import resolve_safe_path


def test_origin_health_and_root(origin_app):
    client = TestClient(origin_app)
    assert client.get("/").json()["status"] == "running"
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "healthy"
    assert health.json()["asset_count"] == 2


def test_serve_file_and_conditional_304(origin_app):
    client = TestClient(origin_app)
    first = client.get("/files/hello.txt")
    assert first.status_code == 200
    assert first.text == "Hello from EdgeFlow CDN!"
    etag = first.headers["etag"]
    assert "cache-control" in first.headers
    assert "last-modified" in first.headers

    second = client.get("/files/hello.txt", headers={"If-None-Match": etag})
    assert second.status_code == 304
    assert second.content == b""


def test_head_and_range_requests(origin_app):
    client = TestClient(origin_app)
    head_resp = client.head("/files/hello.txt")
    assert head_resp.status_code == 200
    assert int(head_resp.headers["content-length"]) == len("Hello from EdgeFlow CDN!")
    assert head_resp.content == b""

    partial = client.get("/files/hello.txt", headers={"Range": "bytes=0-4"})
    assert partial.status_code == 206
    assert partial.text == "Hello"
    assert partial.headers["content-range"].startswith("bytes 0-4/")

    bad_range = client.get("/files/hello.txt", headers={"Range": "bytes=999-1005"})
    assert bad_range.status_code == 416


def test_path_traversal_is_blocked(origin_app, work_dir):
    with pytest.raises(HTTPException) as exc:
        resolve_safe_path(work_dir / "origin", "../secret.txt")
    assert exc.value.status_code == 403

    with pytest.raises(HTTPException) as exc_encoded:
        resolve_safe_path(work_dir / "origin", "..%2fsecret.txt")
    assert exc_encoded.value.status_code == 403


def test_admin_asset_upload_requires_key_and_updates_etag(origin_app):
    client = TestClient(origin_app)
    unauth = client.put(
        "/api/origin/assets/hello.txt",
        json={"content": "Tampered"},
    )
    assert unauth.status_code == 401

    old_etag = client.get("/files/hello.txt").headers["etag"]
    updated = client.put(
        "/api/origin/assets/hello.txt",
        headers={"X-Admin-Key": "test-admin-key"},
        json={
            "content": "Updated content v2",
            "cache_control": "public, max-age=120",
        },
    )
    assert updated.status_code == 200
    assert updated.json()["version"] == 2
    assert updated.json()["etag"] != old_etag

    fetched = client.get("/files/hello.txt")
    assert fetched.text == "Updated content v2"
    assert fetched.headers["cache-control"] == "public, max-age=120"


def test_origin_simulated_outage(origin_app):
    client = TestClient(origin_app)
    resp = client.post(
        "/api/origin/simulate",
        headers={"X-Admin-Key": "test-admin-key"},
        json={"simulated_delay_ms": 0, "simulated_outage": True},
    )
    assert resp.status_code == 200
    assert client.get("/files/hello.txt").status_code == 503
    assert client.get("/health").status_code == 503
