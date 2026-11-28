import { describe, it, expect } from 'vitest';
import {
  agentsWithSubagentWindow,
  buildSessionAgentTree,
  firstSessionBuilder,
  nodeHasDescendantAgent,
  selectVisibleSubagentChildren,
  SUBAGENT_PAGE_SIZE,
  summarizeNodeDescendants,
} from '../sessionAgentList.js';

function agent(id, fields = {}) {
  return { id, ref: id, name: `Agent ${id}`, agent_type: 'builder', ...fields };
}

describe('firstSessionBuilder', () => {
  it('returns the most recently active builder', () => {
    const agents = [
      agent(1, { is_primary: 1, updated_at: '2024-01-01T10:00:00Z' }),
      agent(2, { is_primary: 0, updated_at: '2024-01-01T15:00:00Z' }),
      agent(3, { agent_type: 'reviewer', updated_at: '2024-01-01T20:00:00Z' }),
      agent(4, { agent_type: 'subagent', parent_agent_id: 1, updated_at: '2024-01-01T22:00:00Z' }),
    ];
    expect(firstSessionBuilder(agents)?.id).toBe(2);
  });

  it('breaks ties by ref ascending', () => {
    const agents = [
      agent(2, { ref: 2, is_primary: 0, updated_at: '2024-01-01T10:00:00Z' }),
      agent(1, { ref: 1, is_primary: 1, updated_at: '2024-01-01T10:00:00Z' }),
    ];
    expect(firstSessionBuilder(agents)?.id).toBe(1);
  });

  it('returns null when no builders exist', () => {
    expect(firstSessionBuilder([])).toBeNull();
    expect(firstSessionBuilder(null)).toBeNull();
    expect(firstSessionBuilder([agent(1, { agent_type: 'reviewer' })])).toBeNull();
  });
});

describe('buildSessionAgentTree', () => {
  it('orders builders by last activity desc and places reviewer after builders', () => {
    const agents = [
      agent(1, { is_primary: 1, updated_at: '2024-01-01T10:00:00Z' }),
      agent(2, { is_primary: 0, updated_at: '2024-01-01T14:00:00Z' }),
      agent(3, { agent_type: 'reviewer', updated_at: '2024-01-01T20:00:00Z' }),
      agent(4, { is_primary: 0, updated_at: '2024-01-01T12:00:00Z' }),
    ];
    const tree = buildSessionAgentTree(agents);
    expect(tree.builders.map((n) => n.agent.id)).toEqual([2, 4, 1]);
    expect(tree.reviewers.map((n) => n.agent.id)).toEqual([3]);
    expect(tree.orphans).toEqual([]);
  });

  it('nests subagents under their parent builder ordered by last activity desc', () => {
    const agents = [
      agent(1, { is_primary: 1, updated_at: '2024-01-01T10:00:00Z' }),
      agent(2, { is_primary: 0, updated_at: '2024-01-01T15:00:00Z' }),
      agent(3, { agent_type: 'subagent', parent_agent_id: 1, updated_at: '2024-01-01T11:00:00Z' }),
      agent(4, { agent_type: 'subagent', parent_agent_id: 1, updated_at: '2024-01-01T13:00:00Z' }),
      agent(5, { agent_type: 'subagent', parent_agent_id: 2, updated_at: '2024-01-01T16:00:00Z' }),
    ];
    const tree = buildSessionAgentTree(agents);
    expect(tree.builders.map((n) => n.agent.id)).toEqual([2, 1]);
    expect(tree.builders[0].children.map((n) => n.agent.id)).toEqual([5]);
    expect(tree.builders[1].children.map((n) => n.agent.id)).toEqual([4, 3]);
  });

  it('supports recursively nested subagents', () => {
    const agents = [
      agent(1, { is_primary: 1 }),
      agent(2, { agent_type: 'subagent', parent_agent_id: 1 }),
      agent(3, { agent_type: 'subagent', parent_agent_id: 2 }),
    ];
    const tree = buildSessionAgentTree(agents);
    expect(tree.builders[0].children.map((n) => n.agent.id)).toEqual([2]);
    expect(tree.builders[0].children[0].children.map((n) => n.agent.id)).toEqual([3]);
  });

  it('attaches subagents with unknown parent_agent_id to the primary builder', () => {
    const agents = [
      agent(1, { is_primary: 1, updated_at: '2024-01-01T10:00:00Z' }),
      agent(2, { is_primary: 0, updated_at: '2024-01-01T15:00:00Z' }),
      agent(3, { agent_type: 'subagent', parent_agent_id: 999 }),
    ];
    const tree = buildSessionAgentTree(agents);
    const primaryNode = tree.builders.find((n) => n.agent.id === 1);
    expect(primaryNode.children.map((n) => n.agent.id)).toEqual([3]);
  });

  it('breaks ties in ref-ascending order and parses SQLite timestamps as UTC', () => {
    const agents = [
      agent(1, { is_primary: 1, ref: 1, updated_at: '2024-01-01T12:00:00Z' }),
      agent(2, { is_primary: 0, ref: 2, updated_at: '2024-01-01 12:00:01' }),
      agent(4, { is_primary: 0, ref: 4, updated_at: '2024-01-01T12:00:00Z' }),
      agent(3, { is_primary: 0, ref: 3, updated_at: '2024-01-01T12:00:00Z' }),
    ];
    const tree = buildSessionAgentTree(agents);
    expect(tree.builders.map((n) => n.agent.id)).toEqual([2, 1, 3, 4]);
  });

  it('returns empty sections for empty input', () => {
    expect(buildSessionAgentTree([])).toEqual({ builders: [], reviewers: [], orphans: [] });
    expect(buildSessionAgentTree(null)).toEqual({ builders: [], reviewers: [], orphans: [] });
  });
});

describe('selectVisibleSubagentChildren', () => {
  const children = (count) =>
    Array.from({ length: count }, (_, i) => ({
      agent: { id: i + 1 },
      children: [],
    }));

  it('keeps the first page and reports the rest', () => {
    const { visible, hasMore } = selectVisibleSubagentChildren(children(12), {
      limit: SUBAGENT_PAGE_SIZE,
    });
    expect(visible.map((node) => node.agent.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(hasMore).toBe(true);
  });

  it('includes the open branch when it sits past the page', () => {
    const nodes = children(12);
    nodes[11].children = [{ agent: { id: 99 }, children: [] }];
    const { visible, hasMore } = selectVisibleSubagentChildren(nodes, {
      limit: SUBAGENT_PAGE_SIZE,
      currentAgentId: 99,
    });
    expect(visible.map((node) => node.agent.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12]);
    expect(hasMore).toBe(true);
  });
});

describe('agentsWithSubagentWindow', () => {
  it('always keeps builders and reviewers and windows subagents by last activity', () => {
    const agents = [
      agent(1, { is_primary: 1, updated_at: '2024-01-01T10:00:00Z' }),
      agent(2, { agent_type: 'reviewer', updated_at: '2024-01-01T11:00:00Z' }),
      ...Array.from({ length: 12 }, (_, i) =>
        agent(i + 3, {
          agent_type: 'subagent',
          parent_agent_id: 1,
          updated_at: `2024-01-01T${String(12 + i).padStart(2, '0')}:00:00Z`,
        })
      ),
    ];
    const windowed = agentsWithSubagentWindow(agents, SUBAGENT_PAGE_SIZE);
    expect(
      windowed.agents.filter((row) => row.agent_type !== 'subagent').map((row) => row.id)
    ).toEqual([1, 2]);
    expect(
      windowed.agents.filter((row) => row.agent_type === 'subagent').map((row) => row.id)
    ).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5]);
    expect(windowed.hasMoreSubagents).toBe(true);
  });

  it('pins the open subagent when it is outside the window', () => {
    const agents = [
      agent(1, { is_primary: 1 }),
      ...Array.from({ length: 12 }, (_, i) =>
        agent(i + 2, {
          agent_type: 'subagent',
          updated_at: `2024-01-02T${String(i).padStart(2, '0')}:00:00Z`,
        })
      ),
    ];
    const windowed = agentsWithSubagentWindow(agents, SUBAGENT_PAGE_SIZE, { pinnedAgentId: 2 });
    const subIds = windowed.agents
      .filter((row) => row.agent_type === 'subagent')
      .map((row) => row.id);
    expect(subIds).toContain(2);
    expect(subIds).toHaveLength(SUBAGENT_PAGE_SIZE + 1);
    expect(windowed.hasMoreSubagents).toBe(true);
  });
});

describe('nodeHasDescendantAgent & summarizeNodeDescendants', () => {
  it('detects nested descendants and summarizes live status', () => {
    const agents = [
      agent(1, { is_primary: 1, status: 'stopped' }),
      agent(2, { agent_type: 'subagent', parent_agent_id: 1, status: 'stopped' }),
      agent(3, { agent_type: 'subagent', parent_agent_id: 2, status: 'running' }),
    ];
    const [root] = buildSessionAgentTree(agents).builders;
    expect(nodeHasDescendantAgent(root, 1)).toBe(false);
    expect(nodeHasDescendantAgent(root, 2)).toBe(true);
    expect(nodeHasDescendantAgent(root, 3)).toBe(true);
    expect(nodeHasDescendantAgent(root, '3')).toBe(true);
    expect(nodeHasDescendantAgent(root, 99)).toBe(false);

    expect(summarizeNodeDescendants(root)).toEqual({
      count: 2,
      hasRunning: true,
      hasApproval: false,
      hasFailed: false,
    });
  });
});
