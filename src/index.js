import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { assertRuntimeConfig, config } from './config.js';
import { commandData, handleApplyTemplate, handlePlanButton } from './commands/apply-template.js';

try {
  assertRuntimeConfig();
} catch (error) {
  console.error(`[bot] ${error.message}`);
  process.exit(1);
}

const client = new Client({
  // Voice states are for Phase 3. No privileged intents are needed.
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[bot] Signed in as ${readyClient.user.tag}`);
  try {
    const guild = await readyClient.guilds.fetch(config.guildId);
    await guild.commands.set([commandData]);
    console.log(`[bot] Registered /apply_template in "${guild.name}"`);
    if (config.dryRun) console.log('[bot] DRY RUN is on. Confirm changes nothing.');
    if (!config.adminUserIds.length) console.log('[bot] ADMIN_USER_IDS is empty, so no one can use the command.');
  } catch (error) {
    console.error('[bot] Could not register the command:', error);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'apply_template') {
      await handleApplyTemplate(interaction);
      return;
    }
    if (interaction.isButton()) {
      await handlePlanButton(interaction);
    }
  } catch (error) {
    console.error('[bot] Interaction failed:', error);
    const content = 'Something went wrong. Nothing was changed. Try again.';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content, components: [] }).catch(() => {});
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

client.on(Events.Error, (error) => console.error('[bot] Client error:', error));
client.on(Events.Warn, (message) => console.warn('[bot] Warning:', message));

async function shutdown(signal) {
  console.log(`[bot] ${signal} received. Shutting down.`);
  await client.destroy();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

client.login(config.token).catch((error) => {
  console.error('[bot] Login failed:', error);
  process.exit(1);
});
