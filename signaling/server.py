"""Opaque WebSocket relay for SDP/ICE exchange between two mental-poker peers.

The relay never parses SDP, never holds a deck and never authorises an action: it
only pairs two named peers inside a room and forwards their JSON text frames.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from starlette.websockets import WebSocketState

LOGGER = logging.getLogger("zk_poker.signaling")

CLOSE_ROOM_FULL = 4009
CLOSE_DUPLICATE_PLAYER = 4008
CLOSE_INVALID_JSON = 4007
CLOSE_INVALID_IDENTITY = 4004
CLOSE_UNSUPPORTED_DATA = 1003
CLOSE_MESSAGE_TOO_BIG = 1009

NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
MAX_ROOM_MEMBERS = 2


class JsonFormatter(logging.Formatter):
    """One JSON object per log line, suitable for container log collectors."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(record.created)),
            "level": record.levelname,
            "event": record.getMessage(),
        }
        for key in ("room", "player", "peers", "rooms"):
            if hasattr(record, key):
                payload[key] = getattr(record, key)
        if record.exc_info:
            payload["error"] = self.formatException(record.exc_info)
        return json.dumps(payload, separators=(",", ":"))


def configure_logging(level: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger("zk_poker")
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level.upper())


@dataclass(frozen=True)
class Settings:
    max_message_bytes: int = 65536
    max_room_name: int = 48
    max_player_name: int = 32
    log_level: str = "INFO"
    allowed_origins: tuple[str, ...] = (
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    )

    @classmethod
    def from_env(cls) -> Settings:
        return cls(
            max_message_bytes=int(os.getenv("ZK_POKER_MAX_MESSAGE_BYTES", "65536")),
            max_room_name=int(os.getenv("ZK_POKER_MAX_ROOM_NAME", "48")),
            max_player_name=int(os.getenv("ZK_POKER_MAX_PLAYER_NAME", "32")),
            log_level=os.getenv("ZK_POKER_LOG_LEVEL", "INFO"),
            allowed_origins=tuple(
                origin.strip()
                for origin in os.getenv(
                    "ZK_POKER_CORS_ORIGINS",
                    "http://localhost:5173,http://127.0.0.1:5173,"
                    "http://localhost:4173,http://127.0.0.1:4173",
                ).split(",")
                if origin.strip()
            ),
        )


@dataclass
class Room:
    name: str
    peers: dict[str, WebSocket] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)


@dataclass
class JoinResult:
    room: Room | None
    error_code: int | None
    existing_players: list[str]


class RelayHub:
    """In-memory room registry. Membership mutations are guarded by a lock."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._rooms: dict[str, Room] = {}
        self._lock = threading.Lock()

    def join(self, room_name: str, player: str, websocket: WebSocket) -> JoinResult:
        with self._lock:
            room = self._rooms.get(room_name)
            if room is None:
                room = Room(name=room_name)
                self._rooms[room_name] = room
            if len(room.peers) >= MAX_ROOM_MEMBERS:
                return JoinResult(None, CLOSE_ROOM_FULL, sorted(room.peers))
            if player in room.peers:
                return JoinResult(None, CLOSE_DUPLICATE_PLAYER, sorted(room.peers))
            existing = sorted(room.peers)
            room.peers[player] = websocket
        return JoinResult(room, None, existing)

    def leave(self, room_name: str, player: str, websocket: WebSocket) -> list[str]:
        with self._lock:
            room = self._rooms.get(room_name)
            if room is None:
                return []
            current = room.peers.get(player)
            if current is websocket:
                room.peers.pop(player, None)
            remaining = sorted(room.peers)
            if not room.peers:
                self._rooms.pop(room_name, None)
            return remaining

    def peer(self, room_name: str, player: str) -> WebSocket | None:
        with self._lock:
            room = self._rooms.get(room_name)
            if room is None:
                return None
            return room.peers.get(player)

    def stats(self) -> dict[str, int]:
        with self._lock:
            peers = sum(len(room.peers) for room in self._rooms.values())
            return {"rooms": len(self._rooms), "peers": peers}

    def room_members(self, room_name: str) -> list[str]:
        with self._lock:
            room = self._rooms.get(room_name)
            return sorted(room.peers) if room else []


def _valid_identity(value: str, limit: int) -> bool:
    return 1 <= len(value) <= limit and NAME_PATTERN.match(value) is not None


def _encode_control(event: str, player: str, room: str) -> str:
    return json.dumps(
        {"type": event, "player": player, "room": room},
        separators=(",", ":"),
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    resolved = settings or Settings.from_env()
    configure_logging(resolved.log_level)
    hub = RelayHub(resolved)
    app = FastAPI(
        title="zk-poker signaling relay",
        version="1.0.0",
        description="Opaque SDP/ICE relay for two-player mental-poker rooms.",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[origin for origin in resolved.allowed_origins],
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
    )
    app.state.hub = hub
    app.state.settings = resolved

    @app.get("/healthz")
    async def healthz() -> dict[str, Any]:
        stats = hub.stats()
        return {
            "status": "ok",
            "rooms": stats["rooms"],
            "peers": stats["peers"],
            "max_message_bytes": resolved.max_message_bytes,
            "version": app.version,
        }

    async def reject(websocket: WebSocket, code: int, reason: str) -> None:
        await websocket.accept()
        await websocket.close(code=code, reason=reason)
        LOGGER.info("connection rejected", extra={"peers": 0})

    @app.websocket("/ws/{room}/{player}")
    async def signaling(websocket: WebSocket, room: str, player: str) -> None:
        if not _valid_identity(room, resolved.max_room_name):
            await reject(websocket, CLOSE_INVALID_IDENTITY, "invalid room name")
            return
        if not _valid_identity(player, resolved.max_player_name):
            await reject(websocket, CLOSE_INVALID_IDENTITY, "invalid player name")
            return

        await websocket.accept()
        joined = hub.join(room, player, websocket)
        if joined.room is None or joined.error_code is not None:
            code = joined.error_code or CLOSE_ROOM_FULL
            await websocket.close(code=code, reason="room unavailable")
            LOGGER.info(
                "join refused",
                extra={"room": room, "player": player, "peers": len(joined.existing_players)},
            )
            return

        for existing in joined.existing_players:
            peer = hub.peer(room, existing)
            if peer is not None and peer.client_state == WebSocketState.CONNECTED:
                try:
                    await peer.send_text(_encode_control("peer_joined", player, room))
                except RuntimeError:
                    LOGGER.warning("peer_joined delivery failed", extra={"room": room, "player": existing})
        LOGGER.info(
            "peer joined",
            extra={"room": room, "player": player, "peers": len(joined.existing_players) + 1},
        )

        try:
            while True:
                message = await websocket.receive()
                if message.get("type") == "websocket.disconnect":
                    break
                text = message.get("text")
                if text is None:
                    await websocket.close(code=CLOSE_UNSUPPORTED_DATA, reason="text frames only")
                    break
                if len(text.encode("utf-8")) > resolved.max_message_bytes:
                    await websocket.close(code=CLOSE_MESSAGE_TOO_BIG, reason="message too large")
                    break
                try:
                    json.loads(text)
                except json.JSONDecodeError:
                    await websocket.close(code=CLOSE_INVALID_JSON, reason="invalid json")
                    break
                other = [name for name in hub.room_members(room) if name != player]
                if not other:
                    LOGGER.info("message dropped without peer", extra={"room": room, "player": player})
                    continue
                peer = hub.peer(room, other[0])
                if peer is None or peer.client_state != WebSocketState.CONNECTED:
                    continue
                try:
                    await peer.send_text(text)
                except RuntimeError:
                    LOGGER.warning("relay delivery failed", extra={"room": room, "player": player})
        except WebSocketDisconnect:
            LOGGER.info("peer disconnected", extra={"room": room, "player": player})
        finally:
            remaining = hub.leave(room, player, websocket)
            for name in remaining:
                peer = hub.peer(room, name)
                if peer is not None and peer.client_state == WebSocketState.CONNECTED:
                    try:
                        await peer.send_text(_encode_control("peer_left", player, room))
                    except RuntimeError:
                        LOGGER.warning("peer_left delivery failed", extra={"room": room, "player": name})
            LOGGER.info(
                "peer left",
                extra={"room": room, "player": player, "peers": len(remaining)},
            )

    return app


app = create_app()
