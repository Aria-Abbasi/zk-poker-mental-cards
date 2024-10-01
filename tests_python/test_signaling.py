"""pytest coverage for the opaque WebSocket signaling relay."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from signaling.server import (
    CLOSE_DUPLICATE_PLAYER,
    CLOSE_INVALID_IDENTITY,
    CLOSE_INVALID_JSON,
    CLOSE_MESSAGE_TOO_BIG,
    CLOSE_ROOM_FULL,
    CLOSE_UNSUPPORTED_DATA,
    Settings,
    create_app,
)


@pytest.fixture()
def client() -> TestClient:
    with TestClient(create_app(Settings(log_level="CRITICAL"))) as test_client:
        yield test_client
    test_client.close()


def _pair(client: TestClient, room: str, left: str = "alice", right: str = "bob"):
    first = client.websocket_connect("/ws/" + room + "/" + left)
    second = client.websocket_connect("/ws/" + room + "/" + right)
    return first, second


def test_healthz_reports_ok_and_limits(client: TestClient) -> None:
    response = client.get("/healthz")
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["version"] == "1.0.0"
    assert payload["max_message_bytes"] == 65536
    assert response.headers["content-type"].startswith("application/json")


def test_healthz_starts_with_empty_registry(client: TestClient) -> None:
    payload = client.get("/healthz").json()
    assert payload["rooms"] == 0
    assert payload["peers"] == 0


def test_healthz_counts_live_rooms_and_peers(client: TestClient) -> None:
    with client.websocket_connect("/ws/counts/alice") as alice:
        with client.websocket_connect("/ws/counts/bob") as bob:
            alice.receive_json()
            payload = client.get("/healthz").json()
            assert payload["rooms"] == 1
            assert payload["peers"] == 2
            assert bob is not None


def test_second_peer_triggers_peer_joined_notification(client: TestClient) -> None:
    with client.websocket_connect("/ws/notify/alice") as alice:
        with client.websocket_connect("/ws/notify/bob"):
            event = alice.receive_json()
            assert event == {"type": "peer_joined", "player": "bob", "room": "notify"}


def test_relay_forwards_offer_from_a_to_b(client: TestClient) -> None:
    with client.websocket_connect("/ws/relay/alice") as alice:
        with client.websocket_connect("/ws/relay/bob") as bob:
            alice.receive_json()
            offer = {"type": "offer", "sdp": "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n", "seq": 1}
            alice.send_json(offer)
            assert bob.receive_json() == offer


def test_relay_forwards_answer_from_b_to_a(client: TestClient) -> None:
    with client.websocket_connect("/ws/answer/alice") as alice:
        with client.websocket_connect("/ws/answer/bob") as bob:
            alice.receive_json()
            answer = {"type": "answer", "sdp": "v=0", "seq": 2}
            bob.send_json(answer)
            assert alice.receive_json() == answer


def test_relay_preserves_nested_payload_and_numbers(client: TestClient) -> None:
    with client.websocket_connect("/ws/nested/alice") as alice:
        with client.websocket_connect("/ws/nested/bob") as bob:
            alice.receive_json()
            payload = {
                "type": "ice",
                "candidate": {"foundation": "1", "port": 51000, "ready": True},
                "trickle": [{"n": 1}, {"n": 2}],
            }
            alice.send_json(payload)
            received = bob.receive_json()
            assert received == payload
            assert received["candidate"]["port"] == 51000


def test_relay_preserves_unicode_text(client: TestClient) -> None:
    with client.websocket_connect("/ws/unicode/alice") as alice:
        with client.websocket_connect("/ws/unicode/bob") as bob:
            alice.receive_json()
            payload = {"type": "chat", "text": "carte blanche \u2660 \u2665 \u00e9"}
            alice.send_json(payload)
            assert bob.receive_json() == payload


def test_third_peer_is_rejected_with_4009(client: TestClient) -> None:
    with client.websocket_connect("/ws/full/alice") as alice:
        with client.websocket_connect("/ws/full/bob") as bob:
            alice.receive_json()
            assert bob is not None
            with client.websocket_connect("/ws/full/carol") as carol:
                with pytest.raises(WebSocketDisconnect) as excinfo:
                    carol.receive_text()
                assert excinfo.value.code == CLOSE_ROOM_FULL


def test_room_capacity_frees_after_a_peer_leaves(client: TestClient) -> None:
    with client.websocket_connect("/ws/capacity/alice") as alice:
        with client.websocket_connect("/ws/capacity/bob") as bob:
            alice.receive_json()
            assert bob is not None
        alice.receive_json()
    with client.websocket_connect("/ws/capacity/carol") as carol:
        with client.websocket_connect("/ws/capacity/dave"):
            assert carol.receive_json() == {"type": "peer_joined", "player": "dave", "room": "capacity"}


def test_duplicate_player_name_is_rejected_with_4008(client: TestClient) -> None:
    with client.websocket_connect("/ws/dupe/alice") as alice:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            with client.websocket_connect("/ws/dupe/alice") as duplicate:
                duplicate.receive_text()
        assert excinfo.value.code == CLOSE_DUPLICATE_PLAYER
        assert alice is not None


def test_peer_left_is_fanned_out_on_disconnect(client: TestClient) -> None:
    with client.websocket_connect("/ws/left/alice") as alice:
        with client.websocket_connect("/ws/left/bob"):
            alice.receive_json()
        assert alice.receive_json() == {"type": "peer_left", "player": "bob", "room": "left"}


def test_rooms_are_isolated(client: TestClient) -> None:
    with client.websocket_connect("/ws/room-one/alice") as alice:
        with client.websocket_connect("/ws/room-one/bob") as bob:
            alice.receive_json()
            with client.websocket_connect("/ws/room-two/carol") as carol:
                with client.websocket_connect("/ws/room-two/dave") as dave:
                    carol.receive_json()
                    alice.send_json({"type": "offer", "room": "one"})
                    carol.send_json({"type": "offer", "room": "two"})
                    assert bob.receive_json() == {"type": "offer", "room": "one"}
                    assert dave.receive_json() == {"type": "offer", "room": "two"}


def test_invalid_json_closes_connection_with_4007(client: TestClient) -> None:
    with client.websocket_connect("/ws/bad-json/alice") as alice:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            alice.send_text("{not json")
            alice.receive_text()
        assert excinfo.value.code == CLOSE_INVALID_JSON


def test_oversize_message_closes_connection_with_1009(client: TestClient) -> None:
    with client.websocket_connect("/ws/big/alice") as alice:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            alice.send_text(json.dumps({"blob": "x" * 70000}))
            alice.receive_text()
        assert excinfo.value.code == CLOSE_MESSAGE_TOO_BIG


def test_custom_message_limit_is_enforced() -> None:
    settings = Settings(max_message_bytes=64, log_level="CRITICAL")
    with TestClient(create_app(settings)) as client:
        with client.websocket_connect("/ws/limit/alice") as alice:
            with pytest.raises(WebSocketDisconnect) as excinfo:
                alice.send_text(json.dumps({"blob": "y" * 100}))
                alice.receive_text()
            assert excinfo.value.code == CLOSE_MESSAGE_TOO_BIG


def test_binary_frames_are_rejected_with_1003(client: TestClient) -> None:
    with client.websocket_connect("/ws/binary/alice") as alice:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            alice.send_bytes(b"\x00\x01\x02")
            alice.receive_text()
        assert excinfo.value.code == CLOSE_UNSUPPORTED_DATA


def test_invalid_room_name_is_rejected_with_4004(client: TestClient) -> None:
    with client.websocket_connect("/ws/bad%20room/alice") as websocket:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            websocket.receive_text()
        assert excinfo.value.code == CLOSE_INVALID_IDENTITY


def test_invalid_player_name_is_rejected_with_4004(client: TestClient) -> None:
    with client.websocket_connect("/ws/valid-room/bad%20player") as websocket:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            websocket.receive_text()
        assert excinfo.value.code == CLOSE_INVALID_IDENTITY


def test_overlong_room_name_is_rejected_with_4004(client: TestClient) -> None:
    room = "r" * 49
    with client.websocket_connect("/ws/" + room + "/alice") as websocket:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            websocket.receive_text()
        assert excinfo.value.code == CLOSE_INVALID_IDENTITY


def test_messages_are_not_echoed_to_the_sender(client: TestClient) -> None:
    with client.websocket_connect("/ws/echo/alice") as alice:
        alice.send_json({"type": "pre-peer", "seq": 1})
        with client.websocket_connect("/ws/echo/bob") as bob:
            assert alice.receive_json() == {"type": "peer_joined", "player": "bob", "room": "echo"}
            alice.send_json({"type": "post-peer", "seq": 2})
            assert bob.receive_json() == {"type": "post-peer", "seq": 2}


def test_message_order_is_preserved(client: TestClient) -> None:
    with client.websocket_connect("/ws/order/alice") as alice:
        with client.websocket_connect("/ws/order/bob") as bob:
            alice.receive_json()
            for sequence in range(3):
                alice.send_json({"type": "candidate", "seq": sequence})
            assert [bob.receive_json()["seq"] for _ in range(3)] == [0, 1, 2]


def test_peer_name_is_available_again_after_reconnect(client: TestClient) -> None:
    with client.websocket_connect("/ws/reconnect/alice") as first:
        assert first is not None
    with client.websocket_connect("/ws/reconnect/alice") as websocket:
        with client.websocket_connect("/ws/reconnect/bob") as bob:
            assert bob is not None
            event = websocket.receive_json()
            assert event == {"type": "peer_joined", "player": "bob", "room": "reconnect"}
