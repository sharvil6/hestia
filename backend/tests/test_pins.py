"""Pins are per-user favourites kept at the top of the home page."""

from auth.deps import get_current_user
from main import app
from models import User


def _recipe(client, title="Dal"):
    r = client.post("/recipes/", json={"title": title, "ingredients": [], "instructions": [], "tags": []})
    assert r.status_code == 200
    return r.json()["id"]


def test_pin_list_unpin(client):
    rid = _recipe(client)
    assert client.get("/pins/").json() == []

    r = client.put(f"/pins/{rid}")
    assert r.status_code == 200
    assert r.json()["recipe_id"] == rid

    assert [p["recipe_id"] for p in client.get("/pins/").json()] == [rid]

    assert client.delete(f"/pins/{rid}").status_code == 200
    assert client.get("/pins/").json() == []


def test_pin_and_unpin_are_idempotent(client):
    rid = _recipe(client)
    first = client.put(f"/pins/{rid}").json()
    again = client.put(f"/pins/{rid}")
    assert again.status_code == 200
    assert again.json()["pinned_at"] == first["pinned_at"]
    assert len(client.get("/pins/").json()) == 1

    assert client.delete(f"/pins/{rid}").status_code == 200
    assert client.delete(f"/pins/{rid}").status_code == 200


def test_newest_pin_first(client):
    a, b = _recipe(client, "A"), _recipe(client, "B")
    client.put(f"/pins/{a}")
    client.put(f"/pins/{b}")
    assert [p["recipe_id"] for p in client.get("/pins/").json()] == [b, a]


def test_pin_missing_recipe_404(client):
    assert client.put("/pins/does-not-exist").status_code == 404


def test_deleting_recipe_drops_its_pin(client):
    rid = _recipe(client)
    client.put(f"/pins/{rid}")
    assert client.delete(f"/recipes/{rid}").status_code == 200
    assert client.get("/pins/").json() == []


def test_pins_are_private_per_user(client):
    rid = _recipe(client)
    client.put(f"/pins/{rid}")

    app.dependency_overrides[get_current_user] = lambda: User(id="2", display_name="Dad")
    assert client.get("/pins/").json() == []
    # Dad unpinning doesn't touch Mom's pin.
    client.delete(f"/pins/{rid}")

    app.dependency_overrides[get_current_user] = lambda: User(id="1", display_name="Mom", is_admin=True)
    assert [p["recipe_id"] for p in client.get("/pins/").json()] == [rid]
