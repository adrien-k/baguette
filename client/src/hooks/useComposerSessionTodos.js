import { useCallback, useMemo } from 'react';
import { filterComposerSessionTodos } from '@baguette/shared/composer-session-todos.js';
import { useGetSessionPlans } from './useGetSessionPlans.js';
import { useGetSessionTodos } from './useGetSessionTodos.js';

/**
 * Composer todo drawer. Rows come from the session todo and plan queries;
 * plan/todo SSE events invalidate those entries in `sseCacheBridge`.
 * `current_plan_id` is read from the agent the caller already has.
 */
export function useComposerSessionTodos(sessionId, activeAgent, { enabled = true } = {}) {
  const active = enabled && sessionId != null;
  const {
    todos: allTodos,
    loading: todosLoading,
    reload: reloadTodos,
  } = useGetSessionTodos(sessionId, { enabled, openOnly: false });
  const {
    plans,
    loading: plansLoading,
    reload: reloadPlans,
  } = useGetSessionPlans(sessionId, { enabled });

  const reload = useCallback(() => {
    if (!active) return;
    void reloadTodos();
    void reloadPlans();
  }, [active, reloadPlans, reloadTodos]);

  const todos = useMemo(
    () =>
      filterComposerSessionTodos(allTodos, {
        currentPlanId: activeAgent?.current_plan_id,
        plans,
      }),
    [activeAgent?.current_plan_id, allTodos, plans]
  );

  return { todos, loading: active && (todosLoading || plansLoading), reload };
}
