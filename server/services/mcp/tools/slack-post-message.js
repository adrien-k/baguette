import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { slackHandler, createSlackHelpers } from '../lib/slack.js';
import { findSecret, sensitiveToolError } from '../../slack/slack-safety.js';

const slackPostMessageInputSchema = z.object({
  text: z
    .string({
      required_error: 'Message text is required. Pass `text` with the Slack message body.',
    })
    .trim()
    .min(
      1,
      'Message text is required. Pass `text` with the Slack message body (non-empty string).'
    ),
  channel: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Channel id (e.g. C0123ABCD) or name (e.g. #eng). Invite the bot to it first.'),
  thread_ts: z.string().optional(),
  app: z.string().optional(),
});

function slackPostMessageInputError(error) {
  const textInvalid = error.issues.some((issue) => {
    if (issue.path[0] !== 'text') return false;
    if (issue.code === 'invalid_type') return true;
    if (issue.code === 'too_small') return true;
    return false;
  });
  if (textInvalid) {
    return 'Message text is required. Pass `text` with the Slack message body (non-empty string).';
  }
  return error.issues.map((issue) => issue.message).join('; ');
}

/** @param {unknown} raw */
export function parseSlackPostMessageInput(raw) {
  const result = slackPostMessageInputSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(slackPostMessageInputError(result.error));
  }
  return result.data;
}

export function createSlackPostMessageTool(ctx) {
  const slack = createSlackHelpers(ctx);
  return {
    name: 'SlackPostMessage',
    description:
      'Post a message to Slack. Nothing is posted on your behalf: every Slack reply is an ' +
      'explicit call to this tool. While you answer a Slack message, call it with just `text` to ' +
      'post into that message’s thread. When nobody is waiting on an answer (a session you started ' +
      'finished, say) pass `channel` and `thread_ts` of the thread to report in. Use it to keep ' +
      'people updated (what you started, progress, results with the pull request link). Keep the returned ' +
      '`ts` to change a message later with SlackEditMessage. Returns the message `ts` and a permalink. NEVER post secrets or anything sensitive (keys, tokens, passwords, .env or config contents, personal data): Slack is public to the whole company — point to the session chat instead. Text uses Slack mrkdwn: *bold*, ' +
      '_italic_, `code`, ```block```, <https://url|label>.',
    schema: {
      text: z
        .string()
        .trim()
        .min(1)
        .describe('Message text (Slack mrkdwn), required and non-empty'),
      channel: z
        .string()
        .optional()
        .describe(
          'Channel id (e.g. C0123ABCD) or name (e.g. #eng); invite the bot to it first. Omit to answer the Slack message you are handling.'
        ),
      thread_ts: z
        .string()
        .optional()
        .describe('Reply in the thread with this timestamp (with `channel`)'),
      app: z.string().optional().describe(`Slack app to post as. ${slack.slackAppHint}`),
    },
    handler: slackHandler(async (raw) => {
      const {
        text,
        channel,
        thread_ts: threadTsArg,
        app: appName,
      } = parseSlackPostMessageInput(raw);
      const secret = findSecret(text);
      if (secret) {
        return fail(
          sensitiveToolError({
            kind: secret,
            sessionUrl: slack.sessionUrl(await slack.getSession()),
          })
        );
      }
      const {
        slackApp,
        channelId,
        threadTs: replyThreadTs,
        fromReplyTarget,
      } = await slack.resolveTarget({
        channel,
        appName,
      });
      const threadTs = threadTsArg ?? replyThreadTs;
      const s = await slack.getSession();
      const { ts } = await slack.slackPostMessage(slackApp.bot_token, {
        channel: channelId,
        threadTs,
        // A conversation inside a thread needs no origin footer; a post elsewhere does.
        text: threadTs && s.integration_id ? text : await slack.withSlackFooter(text, s),
      });
      // The target served its message: only this turn may still fall back to it.
      if (fromReplyTarget) await slack.markReplyTargetAnswered(s.id);
      const permalink = await slack
        .slackGetPermalink(slackApp.bot_token, { channel: channelId, ts })
        .catch(() => null);
      return ok({ channel: channelId, ts, permalink, app: slackApp.name });
    }),
  };
}
