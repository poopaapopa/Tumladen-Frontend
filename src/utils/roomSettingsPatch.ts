import type { SettingValue, UpdateRoomSettingsPayload } from '@/types/room';

export const buildRoomSettingsPatch = (
  roomId: string,
  key: string,
  value: SettingValue,
): UpdateRoomSettingsPayload => {
  switch (key) {
    case 'name':
      return { roomId, name: String(value) };
    case 'gameType':
      return { roomId, gameType: String(value) };
    case 'maxPlayers':
      return { roomId, maxPlayers: Number(value) };
    case 'isPrivate':
      return { roomId, isPrivate: Boolean(value) };
    default:
      return { roomId, settings: { [key]: value } };
  }
};
