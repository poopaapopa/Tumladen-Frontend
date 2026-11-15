import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypescriptModule } from './loadTypescriptModule.mjs';

const { buildRoomSettingsPatch } = loadTypescriptModule('src/utils/roomSettingsPatch.ts');

const patchFor = (key, value) => JSON.parse(JSON.stringify(
  buildRoomSettingsPatch('room-1', key, value),
));

const applyPatch = (room, { roomId, settings, ...fields }) => {
  assert.equal(roomId, room.id);
  return {
    ...room,
    ...fields,
    settings: { ...room.settings, ...settings },
  };
};

test('rapid privacy and timer edits send independent patches before a room_state arrives', () => {
  const room = {
    id: 'room-1',
    name: 'Original room',
    gameType: 'carcassonne',
    maxPlayers: 5,
    isPrivate: false,
    settings: {
      turnTimeSeconds: 120,
      expansions: ['inns_and_cathedrals'],
      bots: [{ difficulty: 'medium' }],
    },
  };

  const privacy = patchFor('isPrivate', true);
  const timer = patchFor('turnTimeSeconds', 0);
  assert.deepEqual(privacy, { roomId: room.id, isPrivate: true });
  assert.deepEqual(timer, { roomId: room.id, settings: { turnTimeSeconds: 0 } });

  for (const updates of [[privacy, timer], [timer, privacy]]) {
    const updated = updates.reduce(applyPatch, room);
    assert.deepEqual(updated, {
      ...room,
      isPrivate: true,
      settings: { ...room.settings, turnTimeSeconds: 0 },
    });
  }
});

test('bot edits preserve privacy, capacity, timer and expansions changed since the UI snapshot', () => {
  const latestRoom = {
    id: 'room-1',
    name: 'Renamed room',
    gameType: 'carcassonne',
    maxPlayers: 6,
    isPrivate: true,
    settings: {
      turnTimeSeconds: 60,
      expansions: ['inns_and_cathedrals'],
      bots: [{ difficulty: 'easy' }],
    },
  };
  const bots = [{ difficulty: 'hard' }];
  const patch = patchFor('bots', bots);

  assert.deepEqual(patch, { roomId: latestRoom.id, settings: { bots } });
  assert.deepEqual(applyPatch(latestRoom, patch), {
    ...latestRoom,
    settings: { ...latestRoom.settings, bots },
  });
});

test('false, zero and empty arrays remain explicit values on the wire', () => {
  for (const [key, value, expected] of [
    ['isPrivate', false, { isPrivate: false }],
    ['turnTimeSeconds', 0, { settings: { turnTimeSeconds: 0 } }],
    ['bots', [], { settings: { bots: [] } }],
    ['expansions', [], { settings: { expansions: [] } }],
  ]) {
    assert.deepEqual(patchFor(key, value), { roomId: 'room-1', ...expected });
  }
});

test('top-level room fields do not include unrelated settings or room values', () => {
  for (const [key, value, expected] of [
    ['name', 'New name', { name: 'New name' }],
    ['maxPlayers', 4, { maxPlayers: 4 }],
    ['gameType', 'carcassonne', { gameType: 'carcassonne' }],
  ]) {
    assert.deepEqual(patchFor(key, value), { roomId: 'room-1', ...expected });
  }
});
