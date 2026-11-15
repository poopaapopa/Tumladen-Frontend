import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHookHarness } from './hookHarness.mjs';
import { loadTypescriptModule } from './loadTypescriptModule.mjs';

async function createSocketFixture({ onKicked = true } = {}) {
  const harness = createHookHarness();
  const sockets = [];
  const events = new Map();
  const timers = new Map();
  const messages = [];
  const user = { token: 'token-1' };
  const counts = { tickets: 0, kicked: 0, disconnected: 0 };
  let roomId = 'room-1';
  let now = 0;
  let timerId = 0;

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    readyState = MockWebSocket.CONNECTING;
    sent = [];
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    receive(envelope) { this.onmessage?.({ data: JSON.stringify(envelope) }); }
    serverClose(code = 1000) {
      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.({ code });
    }
    close() {
      if (this.readyState !== MockWebSocket.CLOSED) this.serverClose();
    }
    handshake() {
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.();
      this.receive({ id: 1, connect: {} });
    }
  }

  const api = loadTypescriptModule('src/api/ws.ts', {
    mocks: {
      react: harness.hooks,
      '@/store/useUserStore': { useUserStore: (selector) => selector(user) },
      './config.ts': { WS_BASE_URL: 'ws://example.test/ws' },
      './room.ts': {
        roomService: { async getWsTicket() { counts.tickets += 1; return { ticket: 'ticket' }; } },
        UnauthorizedError: class extends Error {},
      },
    },
    globals: {
      URL,
      WebSocket: MockWebSocket,
      setTimeout(callback, delay) {
        timers.set(++timerId, { callback, deadline: now + delay });
        return timerId;
      },
      clearTimeout(id) { timers.delete(id); },
      window: {
        addEventListener(type, callback) {
          if (!events.has(type)) events.set(type, new Set());
          events.get(type).add(callback);
        },
        removeEventListener(type, callback) { events.get(type)?.delete(callback); },
      },
    },
  });
  const receive = (message) => messages.push(message);
  const kicked = onKicked ? () => { counts.kicked += 1; } : undefined;
  const disconnected = () => { counts.disconnected += 1; };
  harness.render(() => api.useRoomSocket(roomId, receive, kicked, disconnected));
  await harness.flush();

  return {
    harness, sockets, counts, messages, timers,
    get result() { return harness.result; },
    dispatch(type) { for (const callback of events.get(type) ?? []) callback(); },
    async changeTarget(nextRoomId = roomId, nextToken = user.token) {
      roomId = nextRoomId;
      user.token = nextToken;
      harness.render();
      await harness.flush();
    },
    async advance(milliseconds) {
      const target = now + milliseconds;
      for (;;) {
        const entry = [...timers.entries()]
          .filter(([, timer]) => timer.deadline <= target)
          .sort((a, b) => a[1].deadline - b[1].deadline)[0];
        if (!entry) break;
        timers.delete(entry[0]);
        now = entry[1].deadline;
        await entry[1].callback();
        await harness.flush();
      }
      now = target;
      await harness.flush();
    },
  };
}

async function assertKickStopsReconnect(fixture) {
  await fixture.harness.flush();
  assert.equal(fixture.result.connectionStatus, 'disconnected');
  assert.equal(fixture.result.sendMessage('join_room', { roomId: 'room-1' }), false);
  assert.equal(fixture.timers.size, 0, 'kick clears handshake and reconnect timers');
  fixture.dispatch('offline');
  fixture.dispatch('online');
  fixture.result.reconnect();
  await fixture.advance(60_000);
  assert.equal(fixture.counts.tickets, 1);
  assert.equal(fixture.sockets.length, 1);
  assert.equal(fixture.counts.kicked, 1);
  assert.equal(fixture.counts.disconnected, 1);
  assert.equal(fixture.result.connectionStatus, 'disconnected');
}

for (const transport of ['pub', 'message']) {
  test(`participant_kicked via ${transport} stops close/online/manual reconnect once`, async () => {
    const fixture = await createSocketFixture();
    const socket = fixture.sockets[0];
    socket.handshake();
    socket.receive({ push: { [transport]: { data: { type: 'participant_kicked', payload: { reason: 'kicked_by_owner' } } } } });
    socket.receive({ push: { disconnect: { code: 4500 } } });
    socket.serverClose(4500);
    await assertKickStopsReconnect(fixture);
    fixture.harness.unmount();
  });
}

test('protocol disconnect 4500 stops reconnect when kick notification is lost', async () => {
  const fixture = await createSocketFixture();
  fixture.sockets[0].handshake();
  fixture.sockets[0].receive({ push: { disconnect: { code: 4500 } } });
  fixture.sockets[0].serverClose(1000);
  await assertKickStopsReconnect(fixture);
  fixture.harness.unmount();
});

test('native close 4500 cancels a pending handshake and stops retries without a notification', async () => {
  const fixture = await createSocketFixture();
  assert.equal(fixture.timers.size, 1);
  fixture.sockets[0].serverClose(4500);
  await assertKickStopsReconnect(fixture);
  fixture.harness.unmount();
});

test('ordinary network close retries and restores sending after the handshake', async () => {
  const fixture = await createSocketFixture();
  fixture.sockets[0].handshake();
  fixture.sockets[0].serverClose(1006);
  await fixture.harness.flush();
  assert.equal(fixture.result.connectionStatus, 'reconnecting');
  await fixture.advance(999);
  assert.equal(fixture.counts.tickets, 1);
  await fixture.advance(1);
  assert.equal(fixture.counts.tickets, 2);
  fixture.sockets[1].handshake();
  await fixture.harness.flush();
  assert.equal(fixture.result.connectionStatus, 'connected');
  assert.equal(fixture.result.sendMessage('match_action', { roomId: 'room-1' }), true);
  assert.equal(fixture.sockets[1].sent.at(-1).send.data.type, 'match_action');
  assert.equal(fixture.counts.kicked, 0);
  fixture.harness.unmount();
});

test('online still reconnects ordinary network failures immediately', async () => {
  const fixture = await createSocketFixture();
  fixture.sockets[0].handshake();
  fixture.sockets[0].serverClose(1006);
  fixture.dispatch('online');
  await fixture.harness.flush();
  assert.equal(fixture.counts.tickets, 2);
  fixture.sockets[1].handshake();
  await fixture.advance(1000);
  assert.equal(fixture.counts.tickets, 2);
  assert.equal(fixture.result.connectionStatus, 'connected');
  fixture.harness.unmount();
});

for (const target of ['room', 'token']) {
  test(`changing ${target} resets the terminal state and joins the explicit target`, async () => {
    const fixture = await createSocketFixture();
    fixture.sockets[0].handshake();
    fixture.sockets[0].serverClose(4500);
    await fixture.harness.flush();
    await fixture.changeTarget(target === 'room' ? 'room-2' : 'room-1', target === 'token' ? 'token-2' : 'token-1');
    assert.equal(fixture.counts.tickets, 2);
    fixture.sockets[1].handshake();
    await fixture.harness.flush();
    assert.equal(fixture.result.connectionStatus, 'connected');
    assert.equal(fixture.sockets[1].sent.at(-1).send.data.payload.roomId, target === 'room' ? 'room-2' : 'room-1');
    assert.equal(fixture.counts.kicked, 1);
    fixture.sockets[1].serverClose(4500);
    assert.equal(fixture.counts.kicked, 2, 'new target can independently be kicked');
    fixture.harness.unmount();
  });
}

test('late close from the previous room cannot terminate the new socket', async () => {
  const fixture = await createSocketFixture();
  const previous = fixture.sockets[0];
  previous.handshake();
  await fixture.changeTarget('room-2');
  fixture.sockets[1].handshake();
  previous.serverClose(4500);
  await fixture.harness.flush();
  assert.equal(fixture.result.connectionStatus, 'connected');
  assert.equal(fixture.counts.kicked, 0);
  fixture.harness.unmount();
});

test('kick still reaches onMessage when no dedicated callback is provided', async () => {
  const fixture = await createSocketFixture({ onKicked: false });
  fixture.sockets[0].handshake();
  fixture.sockets[0].receive({ push: { message: { data: { type: 'participant_kicked', payload: { reason: 'kicked_by_owner' } } } } });
  await fixture.harness.flush();
  assert.equal(fixture.messages.length, 1);
  assert.equal(fixture.messages[0].type, 'participant_kicked');
  assert.equal(fixture.result.connectionStatus, 'disconnected');
  fixture.harness.unmount();
});
