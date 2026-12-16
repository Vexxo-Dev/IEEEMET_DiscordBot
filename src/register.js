/**
 * Registers the server slash commands without replacing unrelated guild commands.
 * Each requested command is created or updated by name, so commands owned by
 * other features remain registered.
 */
export async function registerCommands(client, guildId, commands) {
  const guild = await client.guilds.fetch(guildId);
  const existing = await guild.commands.fetch();
  const registered = [];
  for (const command of commands) {
    const current = typeof existing.find === 'function'
    ? existing.find((item) => item.name === command.name)
    : Array.from(existing.values()).find((item) => item.name === command.name);
    if (current) {
      registered.push(await guild.commands.edit(current.id, command));
    } else {
      registered.push(await guild.commands.create(command));
    }
  }
  return { guild, commands: registered };
}
