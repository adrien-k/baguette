import { registerAgentsService } from './agents.service.js';
import { registerAgentObserversService } from './agent-observers.service.js';
import { registerMessagesService } from './messages.service.js';
import { registerSessionsService } from './sessions.service.js';
import { registerTasksService } from './tasks.service.js';
import { registerSecretsService } from './secrets.service.js';
import { registerUsersService } from './users.service.js';
import { registerReposService } from './repos.service.js';
import { registerUserReposService } from './user-repos.service.js';
import { registerAgentSdkServices, registerSdkServices } from '../../agent-sdks/index.js';
import { registerInstanceSettingsService } from './instance-settings.service.js';
import { registerPublicStorageService } from './public-storage.service.js';
import { registerAgentConfigsService } from './agent-configs.service.js';
import { registerMcpServersService } from './mcp-servers.service.js';
import { registerMcpClientsService } from './mcp-clients.service.js';
import { registerAgentModelPresetsService } from './agent-model-presets.service.js';
import { registerPluginsService } from './plugins.service.js';
import { registerSkillsService } from './skills.service.js';
import { registerSlackService } from './slack.service.js';
import { registerIntegrationsService } from './integrations.service.js';
import { registerUserTelegramSettingsService } from './user-telegram-settings.service.js';
import { registerUserIntegrationSettingsService } from './user-integration-settings.service.js';
import { registerQueuedMessagesService } from './queued-messages.service.js';
import { registerLoopsService } from './loops.service.js';
import { registerSessionIssuesService } from './session-issues.service.js';
import { registerSessionTodosService } from './session-todos.service.js';
import { registerSessionPlansService } from './session-plans.service.js';
import { registerSessionImagesService } from './session-images.service.js';
import { registerSessionFilesService } from './session-files.service.js';
import { registerReviewAgentTurn } from '../review-agent-turn.js';
import { registerUsageModelPricingService } from './usage-model-pricing.service.js';
import { registerUsageService } from './usage.service.js';
import { registerSystemService } from './system.service.js';
import { registerSystemMaintenanceService } from './system-maintenance.service.js';
import { registerFeathersRealtime } from './realtime.js';

/**
 * Register Feathers services, SSE, and channel publishers.
 * Call before feathersApp.setup(server).
 *
 * @param {{ realtime?: boolean }} [opts] Set `realtime: false` in tests that
 *   should not bind SSE publishers (those import the process-wide `db.js`).
 */
export function registerFeathersServices(app, { realtime = true } = {}) {
  registerMessagesService(app);
  registerAgentsService(app);
  registerAgentObserversService(app);
  registerSessionsService(app);
  registerQueuedMessagesService(app);
  registerAgentConfigsService(app);
  registerMcpServersService(app);
  registerMcpClientsService(app);
  registerSdkServices(app);
  registerInstanceSettingsService(app);
  registerPublicStorageService(app);
  registerAgentModelPresetsService(app);
  registerAgentSdkServices(app);
  registerTasksService(app);
  registerSecretsService(app);
  registerUsersService(app);
  registerReposService(app);
  registerUserReposService(app);
  registerPluginsService(app);
  registerSkillsService(app);
  registerSlackService(app);
  registerIntegrationsService(app);
  registerUserTelegramSettingsService(app);
  registerUserIntegrationSettingsService(app);
  registerLoopsService(app);
  registerSessionIssuesService(app);
  registerSessionTodosService(app);
  registerSessionPlansService(app);
  registerSessionImagesService(app);
  registerSessionFilesService(app);
  registerReviewAgentTurn(app);
  registerUsageModelPricingService(app);
  registerUsageService(app);
  registerSystemService(app);
  registerSystemMaintenanceService(app);

  app.service('sessions').registerActivityMessageListeners(app);

  if (realtime) registerFeathersRealtime(app);
}
