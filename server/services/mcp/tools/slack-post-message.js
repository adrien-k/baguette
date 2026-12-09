import { z } from 'zod';
import { ok } from '../lib/result.js';
import { slackHandler, createSlackHelpers } from '../lib/slack.js';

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
    .describe('Channel id (e.g. C0123ABCD) or name (e.g. #eng). Invite the bot to it first.'),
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
      'Post a message to a Slack channel — for example to report a finished task or a failing ' +
      'build to the team. Returns the message `ts` and a permalink. Text uses Slack mrkdwn: ' +
      '*bold*, _italic_, `code`, ```block```, <https://url|label>.',
    schema: {
      text: z
        .string()
        .trim()
        .min(1)
        .describe('Message text (Slack mrkdwn), required and non-empty'),
      channel: z
        .string()
        .describe('Channel id (e.g. C0123ABCD) or name (e.g. #eng). Invite the bot to it first.'),
      app: z.string().optional().describe(`Slack app to post as. ${slack.slackAppHint}`),
    },
    handler: slackHandler(async (raw) => {
      const { text, channel, app: appName } = parseSlackPostMessageInput(raw);
      const slackApp = await slack.resolveSlackApp(appName);
      const channelId = await slack.slackResolveChannelId(slackApp.bot_token, channel);
      const s = await slack.getSession();
      const { ts } = await slack.slackPostMessage(slackApp.bot_token, {
        channel: channelId,
        text: await slack.withSlackFooter(text, s),
      });
      const permalink = await slack
        .slackGetPermalink(slackApp.bot_token, {
          channel: channelId,
          ts,
        })
        .catch(() => null);
      return ok({ channel: channelId, ts, permalink, app: slackApp.name });
    }),
  };
}
