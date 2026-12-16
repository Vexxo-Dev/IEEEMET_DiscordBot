import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { createLogger } from '../logger.js';

const logger = createLogger({ secrets: [config.token, config.botApiKey] });
import { loadTemplate, TemplateError } from '../template.js';
import { liveSnapshot } from '../snapshot.js';
import { buildPlan } from '../plan.js';
import { applyPlan } from '../apply.js';
import { planEmbed, resultEmbed } from '../render.js';

export const commandData = new SlashCommandBuilder()
  .setName('apply_template')
  .setDescription('Preview deleting all server channels and roles, then recreate the camp template.')
  .toJSON();

/** planId -> { userId, guildId, template, plan, expiresAt } */
const plans = new Map();

function sweep() {
  const now = Date.now();
  for (const [id, entry] of plans) {
    if (entry.expiresAt <= now) plans.delete(id);
  }
}

/** Requires Administrator permission and an explicitly allowlisted Discord user ID. */
export function isCampAdmin(interaction) {
  if (!config.adminUserIds.includes(interaction.user.id)) return false;
  const permissions = interaction.memberPermissions ?? interaction.member?.permissions;
  return Boolean(permissions && typeof permissions.has === 'function' && permissions.has(PermissionFlagsBits.Administrator));
}

function missingBotPermissions(guild, plan) {
  const me = guild.members.me;
  if (!me) return ['the bot is not a member of this server'];
  const missing = [];
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) missing.push('Manage Roles');
  if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) missing.push('Manage Channels');
  const highestPosition = me.roles.highest.position;
  if (plan.items.some((item) => item.status === 'delete' && item.kind === 'role' && item.position >= highestPosition)) {
    missing.push('move the bot role above every role that will be deleted');
  }
  return missing;
}

async function fetchGuildResources(guild) {
  await Promise.all([guild.roles.fetch(), guild.channels.fetch()]);
}

function deletionSignature(plan) {
  return plan.items
    .filter((item) => item.status === 'delete')
    .map((item) => [item.kind, item.existingId, item.name, item.type ?? '', item.position ?? ''])
    .sort((left, right) => String(left[1]).localeCompare(String(right[1])))
    .map((item) => JSON.stringify(item));
}

export async function handleApplyTemplate(interaction) {
  if (!interaction.inGuild() || interaction.guildId !== config.guildId) {
    await interaction.reply({ content: 'This command works only in the camp server.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!isCampAdmin(interaction)) {
    await interaction.reply({
      content: 'You need Administrator permission and an ID listed in ADMIN_USER_IDS.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  let template;
  try {
    template = loadTemplate(config.templatePath);
  } catch (error) {
    const message = error instanceof TemplateError ? error.message : 'template.json could not be read.';
    await interaction.reply({ content: `Nothing was changed.\n\n${message}`.slice(0, 1900), flags: MessageFlags.Ephemeral });
    return;
  }

  try {
    await fetchGuildResources(interaction.guild);
  } catch (error) {
    logger.error('apply_template.fetch_resources_failed', { error });
    await interaction.reply({
      content: 'Could not load the server roles and channels. Nothing was changed; try again.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const plan = buildPlan(template, liveSnapshot(interaction.guild));
  const planId = randomUUID();
  const missing = missingBotPermissions(interaction.guild, plan);
  sweep();
  plans.set(planId, {
    userId: interaction.user.id,
    guildId: interaction.guildId,
    template,
    plan,
    expiresAt: Date.now() + config.planTtlMs,
  });

  const embed = planEmbed({
    plan,
    dryRun: config.dryRun,
    missingPermissions: missing,
    ttlMinutes: Math.round(config.planTtlMs / 60000),
  });

  const row = new ActionRowBuilder();
  if (!missing.length) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`apply_template:confirm:${planId}`)
        .setLabel('Delete & recreate')
        .setStyle(ButtonStyle.Danger),
    );
  }
  row.addComponents(
    new ButtonBuilder().setCustomId(`apply_template:cancel:${planId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );

  await interaction.reply({ embeds: [embed], components: [row], flags: MessageFlags.Ephemeral });
}

export async function handlePlanButton(interaction) {
  const [namespace, action, planId] = interaction.customId.split(':');
  if (namespace !== 'apply_template') return;

  const entry = plans.get(planId);
  if (!entry || entry.expiresAt <= Date.now()) {
    plans.delete(planId);
    await interaction.update({
      content: 'This plan expired or was already used. Run /apply_template again.',
      embeds: [],
      components: [],
    });
    return;
  }
  if (interaction.user.id !== entry.userId) {
    await interaction.reply({
      content: 'Only the admin who ran /apply_template can use these buttons.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!interaction.inGuild() || interaction.guildId !== entry.guildId) {
    await interaction.reply({ content: 'This reset plan is for a different server.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!isCampAdmin(interaction)) {
    await interaction.reply({
      content: 'You need Administrator permission and an ID listed in ADMIN_USER_IDS.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'cancel') {
    plans.delete(planId);
    await interaction.update({ content: 'Cancelled. Nothing was deleted or created.', embeds: [], components: [] });
    return;
  }
  if (action !== 'confirm') return;

  await interaction.deferUpdate();
  plans.delete(planId);

  try {
    await fetchGuildResources(interaction.guild);
  } catch (error) {
    logger.error('apply_template.refresh_resources_failed', { error });
    await interaction.editReply({
      content: 'Could not refresh the server roles and channels. Nothing was changed; run /apply_template again.',
      embeds: [],
      components: [],
    });
    return;
  }

  const currentPlan = buildPlan(entry.template, liveSnapshot(interaction.guild));
  if (JSON.stringify(deletionSignature(entry.plan)) !== JSON.stringify(deletionSignature(currentPlan))) {
    await interaction.editReply({
      content: 'The server changed after this plan was created. Nothing was changed; run /apply_template again to review the updated deletion list.',
      embeds: [],
      components: [],
    });
    return;
  }

  const missing = missingBotPermissions(interaction.guild, currentPlan);
  if (missing.length) {
    await interaction.editReply({
      content: `Nothing was changed. The bot needs: ${missing.join(', ')}.`,
      embeds: [],
      components: [],
    });
    return;
  }

  const result = await applyPlan({
    plan: currentPlan,
    guild: interaction.guild,
    actorId: interaction.user.id,
    delayMs: config.createDelayMs,
    dryRun: config.dryRun,
  });

  logger.info('apply_template.completed', {
    userId: interaction.user.id,
    deleted: result.deleted.length,
    created: result.created.length,
    failed: result.failed.length,
    dryRun: result.dryRun,
  });

  await interaction.editReply({ embeds: [resultEmbed(result)], components: [] });
}
