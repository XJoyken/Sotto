from fastapi.testclient import TestClient

from app.main import create_app


def test_health_reports_status_and_version() -> None:
    client = TestClient(create_app())

    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": "0.1.0"}
