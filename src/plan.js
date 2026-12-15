/** Builds a destructive reset plan without changing the server. */
export function buildPlan(template, snapshot) {
  const existingRoles = Array.isArray(snapshot?.roles) ? snapshot.roles : [];
  const existingChannels = Array.isArray(snapshot?.channels) ? snapshot.channels : [];
  const roleNameByKey = new Map(template.roles.map((role) => [role.key, role.name]));
  const items = [];

  const protectedRoles = [];
  for (const role of existingRoles) {
    const protectedReason =
      role.protectedReason ||
      (role.id === snapshot?.guildId ? 'everyone' : role.managed ? 'managed' : null);
    if (protectedReason) {
      protectedRoles.push({ id: role.id, name: role.name, reason: protectedReason });
      continue;
    }
    items.push({
      kind: 'role',
      key: role.id,
      name: role.name,
      status: 'delete',
      position: role.position,
      existingId: role.id,
    });
  }

  for (const channel of existingChannels) {
    const isCategory = channel.type === 'category';
    items.push({
      kind: isCategory ? 'category' : 'channel',
      key: channel.id,
      name: channel.name,
      type: channel.type,
      status: 'delete',
      existingId: channel.id,
    });
  }

  for (const role of template.roles) {
    items.push({
      kind: 'role',
      key: role.key,
      name: role.name,
      status: 'create',
      role: {
        name: role.name,
        color: role.color,
        hoist: role.hoist,
        mentionable: role.mentionable,
        permissions: role.permissions,
      },
    });
  }

  for (const category of template.categories) {
    items.push({
      kind: 'category',
      key: category.key,
      name: category.name,
      status: 'create',
    });
  }

  for (const category of template.categories) {
    for (const channel of category.channels) {
      const overwrites = [
        ...channel.readOnlyRoles.map((key) => ({ roleKey: key, roleName: roleNameByKey.get(key), access: 'read-only' })),
        ...channel.privateRoles.map((key) => ({ roleKey: key, roleName: roleNameByKey.get(key), access: 'private' })),
      ];

      items.push({
        kind: 'channel',
        key: channel.key,
        name: channel.name,
        type: channel.type,
        categoryKey: category.key,
        categoryName: category.name,
        trackKey: channel.trackKey ?? null,
        status: 'create',
        overwrites,
      });
    }
  }

  return { items, protectedRoles, summary: summarize(items) };
}

const PLURAL = { role: 'roles', category: 'categories', channel: 'channels' };

export function summarize(items) {
  const summary = {
    delete: { roles: 0, categories: 0, channels: 0, total: 0 },
    create: { roles: 0, categories: 0, channels: 0, total: 0 },
  };
  for (const item of items) {
    const bucket = item.status === 'delete' ? summary.delete : summary[item.status];
    if (!bucket) continue;
    bucket[PLURAL[item.kind]] += 1;
    bucket.total += 1;
  }
  return summary;
}

export function labelOf(item) {
  if (item.kind === 'role') return `role · ${item.name}`;
  if (item.kind === 'category') return `category · ${item.name}`;
  const prefixes = {
    text: '#',
    voice: 'voice · ',
    announcement: 'announcement · ',
    'announcement-thread': 'announcement thread · ',
    'public-thread': 'thread · ',
    'private-thread': 'private thread · ',
    stage: 'stage · ',
    directory: 'directory · ',
    forum: 'forum · ',
    media: 'media · ',
    unknown: 'channel · ',
  };
  const prefix = prefixes[item.type] ?? 'channel · ';
  return `${prefix}${item.name}${item.categoryName ? ` (${item.categoryName})` : ''}`;
}
