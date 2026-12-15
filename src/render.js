import { EmbedBuilder } from 'discord.js';
import { labelOf } from './plan.js';

const MAX_FIELD = 1000;

function fit(lines) {
  const kept = [];
  let used = 0;
  let dropped = 0;
  for (const line of lines) {
    if (used + line.length + 1 > MAX_FIELD) {
      dropped += 1;
      continue;
    }
    kept.push(line);
    used += line.length + 1;
  }
  if (dropped) kept.push(`… and ${dropped} more`);
  return kept.join('\n') || '—';
}

const countLine = (counts) =>
  `${counts.total} (roles ${counts.roles}, categories ${counts.categories}, channels ${counts.channels})`;

export function planEmbed({ plan, dryRun, missingPermissions, ttlMinutes }) {
  const deleted = plan.items.filter((item) => item.status === 'delete');
  const created = plan.items.filter((item) => item.status === 'create');

  const embed = new EmbedBuilder()
    .setTitle('Destructive server reset plan')
    .setColor(dryRun ? 0xf2a93b : 0xe05656)
    .setDescription(
      'Confirming deletes every listed channel and every non-managed role except @everyone, then recreates the template. Nothing changes before confirmation.',
    )
    .addFields(
      {
        name: `Will delete — ${countLine(plan.summary.delete)}`,
        value: fit(deleted.map((item) => `− ${labelOf(item)}`)),
      },
      {
        name: `Will create — ${countLine(plan.summary.create)}`,
        value: fit(created.map((item) => labelOf(item))),
      },
      {
        name: `Protected roles not deleted — ${plan.protectedRoles.length}`,
        value: fit(plan.protectedRoles.map((role) => `${role.name} (${role.reason})`)),
      },
    )
    .setFooter({ text: `Plan expires in ${ttlMinutes} minutes.` });

  if (dryRun) {
    embed.addFields({ name: 'Dry run is on', value: 'Confirm deletes and creates nothing. Set BOT_DRY_RUN=false to allow changes.' });
  }
  if (missingPermissions?.length) {
    embed.addFields({
      name: 'Confirm is blocked',
      value: `The bot needs: ${missingPermissions.join(', ')}. Fix this, then run the command again.`,
    });
  }
  return embed;
}

export function resultEmbed(result) {
  const summary = new EmbedBuilder()
    .setTitle(result.dryRun ? 'Dry run finished' : result.aborted ? 'Reset stopped before recreation' : 'Server reset finished')
    .setColor(result.failed.length ? 0xe05656 : 0x2fbf71)
    .addFields(
      { name: `Deleted — ${result.deleted.length}`, value: fit(result.deleted.map((item) => labelOf(item))) },
      { name: `Created — ${result.created.length}`, value: fit(result.created.map((item) => labelOf(item))) },
    );

  if (result.failed.length) {
    summary.addFields({
      name: `Failed — ${result.failed.length}`,
      value: fit(result.failed.map((item) => `${labelOf(item)} — ${item.error}`)),
    });
  }
  if (result.aborted) {
    summary.addFields({
      name: 'Recreation did not run',
      value: 'At least one deletion failed. Earlier deletions cannot be automatically restored; fix the listed issue and run the reset again.',
    });
  }
  if (result.dryRun) {
    summary.addFields({ name: 'Nothing changed', value: 'Dry run is on.' });
  }
  return summary;
}
