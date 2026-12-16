import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionsService } from '../feathers.js';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { sessionKeys } from '../queries/keys.js';
import { useInvalidateOnSessionTurnComplete } from './useInvalidateOnSessionTurnComplete.js';

const EMPTY_COMMANDS = [];

function shouldSkipConfigCommands(session) {
  if (!session?.id) return true;
  if (isGlobalSession(session)) return true;
  if (!session.session_path) return true;
  return session.status === 'archiving' || session.status === 'archived';
}

/** `.baguette.yaml` task list for the session task panel; refreshes after setup and each turn. */
export function useSessionConfigCommands(session) {
  const queryClient = useQueryClient();
  const sessionId = session?.id;
  const skip = shouldSkipConfigCommands(session);

  const invalidate = useCallback(() => {
    if (sessionId == null) return;
    void queryClient.invalidateQueries({ queryKey: sessionKeys.configCommands(sessionId) });
  }, [queryClient, sessionId]);
  useInvalidateOnSessionTurnComplete(sessionId, invalidate);

  const query = useQuery({
    queryKey: sessionKeys.configCommands(sessionId),
    enabled: !skip,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      try {
        const data = await sessionsService.commands(sessionId);
        return data.commands || EMPTY_COMMANDS;
      } catch {
        return EMPTY_COMMANDS;
      }
    },
  });

  if (skip) return EMPTY_COMMANDS;
  return query.data ?? EMPTY_COMMANDS;
}
