import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { applyPlan } from '../src/apply.js';
import { buildPlan } from '../src/plan.js';
import { normalizeTemplate } from '../src/template.js';

process.env.ADMIN_USER_IDS = 'allowed-user';
const { isCampAdmin } = await import('../src/commands/apply-template.js');

function makeTemplate() {
  return normalizeTemplate({
    version: 1,
    roles: [{ key: 'camper', name: 'Camper' }],
    categories: [{
      key: 'info',
      name: 'Information',
      channels: [{ key: 'general', name: 'general', type: 'text' }],
    }],
  });
}

function makeGuild(events, failRoleDelete = false) {
  const roles = new Map();
  const channels = new Map();
  const everyone = { id: 'guild', name: '@everyone', position: 0, managed: false };
  const managed = { id: 'managed', name: 'Bot', position: 3, managed: true };
  const oldRole = {
    id: 'old-role',
    name: 'Old role',
    position: 1,
    managed: false,
    async delete() {
      events.push('delete:role');
      if (failRoleDelete) throw new Error('test deletion failure');
      roles.delete(this.id);
    },
  };
  roles.set(everyone.id, everyone);
  roles.set(managed.id, managed);
  roles.set(oldRole.id, oldRole);

  const oldChannel = {
    id: 'old-channel',
    name: 'old-channel',
    type: ChannelType.GuildText,
    parentId: 'old-category',
    async delete() {
      events.push('delete:channel');
      channels.delete(this.id);
    },
  };
  const oldCategory = {
    id: 'old-category',
    name: 'Old category',
    type: ChannelType.GuildCategory,
    parentId: null,
    async delete() {
      events.push('delete:category');
      channels.delete(this.id);
    },
  };
  channels.set(oldChannel.id, oldChannel);
  channels.set(oldCategory.id, oldCategory);

  let createdRole = 0;
  let createdChannel = 0;
  return {
    guild: {
      id: 'guild',
      roles: {
        cache: roles,
        everyone,
        async create(options) {
          events.push('create:role');
          const role = { ...options, id: `new-role-${createdRole++}` };
          roles.set(role.id, role);
          return role;
        },
      },
      channels: {
        cache: channels,
        async create(options) {
          const kind = options.type === ChannelType.GuildCategory ? 'category' : 'channel';
          events.push(`create:${kind}`);
          const channel = { ...options, id: `new-channel-${createdChannel++}` };
          channels.set(channel.id, channel);
          return channel;
        },
      },
    },
    roles,
    channels,
  };
}

test('reset plan deletes every removable resource and schedules the template anew', () => {
  const plan = buildPlan(makeTemplate(), {
    guildId: 'guild',
    roles: [
      { id: 'guild', name: '@everyone', position: 0, protectedReason: 'everyone' },
      { id: 'managed', name: 'Bot', position: 3, managed: true, protectedReason: 'managed' },
      { id: 'old-role', name: 'Old role', position: 1, managed: false },
    ],
    channels: [
      { id: 'old-category', name: 'Old category', type: 'category' },
      { id: 'old-channel', name: 'old-channel', type: 'text' },
      { id: 'old-forum', name: 'old-forum', type: 'forum' },
    ],
  });

  assert.equal(plan.protectedRoles.length, 2);
  assert.deepEqual(plan.summary.delete, { roles: 1, categories: 1, channels: 2, total: 4 });
  assert.deepEqual(plan.summary.create, { roles: 1, categories: 1, channels: 1, total: 3 });
  assert.equal(plan.items.some((item) => item.status === 'skip'), false);
});

test('applyPlan deletes channels before categories and roles, then recreates the template', async () => {
  const template = makeTemplate();
  const plan = buildPlan(template, {
    guildId: 'guild',
    roles: [
      { id: 'guild', name: '@everyone', position: 0, protectedReason: 'everyone' },
      { id: 'managed', name: 'Bot', position: 3, managed: true, protectedReason: 'managed' },
      { id: 'old-role', name: 'Old role', position: 1 },
    ],
    channels: [
      { id: 'old-category', name: 'Old category', type: 'category' },
      { id: 'old-channel', name: 'old-channel', type: 'text' },
    ],
  });
  const events = [];
  const { guild } = makeGuild(events);

  const result = await applyPlan({ plan, guild, actorId: 'admin', delayMs: 0, logger: { error() {} } });

  assert.deepEqual(events, [
    'delete:channel',
    'delete:category',
    'delete:role',
    'create:role',
    'create:category',
    'create:channel',
  ]);
  assert.equal(result.deleted.length, 3);
  assert.equal(result.created.length, 3);
  assert.equal(result.failed.length, 0);
  assert.equal(result.aborted, false);
});

test('applyPlan stops before creating anything when a deletion fails', async () => {
  const plan = buildPlan(makeTemplate(), {
    guildId: 'guild',
    roles: [
      { id: 'guild', name: '@everyone', position: 0, protectedReason: 'everyone' },
      { id: 'old-role', name: 'Old role', position: 1 },
    ],
    channels: [{ id: 'old-channel', name: 'old-channel', type: 'text' }],
  });
  const events = [];
  const { guild } = makeGuild(events, true);

  const result = await applyPlan({ plan, guild, actorId: 'admin', delayMs: 0, logger: { error() {} } });

  assert.equal(result.aborted, true);
  assert.equal(result.failed.length, 1);
  assert.equal(result.created.length, 0);
  assert.equal(events.some((event) => event.startsWith('create:')), false);
});

test('admin authorization uses allowlisted user IDs and still requires Administrator', () => {
  const makeInteraction = (userId, isAdministrator) => ({
    user: { id: userId },
    memberPermissions: {
      has: (permission) => permission === PermissionFlagsBits.Administrator && isAdministrator,
    },
  });

  assert.equal(isCampAdmin(makeInteraction('allowed-user', true)), true);
  assert.equal(isCampAdmin(makeInteraction('unlisted-user', true)), false);
  assert.equal(isCampAdmin(makeInteraction('allowed-user', false)), false);
});
