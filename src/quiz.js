import { MessageFlags } from 'discord.js';

const BUTTON_PREFIX = 'quizans';

export function buildAnswerCustomId(sessionId, quizId, questionId, optionId) {
  return `${BUTTON_PREFIX}|${sessionId}|${quizId}|${questionId}|${optionId}`;
}

export function parseAnswerCustomId(customId) {
  if (typeof customId !== 'string') return null;
  const parts = customId.split('|');
  if (parts.length !== 5 || parts[0] !== BUTTON_PREFIX) return null;
  return { sessionId: parts[1], quizId: parts[2], questionId: parts[3], optionId: parts[4] };
}

export async function publishSession(session, { backend, client, logger }) {
  try {
    // Idempotency: if a Discord message id is already stored, reuse it and do not republish.
    if (session.discord_message_id) {
      try {
        const channel = await client.channels.fetch(session.discord_channel_id);
        const existing = await channel.messages.fetch(session.discord_message_id).catch(() => null);
        if (existing) {
          logger?.info('quiz.already_published', { sessionId: session.id, messageId: session.discord_message_id });
          return true;
        }
      } catch {}
    }
    const content = await backend.quizGetContent(session.quiz_id);
    const quiz = content?.data?.quiz;
    const questions = content?.data?.questions || [];
    const channel = await client.channels.fetch(session.discord_channel_id);
    if (!channel || !channel.isTextBased()) throw new Error('channel unavailable');

    const header = await channel.send({
      content: `**Quiz: ${quiz?.title || 'Quiz'}**\n${quiz?.description || ''}\nOpens: ${session.opens_at} | Closes: ${session.closes_at}`,
    });

    for (const q of questions) {
      const rows = [];
      let row = [];
      for (const opt of q.options || []) {
        row.push({
          type: 2,
          style: 1,
          label: String(opt.option_text).slice(0, 80),
          custom_id: buildAnswerCustomId(session.id, quiz.id, q.id, opt.id),
        });
        if (row.length === 5) { rows.push({ type: 1, components: row }); row = []; }
      }
      if (row.length) rows.push({ type: 1, components: row });
      await channel.send({
        content: `**Q${q.position}. ${q.question_text}** (${q.points} pt)`,
        components: rows,
      });
    }

    // Persist the publication marker with retries; Discord messages are already sent.
    let marked = false;
    for (let attempt = 0; attempt < 3 && !marked; attempt += 1) {
      try {
        await backend.markQuizPublished(session.id, session.discord_channel_id, header.id);
        marked = true;
      } catch (markError) {
        logger?.warn('quiz.mark_published_failed', { sessionId: session.id, attempt: attempt + 1, error: markError?.message || markError });
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
    if (!marked) {
      logger?.error('quiz.publish_marker_failed', { sessionId: session.id, messageId: header.id });
      // Leave session unpublished so recovery can retry; Discord messages may duplicate on retry.
      return false;
    }
    logger?.info('quiz.published', { sessionId: session.id, messageId: header.id });
    return true;
  } catch (error) {
    logger?.error('quiz.publish_failed', { sessionId: session.id, error: error?.message || error });
    return false;
  }
}

export async function publishPendingSessions({ backend, client, logger }) {
  let published = 0;
  try {
    const res = await backend.listUnpublishedQuizSessions();
    const sessions = res?.data?.sessions || [];
    for (const session of sessions) {
      const ok = await publishSession(session, { backend, client, logger });
      if (ok) published += 1;
    }
  } catch (error) {
    logger?.warn('quiz.publish_pending_failed', { error: error?.message || error });
  }
  return published;
}

export async function openDueSessions({ backend, logger }) {
  try {
    const res = await backend.openDueQuizSessions();
    return res?.data?.opened ?? 0;
  } catch (error) {
    logger?.warn('quiz.open_due_failed', { error: error?.message || error });
    return 0;
  }
}

export async function recoverOverdueSessions({ backend, logger }) {
  let closed = 0;
  try {
    const res = await backend.recoverQuizSessions();
    closed = res?.data?.closed ?? 0;
  } catch (error) {
    logger?.warn('quiz.recover_failed', { error: error?.message || error });
  }
  return closed;
}

export async function handleAnswerButton(interaction, { backend, logger }) {
  const parsed = parseAnswerCustomId(interaction.customId);
  if (!parsed) return false;
  const discordUserId = interaction.user.id;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const verifyRes = await backend.verifyQuizDiscord(parsed.quizId, discordUserId);
    const verificationId = verifyRes?.data?.verification_id;
    const registrantId = verifyRes?.data?.registrant_id;
    if (!verificationId || !registrantId) throw new Error('not eligible');

    const submitRes = await backend.submitQuizAnswer({
      sessionId: parsed.sessionId,
      questionId: parsed.questionId,
      registrantId,
      verificationId,
      discordUserId,
      selectedOptionIds: [parsed.optionId],
    });
    const data = submitRes?.data || {};
    const msg = data.correct ? `Correct! +${data.score}` : `Recorded. +${data.score}`;
    await interaction.editReply({ content: msg });
  } catch (error) {
    logger?.warn('quiz.answer_failed', { error: error?.message || error });
    await interaction.editReply({ content: 'Could not record answer. You may not be eligible, already answered, or the quiz is closed.' }).catch(() => {});
  }
  return true;
}
