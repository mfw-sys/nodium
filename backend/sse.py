import asyncio
import json
import logging
from typing import Any, AsyncGenerator, Optional

logger = logging.getLogger("pinger.sse")

MAX_SSE_GLOBAL_CONNECTIONS = 100
MAX_SSE_USER_CONNECTIONS = 5
MAX_SSE_PUBLIC_GLOBAL = 50
MAX_SSE_PUBLIC_PER_IP = 5


class SSEConnectionLimitError(Exception):
    """Raised when global or per-user/per-IP SSE subscriber limit is reached."""


class SSEHub:
    """Asyncio Queue-based Pub/Sub hub for Server-Sent Events."""

    def __init__(self) -> None:
        self._auth_subscribers: set[asyncio.Queue[str]] = set()
        self._public_subscribers: set[asyncio.Queue[str]] = set()
        self._user_queues: dict[int, set[asyncio.Queue[str]]] = {}
        self._public_ip_queues: dict[str, set[asyncio.Queue[str]]] = {}

    @property
    def active_connections(self) -> int:
        return len(self._auth_subscribers) + len(self._public_subscribers)

    def can_subscribe(
        self,
        user_id: Optional[int] = None,
        client_ip: Optional[str] = None,
    ) -> bool:
        if user_id is not None:
            if len(self._auth_subscribers) >= MAX_SSE_GLOBAL_CONNECTIONS:
                return False
            if len(self._user_queues.get(user_id, ())) >= MAX_SSE_USER_CONNECTIONS:
                return False
            return True

        if len(self._public_subscribers) >= MAX_SSE_PUBLIC_GLOBAL:
            return False
        if client_ip:
            if len(self._public_ip_queues.get(client_ip, ())) >= MAX_SSE_PUBLIC_PER_IP:
                return False
        return True

    def subscribe(
        self,
        user_id: Optional[int] = None,
        client_ip: Optional[str] = None,
    ) -> asyncio.Queue[str]:
        if not self.can_subscribe(user_id, client_ip):
            raise SSEConnectionLimitError("Too many active SSE connections")
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=64)
        if user_id is not None:
            self._auth_subscribers.add(queue)
            self._user_queues.setdefault(user_id, set()).add(queue)
        else:
            self._public_subscribers.add(queue)
            if client_ip:
                self._public_ip_queues.setdefault(client_ip, set()).add(queue)
        return queue

    def unsubscribe(
        self,
        queue: asyncio.Queue[str],
        user_id: Optional[int] = None,
        client_ip: Optional[str] = None,
    ) -> None:
        self._auth_subscribers.discard(queue)
        self._public_subscribers.discard(queue)
        if user_id is not None and user_id in self._user_queues:
            self._user_queues[user_id].discard(queue)
            if not self._user_queues[user_id]:
                self._user_queues.pop(user_id, None)
        if client_ip and client_ip in self._public_ip_queues:
            self._public_ip_queues[client_ip].discard(queue)
            if not self._public_ip_queues[client_ip]:
                self._public_ip_queues.pop(client_ip, None)

    def broadcast(self, event: str, data: Any) -> None:
        try:
            payload = json.dumps(data)
        except Exception as exc:
            logger.error("[sse] marshal error: %s", exc)
            return
        message = f"event: {event}\ndata: {payload}\n\n"
        for queue in list(self._auth_subscribers) + list(self._public_subscribers):
            try:
                queue.put_nowait(message)
            except asyncio.QueueFull:
                # Drop oldest or skip slow client without blocking
                pass

    async def event_stream(self, user_id: Optional[int] = None) -> AsyncGenerator[str, None]:
        queue = self.subscribe(user_id)
        try:
            yield 'event: connected\ndata: {"status":"ok"}\n\n'
            while True:
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield msg
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            self.unsubscribe(queue, user_id)


hub = SSEHub()
