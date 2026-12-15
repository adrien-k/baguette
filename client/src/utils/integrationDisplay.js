/** Label for an integration: stored name, or Slack/Telegram from type. */
export function integrationDisplayName(integration) {
  if (integration?.name) return integration.name;
  if (integration?.type === 'slack') return 'Slack';
  return 'Telegram';
}
