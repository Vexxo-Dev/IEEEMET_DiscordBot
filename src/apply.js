import { ChannelType, PermissionFlagsBits } from 'discord.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const normalize = (value) => String(value ?? '').trim().toLowerCase();
const errorText = (error) => (error instanceof Error ? error.message : String(error));

function overwritesFor(item, roleIdByName, everyoneId) {
  const overwrites = [];
  const privateRoles = item.overwrites.filter((entry) => entry.access === 'private');
  if (privateRoles.length) {
    overwrites.push({ id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] });
  }
  for (const entry of item.overwrites) {
    const roleId = roleIdByName.get(normalize(entry.roleName));
    if (!roleId) continue;
    if (entry.access === 'private') {
      overwrites.push({ id: roleId, allow: [PermissionFlagsBits.ViewChannel] });
    } else {
      overwrites.push({
        id: roleId,
        allow: [PermissionFlagsBits.ViewChannel],
        deny: [
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.SendMessagesInThreads,
          PermissionFlagsBits.AddReactions,
          PermissionFlagsBits.CreatePublicThreads,
          PermissionFlagsBits.CreatePrivateThreads,
        ],
      });
    }
  }
  return overwrites;
}

/** Deletes the planned guild resources, then recreates the template. */
export async function applyPlan({ plan, guild, actorId, delayMs = 400, dryRun = false, logger = console }) {
  const result = { deleted: [], created: [], failed: [], dryRun, aborted: false };
  if (dryRun) return result;

  const reason = `apply_template reset by ${actorId}`;
  const pendingDeletes = plan.items.filter((item) => item.status === 'delete');
  const channelDeletes = pendingDeletes
    .filter((item) => item.kind !== 'role')
    .sort((left, right) => Number(left.kind === 'category') - Number(right.kind === 'category'));
  const roleDeletes = pendingDeletes.filter((item) => item.kind === 'role');

  for (const item of [...channelDeletes, ...roleDeletes]) {
    try {
      const resource = item.kind === 'role'
        ? guild.roles.cache.get(item.existingId)
        : guild.channels.cache.get(item.existingId);
      if (!resource) throw new Error('Resource was not found; run /apply_template again to refresh the plan.');
      await resource.delete(reason);
      result.deleted.push(item);
    } catch (error) {
      result.failed.push({ ...item, error: errorText(error) });
      logger.error?.(`${item.kind} "${item.name}" could not be deleted: ${errorText(error)}`);
      break;
    }
    if (delayMs) await sleep(delayMs);
  }

  if (result.failed.length) {
    result.aborted = true;
    return result;
  }

  const roleIdByName = new Map();
  const pending = plan.items.filter((item) => item.status === 'create');

  for (const item of pending.filter((entry) => entry.kind === 'role')) {
    try {
      const role = await guild.roles.create({
        name: item.role.name,
        color: item.role.color ?? null,
        hoist: item.role.hoist,
        mentionable: item.role.mentionable,
        permissions: item.role.permissions,
        reason,
      });
      roleIdByName.set(normalize(role.name), role.id);
      result.created.push({ ...item, id: role.id });
    } catch (error) {
      result.failed.push({ ...item, error: errorText(error) });
      logger.error?.(`Role "${item.name}" could not be created: ${errorText(error)}`);
    }
    if (delayMs) await sleep(delayMs);
  }

  const categoryIdByKey = new Map();
  for (const item of pending.filter((entry) => entry.kind === 'category')) {
    try {
      const category = await guild.channels.create({
        name: item.name,
        type: ChannelType.GuildCategory,
        reason,
      });
      categoryIdByKey.set(item.key, category.id);
      result.created.push({ ...item, id: category.id });
    } catch (error) {
      result.failed.push({ ...item, error: errorText(error) });
      logger.error?.(`Category "${item.name}" could not be created: ${errorText(error)}`);
    }
    if (delayMs) await sleep(delayMs);
  }

  for (const item of pending.filter((entry) => entry.kind === 'channel')) {
    const parent = categoryIdByKey.get(item.categoryKey) ?? null;
    if (!parent) {
      result.failed.push({ ...item, error: 'Its category does not exist, so the channel was not created.' });
      continue;
    }
    try {
      const channel = await guild.channels.create({
        name: item.name,
        type: item.type === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText,
        parent,
        permissionOverwrites: overwritesFor(item, roleIdByName, guild.roles.everyone.id),
        reason,
      });
      result.created.push({ ...item, id: channel.id });
    } catch (error) {
      result.failed.push({ ...item, error: errorText(error) });
      logger.error?.(`Channel "${item.name}" could not be created: ${errorText(error)}`);
    }
    if (delayMs) await sleep(delayMs);
  }

  return result;
}
