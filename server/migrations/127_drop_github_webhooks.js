/**
 * Remove GitHub webhook receiver schema (repo automation flags, CI retry
 * counter, delivery-id table). Reversible via 124_repo_automations.
 */
import { down as dropRepoAutomations, up as addRepoAutomations } from './124_repo_automations.js';

export async function up(knex) {
  await dropRepoAutomations(knex);
}

export async function down(knex) {
  await addRepoAutomations(knex);
}
