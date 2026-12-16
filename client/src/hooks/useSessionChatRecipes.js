import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionsService } from '../feathers.js';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { sessionKeys } from '../queries/keys.js';
import { useInvalidateOnSessionTurnComplete } from './useInvalidateOnSessionTurnComplete.js';

const EMPTY_RECIPES = [];

function shouldSkipRecipes(session) {
  if (!session?.id) return true;
  if (isGlobalSession(session)) return true;
  if (!session.session_path) return true;
  return session.status === 'archiving' || session.status === 'archived';
}

/** Composer recipes dropdown (built-in + `.baguette.yaml` custom). */
export function useSessionChatRecipes(session, activeAgent) {
  const queryClient = useQueryClient();
  const sessionId = session?.id;
  const agentType = activeAgent?.agent_type ?? 'builder';
  const skip = shouldSkipRecipes(session);

  const invalidate = useCallback(() => {
    if (sessionId == null) return;
    void queryClient.invalidateQueries({
      queryKey: sessionKeys.chatRecipes(sessionId, agentType),
    });
  }, [agentType, queryClient, sessionId]);
  useInvalidateOnSessionTurnComplete(sessionId, invalidate);

  const query = useQuery({
    queryKey: sessionKeys.chatRecipes(sessionId, agentType),
    enabled: !skip,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      try {
        const data = await sessionsService.recipes({ id: sessionId, agent_type: agentType });
        return data.recipes || EMPTY_RECIPES;
      } catch {
        return EMPTY_RECIPES;
      }
    },
  });

  if (skip) return EMPTY_RECIPES;
  return query.data ?? EMPTY_RECIPES;
}
