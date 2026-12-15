#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { loadTemplate, TemplateError } from './template.js';
import { jsonSnapshot, liveSnapshot } from './snapshot.js';
import { buildPlan, labelOf } from './plan.js';

/**
 * Prints the plan without touching the server.
 *   node src/cli-plan.js                                  -> uses a live guild (needs DISCORD_TOKEN)
 *   node src/cli-plan.js --guild-json guild-snapshot.json -> uses a saved snapshot
 *   node src/cli-plan.js --template other.json
 */
function readArgs(argv) {
  const options = { guildJson: null, template: config.templatePath };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--guild-json') options.guildJson = argv[index + 1] ?? null;
    if (flag === '--template') options.template = argv[index + 1] ?? options.template;
  }
  return options;
}

async function snapshotFromDiscord() {
  const { Client, GatewayIntentBits } = await import('discord.js');
  if (!config.token || !config.guildId) {
    throw new Error('DISCORD_TOKEN and DISCORD_GUILD_ID are needed for a live plan. Or pass --guild-json.');
  }
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  await client.login(config.token);
  try {
    const guild = await client.guilds.fetch(config.guildId);
    return { source: `live guild "${guild.name}"`, snapshot: liveSnapshot(guild) };
  } finally {
    await client.destroy();
  }
}

async function main() {
  const options = readArgs(process.argv.slice(2));
  const template = loadTemplate(options.template);

  let source;
  let snapshot;
  if (options.guildJson) {
    snapshot = jsonSnapshot(JSON.parse(readFileSync(options.guildJson, 'utf8')));
    source = `snapshot file ${options.guildJson}`;
  } else {
    ({ source, snapshot } = await snapshotFromDiscord());
  }

  const plan = buildPlan(template, snapshot);
  const deletions = plan.items.filter((item) => item.status === 'delete');
  const create = plan.items.filter((item) => item.status === 'create');

  console.log(`Template: ${options.template}`);
  console.log(`Server:   ${source}`);
  console.log(`Dry run:  ${config.dryRun ? 'on (Confirm changes nothing)' : 'off'}`);
  console.log('');
  console.log(`DELETE (${deletions.length})`);
  for (const item of deletions) console.log(`  - ${labelOf(item)}`);
  console.log(`CREATE (${create.length})`);
  for (const item of create) console.log(`  + ${labelOf(item)}`);
  console.log('');
  console.log(
    `Summary: delete ${plan.summary.delete.total} (roles ${plan.summary.delete.roles}, categories ${plan.summary.delete.categories}, channels ${plan.summary.delete.channels}) · create ${plan.summary.create.total} (roles ${plan.summary.create.roles}, categories ${plan.summary.create.categories}, channels ${plan.summary.create.channels})`,
  );
}

main().catch((error) => {
  if (error instanceof TemplateError) {
    console.error(error.message);
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exit(1);
});
