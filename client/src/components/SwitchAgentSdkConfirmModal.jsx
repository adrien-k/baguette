import ConfirmModal from './ConfirmModal.jsx';
import { TEXT_FAINT, TEXT_MUTED } from '../utils/ui.js';
import { formatAgentSdkDisplayName } from '@baguette/shared/agent-sdk-display.js';

export default function SwitchAgentSdkConfirmModal({
  fromSdk,
  toSdk,
  fromLabel: fromLabelProp,
  toLabel: toLabelProp,
  onConfirm,
  onCancel,
  loading = false,
}) {
  const fromLabel = fromLabelProp ?? formatAgentSdkDisplayName(fromSdk);
  const toLabel = toLabelProp ?? formatAgentSdkDisplayName(toSdk);

  return (
    <ConfirmModal
      title="Switch agent configuration"
      confirmLabel="Switch SDK"
      loading={loading}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className={`${TEXT_MUTED} text-sm mb-2`}>
        Switch from <span className="font-medium text-heading">{fromLabel}</span> to{' '}
        <span className="font-medium text-heading">{toLabel}</span>?
      </p>
      <p className={`${TEXT_FAINT} text-xs mb-1`}>
        The next turn starts with a fresh context—the new SDK will not carry over the prior
        provider-side conversation history.
      </p>
      <p className={`${TEXT_FAINT} text-xs mb-4`}>
        Your messages stay in this session. The agent can read earlier turns with the{' '}
        <span className="font-mono text-fg-muted">GetAgentMessages</span> MCP tool when needed.
      </p>
    </ConfirmModal>
  );
}
