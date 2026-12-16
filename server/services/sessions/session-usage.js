import { listAgentCostsForSession } from '../agents-db.js';

import { normalizeUsageAgentType } from '../../../shared/usage-agent-type.js';

export async function sessionUsage(service, _data, params) {
  const session = params.resolvedSession;
  const db = service.app.get('db');
  const rows = await db('usage')
    .where({ session_id: session.id })
    .select('agent_type', 'model', 'agent_sdk')
    .sum('cost_usd as cost_usd')
    .sum('input_tokens as input_tokens')
    .sum('output_tokens as output_tokens')
    .sum('cache_read_tokens as cache_read_tokens')
    .sum('cache_write_tokens as cache_write_tokens')
    .sum('total_tokens as total_tokens')
    .groupByRaw('agent_type, model, agent_sdk')
    .orderBy('agent_type')
    .orderBy('model');

  const breakdown = rows.map((r) => ({
    agent_type: normalizeUsageAgentType(r.agent_type),
    model: r.model || 'unknown',
    agent_sdk: r.agent_sdk || 'claude',
    cost_usd: parseFloat(r.cost_usd ?? 0),
    input_tokens: Number(r.input_tokens ?? 0),
    output_tokens: Number(r.output_tokens ?? 0),
    cache_read_tokens: Number(r.cache_read_tokens ?? 0),
    cache_write_tokens: Number(r.cache_write_tokens ?? 0),
    total_tokens: Number(r.total_tokens ?? 0),
  }));

  const totals = breakdown.reduce(
    (acc, row) => ({
      total_tokens: acc.total_tokens + row.total_tokens,
      cost_usd: acc.cost_usd + row.cost_usd,
      input_tokens: acc.input_tokens + row.input_tokens,
      output_tokens: acc.output_tokens + row.output_tokens,
    }),
    { total_tokens: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0 }
  );

  const by_agent = [...(await listAgentCostsForSession(db, session.id))].map(
    ([agent_id, cost_usd]) => ({ agent_id, cost_usd })
  );

  return { totals, breakdown, by_agent };
}
