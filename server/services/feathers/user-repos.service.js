import { KnexService } from '@feathersjs/knex';
import { requireUser, scopeByUser, only, requireOwnRecord } from './hooks.js';

const WRITABLE_USER_REPO_FIELDS = ['show_in_all_sessions'];

class UserReposService extends KnexService {}

/**
 * scopeByUser sets params.knex; @feathersjs/knex _patch then re-fetches with id $in but
 * _find ignores params.query when params.knex is set. requireOwnRecord verifies ownership
 * and clears knex. Multi-patch (no id) stays unchecked, matching the previous guard.
 */
const requireOwnedUserRepo = requireOwnRecord({
  table: 'user_repos',
  notFoundMessage: 'User repository link not found',
  allowInternal: false,
});

function requireOwnUserRepo(context) {
  if (context.method !== 'patch' || context.id == null) return context;
  return requireOwnedUserRepo(context);
}

const userReposHooks = {
  before: {
    all: [requireUser, scopeByUser],
    patch: [requireOwnUserRepo, only(WRITABLE_USER_REPO_FIELDS)],
  },
};

export function registerUserReposService(app, path = 'user-repos') {
  const options = {
    Model: app.get('db'),
    name: 'user_repos',
    id: 'id',
    paginate: false,
  };
  app.use(path, new UserReposService(options), {
    methods: ['find', 'get', 'patch'],
  });
  app.service(path).hooks(userReposHooks);
}
