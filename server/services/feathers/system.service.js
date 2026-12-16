import { NotFound } from 'feathers/errors';
import { requireUser } from './hooks.js';
import {
  loadFullSessionPromptTemplate,
  loadFullSubagentPromptTemplate,
  loadFullReviewPromptTemplate,
} from '../session-prompt.js';
import { getNavbarSystemInformation, getSystemInfo } from '../system-information.js';

class SystemService {
  /** Required for Feathers HTTP service registration (custom methods only). */
  async get() {
    throw new NotFound();
  }

  async promptTemplates() {
    const [session, subagent, review] = await Promise.all([
      loadFullSessionPromptTemplate(),
      loadFullSubagentPromptTemplate(),
      loadFullReviewPromptTemplate(),
    ]);
    return { session, subagent, review };
  }

  async systemInformation(_data, params) {
    return getNavbarSystemInformation(params.user.id);
  }

  async systemInfo() {
    return getSystemInfo();
  }
}

export function registerSystemService(app, path = 'system') {
  app.use(path, new SystemService(), {
    methods: ['promptTemplates', 'systemInformation', 'systemInfo'],
  });
  app.service(path).hooks({
    before: {
      all: [requireUser],
    },
  });
}
