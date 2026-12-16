import { useId } from 'react';
import UsageLimitActionSelect from '../UsageLimitActionSelect.jsx';
import UsageLimitInput from '../UsageLimitInput.jsx';
import { DEFAULT_USAGE_LIMIT_ACTION } from '../../utils/usageLimitActions.jsx';

export default function DefaultUsageLimitsFields({
  action,
  onActionChange,
  limitText,
  onLimitTextChange,
}) {
  const actionId = useId();
  const limitId = useId();
  const effectiveAction = action ?? DEFAULT_USAGE_LIMIT_ACTION;

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={actionId} className="block text-sm font-medium text-secondary mb-1">
          When a usage limit is reached
        </label>
        <UsageLimitActionSelect id={actionId} value={effectiveAction} onChange={onActionChange} />
      </div>
      {effectiveAction === 'continue' && (
        <div>
          <label htmlFor={limitId} className="block text-sm font-medium text-secondary mb-1">
            Overage Usage limit{' '}
            <span className="text-faint font-normal">(USD of credits — empty for unlimited)</span>
          </label>
          <UsageLimitInput id={limitId} value={limitText} onChange={onLimitTextChange} />
        </div>
      )}
    </div>
  );
}
