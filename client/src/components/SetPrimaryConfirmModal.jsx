import ConfirmModal from './ConfirmModal.jsx';
import { TEXT_SECONDARY } from '../utils/ui.js';
import { agentDisplayTitle } from '../utils/sessionAgents.js';

export default function SetPrimaryConfirmModal({ agent, onConfirm, onCancel, loading }) {
  const title = agent ? agentDisplayTitle(agent) : 'this builder';
  let confirmLabel = 'Make primary';
  if (loading) confirmLabel = 'Switching…';

  return (
    <ConfirmModal
      title="Make primary builder?"
      confirmLabel={confirmLabel}
      loading={loading}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className={`text-sm ${TEXT_SECONDARY} mb-3`}>
        <span className="font-medium text-heading">{title}</span> will become this session&apos;s
        primary builder.
      </p>

      <ul className={`list-disc pl-5 space-y-1.5 text-sm ${TEXT_SECONDARY} mb-4`}>
        <li>
          Messages sent without picking an agent, and MCP tools that omit <code>agent_id</code>, go
          to the primary builder.
        </li>
        <li>
          <code>WatchAgent</code> and <code>StopAgent</code> without an agent id follow the primary
          builder (a wait, or a stop of the whole session).
        </li>
        <li>
          The current primary builder becomes a secondary builder. Its chat history is unchanged.
        </li>
        <li>Subagents stay attached to the builder that started them.</li>
      </ul>
    </ConfirmModal>
  );
}
