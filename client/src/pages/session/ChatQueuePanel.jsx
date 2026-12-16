import { useMemo } from 'react';
import { loopsService, queuedMessagesService } from '../../feathers.js';
import { useSessionLoops } from '../../hooks/useSessionLoops.js';
import { useSessionQueuedMessages } from '../../hooks/useSessionQueuedMessages.js';
import { useFilterRoutes } from '../../hooks/useFilterRoutes.js';
import { toastFeathersError } from '../../utils/toastError.jsx';
import QueuedScheduledDrawer from '../../components/chat/QueuedScheduledDrawer.tsx';

/**
 * Queued messages and tied loops above the composer: edit, cancel, and run now.
 */
export default function ChatQueuePanel({
  session,
  activeAgent,
  expanded,
  onExpandedChange,
  sendMessage,
  visible,
}) {
  const queue = useSessionQueuedMessages(session?.id);
  const tiedLoops = useSessionLoops(session?.id);
  const { loopEditUrl } = useFilterRoutes();
  const agentQueue = useMemo(() => {
    if (!activeAgent?.id) return queue;
    return queue.filter((item) => item.agent_id === activeAgent.id);
  }, [queue, activeAgent]);

  const handleQueueDelete = async (id) => {
    try {
      await queuedMessagesService.remove(id);
    } catch (err) {
      toastFeathersError('Failed to delete queued message', err);
    }
  };

  const handleTiedLoopDelete = async (loop) => {
    if (!window.confirm(`Delete loop "${loop.name || loop.prompt.slice(0, 40)}"?`)) return;
    try {
      await loopsService.remove(loop.id);
    } catch (err) {
      toastFeathersError('Failed to delete loop', err);
    }
  };

  const handleQueueSendNow = async (item) => {
    try {
      await queuedMessagesService.remove(item.id);
      await sendMessage(item.message_json, {
        force: true,
        model: item.model,
        model_params: item.model_params,
      });
    } catch (err) {
      toastFeathersError('Failed to send message', err);
    }
  };

  const handleQueueEdit = async (id, newMessageJson) => {
    try {
      await queuedMessagesService.patch(id, { message_json: newMessageJson });
    } catch (err) {
      toastFeathersError('Failed to update queued message', err);
    }
  };

  if (!visible || (agentQueue.length === 0 && tiedLoops.length === 0)) return null;

  return (
    <QueuedScheduledDrawer
      queue={agentQueue}
      tiedLoops={tiedLoops}
      session={session}
      onDelete={handleQueueDelete}
      onSendNow={handleQueueSendNow}
      onEdit={handleQueueEdit}
      loopEditUrl={loopEditUrl}
      onTiedLoopDelete={handleTiedLoopDelete}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
    />
  );
}
