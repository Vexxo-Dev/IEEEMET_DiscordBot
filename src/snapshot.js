import { ChannelType } from 'discord.js';

const CHANNEL_TYPE = new Map([
  [ChannelType.GuildText, 'text'],
  [ChannelType.GuildVoice, 'voice'],
  [ChannelType.GuildCategory, 'category'],
  [ChannelType.GuildAnnouncement, 'announcement'],
  [ChannelType.AnnouncementThread, 'announcement-thread'],
  [ChannelType.PublicThread, 'public-thread'],
  [ChannelType.PrivateThread, 'private-thread'],
  [ChannelType.GuildStageVoice, 'stage'],
  [ChannelType.GuildDirectory, 'directory'],
  [ChannelType.GuildForum, 'forum'],
  [ChannelType.GuildMedia, 'media'],
]);
const KNOWN_TYPES = new Set([...CHANNEL_TYPE.values(), 'unknown']);

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** Reads only the data the planner needs, so the planner stays pure. */
export function liveSnapshot(guild) {
  const roles = [...guild.roles.cache.values()]
    .map((role) => ({
      id: role.id,
      name: role.name,
      position: role.position,
      managed: role.managed,
      protectedReason: role.id === guild.id ? 'everyone' : role.managed ? 'managed' : null,
    }));

  const channels = [...guild.channels.cache.values()]
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      type: CHANNEL_TYPE.get(channel.type) ?? 'unknown',
      parentId: channel.parentId ?? null,
    }));

  return { guildId: guild.id, roles, channels };
}

/** Accepts the same shape from a JSON file, for dry runs without Discord. */
export function jsonSnapshot(raw) {
  if (typeof raw !== 'object' || raw === null) throw new Error('The snapshot must be a JSON object with "roles" and "channels".');
  const roles = Array.isArray(raw.roles) ? raw.roles : [];
  const channels = Array.isArray(raw.channels) ? raw.channels : [];
  return {
    roles: roles.map((role, index) => {
      const name = text(role?.name);
      if (!name) throw new Error(`roles[${index}].name is required in the snapshot.`);
      return {
        id: text(role?.id) || `role-${index}`,
        name,
        position: Number(role?.position ?? 0),
        managed: role?.managed === true,
        protectedReason: text(role?.protectedReason) || null,
      };
    }),
    channels: channels.map((channel, index) => {
      const name = text(channel?.name);
      const type = typeof channel?.type === 'number'
        ? CHANNEL_TYPE.get(channel.type) ?? 'unknown'
        : text(channel?.type).toLowerCase();
      if (!name) throw new Error(`channels[${index}].name is required in the snapshot.`);
      if (!KNOWN_TYPES.has(type)) throw new Error(`channels[${index}].type is not a supported guild channel type.`);
      return { id: text(channel?.id) || `channel-${index}`, name, type, parentId: text(channel?.parentId) || null };
    }),
  };
}
