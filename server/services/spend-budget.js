/**
 * Read-only USD spend checks against `usage.cost_usd`.
 * Callers (Feathers services, the agent turn lifecycle) own any DB writes.
 */

const LOOP_BUDGET_PERIODS = ['total', 'daily', 'monthly'];
const DEFAULT_ALERT_PCT = 80;

function utcDayStartIso(now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  ).toISOString();
}

function utcMonthStartIso(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {{ skip?: true, value?: number|null, error?: string }}
 */
export function coerceOptionalPositiveUsd(value, field) {
  if (value === undefined) return { skip: true };
  if (value === null || value === '') return { value: null };
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return { error: `${field} must be null or a positive number` };
  }
  return { value: n };
}

/**
 * @param {unknown} value
 * @returns {{ skip?: true, value?: number, error?: string }}
 */
export function coerceBudgetAlertPct(value) {
  if (value === undefined) return { skip: true };
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 100) {
    return { error: 'budget_alert_pct must be an integer from 1 to 100' };
  }
  return { value: n };
}

/**
 * @param {unknown} value
 * @returns {{ skip?: true, value?: string, error?: string }}
 */
export function coerceLoopBudgetPeriod(value) {
  if (value === undefined) return { skip: true };
  const period = value == null || value === '' ? 'total' : String(value);
  if (!LOOP_BUDGET_PERIODS.includes(period)) {
    return { error: "budget_period must be 'total', 'daily', or 'monthly'" };
  }
  return { value: period };
}

function positiveLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function alertPctOf(user) {
  const n = Number(user?.budget_alert_pct);
  if (!Number.isInteger(n) || n < 1 || n > 100) return DEFAULT_ALERT_PCT;
  return n;
}

function roundUsd(value) {
  return Math.round((Number(value) || 0) * 1e6) / 1e6;
}

function roundPct(spent, limit) {
  if (limit == null || limit <= 0) return 0;
  return Math.round((spent / limit) * 10000) / 100;
}

async function sumSpent(query) {
  if (typeof query.sum !== 'function') return 0;
  const row = await query.sum('cost_usd as spent').first();
  return roundUsd(row?.spent);
}

function sinceForPeriod(period, now) {
  if (period === 'daily') return utcDayStartIso(now);
  if (period === 'monthly') return utcMonthStartIso(now);
  return null;
}

async function sumSessionCost(db, sessionId) {
  return sumSpent(db('usage').where({ session_id: sessionId }));
}

async function sumLoopCost(db, loopId, sinceIso) {
  const query = db('usage').whereIn('session_id', function loopSessions() {
    this.select('id').from('sessions').where({ loop_id: loopId });
  });
  if (sinceIso) query.where('created_at', '>=', sinceIso);
  return sumSpent(query);
}

async function sumUserCost(db, userId, sinceIso) {
  return sumSpent(db('usage').where({ user_id: userId }).where('created_at', '>=', sinceIso));
}

function emptySnapshot(alertPct = DEFAULT_ALERT_PCT) {
  return {
    exceeded: false,
    exceeded_scopes: [],
    warnings: [],
    session_spent_usd: 0,
    session_limit_usd: null,
    loop_spent_usd: 0,
    loop_limit_usd: null,
    user_daily_spent_usd: 0,
    user_daily_limit_usd: null,
    user_monthly_spent_usd: 0,
    user_monthly_limit_usd: null,
    budget_alert_pct: alertPct,
  };
}

function considerScope(snapshot, scope, spent, limit) {
  if (limit == null) return;
  const pct = roundPct(spent, limit);
  const entry = { scope, spent_usd: spent, limit_usd: limit, pct };
  if (spent >= limit) {
    snapshot.exceeded_scopes.push(entry);
    return;
  }
  if (pct >= snapshot.budget_alert_pct) snapshot.warnings.push(entry);
}

/**
 * @param {import('knex').Knex} db
 * @param {{ userId?: number|null, sessionId?: number|null, loopId?: number|null, now?: Date }} ids
 */
export async function evaluateSpendBudgets(
  db,
  { userId = null, sessionId = null, loopId = null, now = new Date() } = {}
) {
  const session = sessionId != null ? await db('sessions').where({ id: sessionId }).first() : null;
  const resolvedUserId = userId ?? session?.user_id ?? null;
  const user =
    resolvedUserId != null ? await db('users').where({ id: resolvedUserId }).first() : null;
  const resolvedLoopId = loopId ?? session?.loop_id ?? null;
  const loop =
    resolvedLoopId != null ? await db('loops').where({ id: resolvedLoopId }).first() : null;

  const snapshot = emptySnapshot(alertPctOf(user));
  snapshot.session_limit_usd = positiveLimit(session?.max_budget_usd);
  snapshot.loop_limit_usd = positiveLimit(loop?.max_budget_usd);
  snapshot.user_daily_limit_usd = positiveLimit(user?.daily_budget_usd);
  snapshot.user_monthly_limit_usd = positiveLimit(user?.monthly_budget_usd);

  if (sessionId != null && snapshot.session_limit_usd != null) {
    snapshot.session_spent_usd = await sumSessionCost(db, sessionId);
  }
  if (loop?.id != null && snapshot.loop_limit_usd != null) {
    const period = LOOP_BUDGET_PERIODS.includes(loop.budget_period) ? loop.budget_period : 'total';
    snapshot.loop_spent_usd = await sumLoopCost(db, loop.id, sinceForPeriod(period, now));
  }
  if (resolvedUserId != null && snapshot.user_daily_limit_usd != null) {
    snapshot.user_daily_spent_usd = await sumUserCost(db, resolvedUserId, utcDayStartIso(now));
  }
  if (resolvedUserId != null && snapshot.user_monthly_limit_usd != null) {
    snapshot.user_monthly_spent_usd = await sumUserCost(db, resolvedUserId, utcMonthStartIso(now));
  }

  considerScope(snapshot, 'session', snapshot.session_spent_usd, snapshot.session_limit_usd);
  considerScope(snapshot, 'loop', snapshot.loop_spent_usd, snapshot.loop_limit_usd);
  considerScope(
    snapshot,
    'user_daily',
    snapshot.user_daily_spent_usd,
    snapshot.user_daily_limit_usd
  );
  considerScope(
    snapshot,
    'user_monthly',
    snapshot.user_monthly_spent_usd,
    snapshot.user_monthly_limit_usd
  );
  snapshot.exceeded = snapshot.exceeded_scopes.length > 0;
  return snapshot;
}

const SCOPE_LABELS = {
  session: 'Session budget',
  loop: 'Loop budget',
  user_daily: 'Daily user budget',
  user_monthly: 'Monthly user budget',
};

function formatUsd(value) {
  return `$${(Number(value) || 0).toFixed(2)}`;
}

export function formatBudgetExceededMessage(snapshot) {
  const parts = (snapshot?.exceeded_scopes ?? []).map((scope) => {
    const label = SCOPE_LABELS[scope.scope] || scope.scope;
    return `${label} reached ${formatUsd(scope.spent_usd)} of ${formatUsd(scope.limit_usd)} (${Math.round(scope.pct)}%)`;
  });
  const detail = parts.length > 0 ? parts.join('; ') : 'Spend cap reached';
  return `Budget exceeded: ${detail}. Raise the cap or wait for the period to reset.`;
}

export function budgetExceededPayload(snapshot) {
  return {
    code: 'budget_exceeded',
    message: formatBudgetExceededMessage(snapshot),
    exceeded: true,
    exceeded_scopes: snapshot?.exceeded_scopes ?? [],
    warnings: snapshot?.warnings ?? [],
    session_spent_usd: snapshot?.session_spent_usd ?? 0,
    session_limit_usd: snapshot?.session_limit_usd ?? null,
    loop_spent_usd: snapshot?.loop_spent_usd ?? 0,
    loop_limit_usd: snapshot?.loop_limit_usd ?? null,
    user_daily_spent_usd: snapshot?.user_daily_spent_usd ?? 0,
    user_daily_limit_usd: snapshot?.user_daily_limit_usd ?? null,
    user_monthly_spent_usd: snapshot?.user_monthly_spent_usd ?? 0,
    user_monthly_limit_usd: snapshot?.user_monthly_limit_usd ?? null,
    budget_alert_pct: snapshot?.budget_alert_pct ?? DEFAULT_ALERT_PCT,
  };
}
