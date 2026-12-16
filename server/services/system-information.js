import fs from 'fs';
import os from 'os';

import { DATA_DIR } from '../config.js';
import db from '../db.js';
import { getContainerUptimeSeconds, getRunningGitSha } from './deployment-info.js';

const MS_PER_24H = 24 * 60 * 60 * 1000;

async function diskStatsForPath(targetPath) {
  const stat = await fs.promises.statfs(targetPath);
  const bsize = Number(stat.bsize);
  return {
    path: targetPath,
    total_bytes: bsize * Number(stat.blocks),
    free_bytes: bsize * Number(stat.bfree),
    available_bytes: bsize * Number(stat.bavail),
  };
}

async function hostResourceSnapshot() {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();

  return {
    cpu: {
      count: cpus.length,
      model: cpus[0]?.model ?? 'Unknown',
      speed_mhz: cpus[0]?.speed ?? null,
    },
    load_avg: os.loadavg(),
    memory: {
      total_bytes: totalMem,
      free_bytes: freeMem,
      used_bytes: totalMem - freeMem,
    },
    disk: await diskStatsForPath(DATA_DIR),
  };
}

/** Full host and deployment details for the System settings page. */
export async function getSystemInfo() {
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    uptime_seconds: os.uptime(),
    ...(await hostResourceSnapshot()),
    git_sha: getRunningGitSha(),
    container_uptime_seconds: getContainerUptimeSeconds(),
  };
}

async function usageCostUsdSince(userId, sinceIso) {
  const row = await db('usage')
    .where({ user_id: userId })
    .where('created_at', '>=', sinceIso)
    .sum('cost_usd as cost_usd')
    .first();
  return parseFloat(row?.cost_usd ?? 0) || 0;
}

const RUNNING_TURN_STATUSES = ['running', 'approval'];

function sessionAgentRow(row) {
  const isReview = row.agent_type === 'reviewer';
  return {
    session_id: row.session_id,
    user_id: row.user_id,
    username: row.username ?? null,
    label: row.label,
    repo_full_name: row.repo_full_name ?? '',
    agent_type: isReview ? 'reviewer' : 'builder',
    agent_sdk: row.agent_sdk,
    agent_config_id: row.agent_config_id ?? null,
    model: row.model,
    model_params: row.model_params,
  };
}

/** Running chat and review agents (all users, or one user when `userId` is set). */
export async function getActiveAgents(userId = null, knex = db) {
  const q = knex('agents')
    .join('sessions', 'sessions.id', 'agents.session_id')
    .leftJoin('users', 'users.id', 'sessions.user_id')
    .whereIn('agents.status', RUNNING_TURN_STATUSES)
    .whereNull('sessions.archived_at')
    .select(
      'agents.agent_type',
      'agents.agent_sdk',
      'agents.agent_config_id',
      'agents.model',
      'agents.model_params',
      'sessions.id as session_id',
      'sessions.label',
      'sessions.repo_full_name',
      'sessions.user_id',
      'users.username'
    );
  if (userId != null) q.where('sessions.user_id', userId);
  const rows = await q;
  const agents = rows.map(sessionAgentRow);
  agents.sort((a, b) => {
    const labelA = a.label || `Session #${a.session_id}`;
    const labelB = b.label || `Session #${b.session_id}`;
    return labelA.localeCompare(labelB, undefined, { sensitivity: 'base' });
  });
  return agents;
}

async function runningSessionCounts(userId) {
  const base = () =>
    db('agents')
      .join('sessions', 'sessions.id', 'agents.session_id')
      .where('sessions.user_id', userId)
      .whereNull('sessions.archived_at')
      .whereIn('agents.status', RUNNING_TURN_STATUSES);
  // Count every running agent (primary builders and subagents) plus reviewers, so the
  // navbar total matches the full "Active agents" list on the Usage page.
  const [agentsRow, reviewersRow] = await Promise.all([
    base().whereNot('agents.agent_type', 'reviewer').count('* as count').first(),
    base().where('agents.agent_type', 'reviewer').count('* as count').first(),
  ]);
  return {
    running_agents: Number(agentsRow?.count ?? 0),
    running_reviewers: Number(reviewersRow?.count ?? 0),
  };
}

/** Lightweight CPU, memory, disk, and usage snapshot for the navbar (polled often). */
export async function getNavbarSystemInformation(userId) {
  const since = new Date(Date.now() - MS_PER_24H).toISOString();
  const [last24hCostUsd, sessionCounts, { cpu, load_avg, memory, disk }] = await Promise.all([
    usageCostUsdSince(userId, since),
    runningSessionCounts(userId),
    hostResourceSnapshot(),
  ]);
  return {
    cpu: { count: cpu.count },
    load_avg,
    memory: {
      total_bytes: memory.total_bytes,
      used_bytes: memory.used_bytes,
    },
    disk: {
      total_bytes: disk.total_bytes,
      available_bytes: disk.available_bytes,
    },
    usage: {
      last_24h_cost_usd: last24hCostUsd,
    },
    sessions: sessionCounts,
  };
}
