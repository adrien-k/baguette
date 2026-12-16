import { useId, useState } from 'react';
import { usersService } from '../feathers.js';
import { toastError } from '../utils/toastError.jsx';
import Alert from './Alert.jsx';
import { SettingsSection } from './SettingsSection.jsx';
import { ConfigRemoveButton } from './ConfigActionButtons.jsx';
import { PRIMARY_BUTTON_SIZED } from '../utils/buttonStyles.js';

export default function McpAccessSection({
  configured,
  maskedToken,
  endpoint: endpointFromSettings,
  onTokenChange,
}) {
  const [generating, setGenerating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revealedToken, setRevealedToken] = useState(null);
  const [endpoint, setEndpoint] = useState(null);
  const tokenId = useId();

  const handleGenerate = async () => {
    setGenerating(true);
    setRevealedToken(null);
    setEndpoint(null);
    try {
      const result = await usersService.generateMcpToken();
      setRevealedToken(result.token);
      setEndpoint(result.endpoint);
      await onTokenChange?.();
    } catch (err) {
      toastError('Failed to generate MCP token', err);
    } finally {
      setGenerating(false);
    }
  };

  const handleRevoke = async () => {
    setRevoking(true);
    try {
      await usersService.revokeMcpToken();
      setRevealedToken(null);
      setEndpoint(null);
      await onTokenChange?.();
    } catch (err) {
      toastError('Failed to revoke MCP token', err);
    } finally {
      setRevoking(false);
    }
  };

  const copyToken = async () => {
    if (!revealedToken) return;
    try {
      await navigator.clipboard.writeText(revealedToken);
    } catch (err) {
      toastError('Failed to copy token', err);
    }
  };

  const displayedEndpoint = endpoint ?? endpointFromSettings;
  const showMasked = configured && maskedToken && !revealedToken;

  let generateLabel = 'Generate token';
  if (generating) generateLabel = 'Generating…';
  else if (configured) generateLabel = 'Regenerate token';

  return (
    <SettingsSection
      title="MCP access"
      description="Inbound access: let external agents (Cursor, Claude Desktop, etc.) call Baguette over HTTP MCP. Tools include listing repos, branches, models, sessions, and creating sessions."
    >
      <p className="text-xs text-faint">
        Status:{' '}
        <span className={configured ? 'text-success' : 'text-fg-muted'}>
          {configured ? 'Token configured' : 'No token — external MCP disabled'}
        </span>
      </p>

      {displayedEndpoint && configured && (
        <p className="text-xs text-fg-muted">
          Endpoint: <code className="text-secondary">{displayedEndpoint}</code>
        </p>
      )}

      {revealedToken && (
        <div className="space-y-2">
          <Alert variant="alert" className="text-xs">
            Copy this token now. It is shown only once; regenerating discards the previous token.
          </Alert>
          <div className="flex gap-2 items-start">
            <code className="flex-1 text-xs bg-control border border-strong rounded-lg px-3 py-2 text-heading break-all">
              {revealedToken}
            </code>
            <button
              type="button"
              onClick={copyToken}
              className="shrink-0 text-xs bg-control-hover hover:bg-track text-fg px-3 py-2 rounded-lg"
            >
              Copy
            </button>
          </div>
        </div>
      )}

      {showMasked && (
        <div className="space-y-2">
          <label htmlFor={tokenId} className="text-xs text-fg-muted">
            Token
          </label>
          <output
            id={tokenId}
            className="block text-xs bg-control border border-strong rounded-lg px-3 py-2 text-fg-muted font-mono break-all"
          >
            {maskedToken}
          </output>
          <p className="text-xs text-faint">
            Full token is only shown when you generate or regenerate. Use header{' '}
            <code className="text-fg-muted">Authorization: Bearer &lt;token&gt;</code>
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleGenerate}
          disabled={generating}
          className={PRIMARY_BUTTON_SIZED}
        >
          {generateLabel}
        </button>
        {configured && (
          <ConfigRemoveButton
            size="md"
            onClick={handleRevoke}
            busy={revoking}
            busyLabel="Revoking…"
          >
            Revoke token
          </ConfigRemoveButton>
        )}
      </div>
    </SettingsSection>
  );
}
