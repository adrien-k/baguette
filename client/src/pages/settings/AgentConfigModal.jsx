import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import Modal, { ModalActions, ModalHeader } from '../../components/Modal.jsx';
import MaskedSecretInput from '../../components/MaskedSecretInput.jsx';
import Field from '../../components/Field.jsx';
import TextInput from '../../components/TextInput.jsx';
import SearchableSelect from '../../components/SearchableSelect';
import AgentTestButton from '../../components/AgentTestButton.jsx';
import AgentConfigDefaultModelPicker from './AgentConfigDefaultModelPicker.jsx';
import AgentConfigCredentialHelpTooltip from './AgentConfigCredentialHelpTooltip.jsx';
import CodexChatGptLogin from './CodexChatGptLogin.jsx';
import AgentConfigLogoPicker from './AgentConfigLogoPicker.jsx';
import AgentConfigLogo from '../../components/AgentConfigLogo.jsx';
import { agentConfigsService } from '../../feathers.js';
import { toastError } from '../../utils/toastError.jsx';
import { sdkDisplayName } from '@baguette/shared/agent-config-labels.js';
import {
  buildAgentConfigConnectivityRequest,
  buildAgentConfigCredentialOverrides,
} from '../../utils/agentConfigCredentialOverrides.js';
import { agentConfigSecretPlaceholder } from '../../utils/agentConfigSecretPlaceholder.js';
import { useSdkMetas } from '../../hooks/useSdkMetas.js';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';
import { ConfigRemoveButton } from '../../components/ConfigActionButtons.jsx';
import { INPUT_CLASS } from '../../utils/ui.js';

function envVarSelectOptions(schema) {
  return (schema?.envVarOptions ?? []).map((o) => ({
    value: o.value ?? o.env,
    label: `${o.label ?? o.value ?? o.env} (${o.value ?? o.env})`,
  }));
}

function extraEnvJsonText(value, pretty = false) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (pretty) return JSON.stringify(value, null, 2);
  return JSON.stringify(value);
}

export default function AgentConfigModal({ onClose, config, onSaved, onConfigUpdated, onDelete }) {
  const isEdit = Boolean(config?.id);
  const { currentUser } = useCurrentUser();
  const { pickerMetas, getMeta, loading: metasLoading, error: metasError } = useSdkMetas();
  const [liveConfig, setLiveConfig] = useState(config);
  const [label, setLabel] = useState('');
  const [sdk, setSdk] = useState('');
  const [apiUrl, setApiUrl] = useState('');
  const [apiKey, setApiKey] = useState(null);
  const [apiKeyDirty, setApiKeyDirty] = useState(false);
  const [apiKeyEnvVar, setApiKeyEnvVar] = useState('');
  const [extraEnvJson, setExtraEnvJson] = useState('');
  const [logo, setLogo] = useState(null);
  const [saving, setSaving] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [draftDefaultModel, setDraftDefaultModel] = useState(null);
  const [modelsReloadKey, setModelsReloadKey] = useState(0);
  const labelId = useId();
  const sdkId = useId();
  const envVarId = useId();
  const secretId = useId();
  const logoId = useId();
  const apiUrlId = useId();
  const extraEnvId = useId();
  /** Previous SDK when syncing default label on SDK change (create flow only). */
  const prevSdkForLabelRef = useRef(null);

  const schema = getMeta(sdk)?.credentialSchema ?? null;
  const envOptions = useMemo(() => envVarSelectOptions(schema), [schema]);
  const hasEnvVarSelect = envOptions.length > 0;
  const useSearchableEnvSelect = envOptions.length > 4;

  const sdkOptions = useMemo(
    () => pickerMetas.map((m) => ({ value: m.key, label: m.label })),
    [pickerMetas]
  );

  useEffect(() => {
    if (metasError) toastError('Failed to load agent SDKs', metasError);
  }, [metasError]);

  useEffect(() => {
    setLiveConfig(config);
    if (config) {
      const meta = pickerMetas.find((m) => m.key === config.sdk);
      const nextSchema = meta?.credentialSchema;
      setLabel(config.label ?? '');
      setSdk(config.sdk ?? '');
      setApiUrl(config.api_url ?? '');
      setApiKey(null);
      setApiKeyDirty(false);
      setApiKeyEnvVar(config.api_key_env_var ?? nextSchema?.defaultEnvVar ?? '');
      setExtraEnvJson(extraEnvJsonText(config.extra_env_json, true));
      setLogo(config.logo ?? null);
      setMoreOpen(
        Boolean(config.logo) ||
          Boolean(config.api_url?.trim()) ||
          Boolean(extraEnvJsonText(config.extra_env_json).trim())
      );
      prevSdkForLabelRef.current = config.sdk ?? '';
      return;
    }
    prevSdkForLabelRef.current = null;
    const first = pickerMetas[0];
    const firstSdk = first?.key ?? '';
    setLabel(sdkDisplayName(firstSdk, first?.label));
    setSdk(firstSdk);
    setApiUrl('');
    setApiKey(null);
    setApiKeyDirty(false);
    setApiKeyEnvVar(first?.credentialSchema?.defaultEnvVar ?? '');
    setExtraEnvJson('');
    setLogo(null);
    setMoreOpen(false);
    setDraftDefaultModel(null);
  }, [config, pickerMetas]);

  useEffect(() => {
    if (isEdit) return;
    const prevSdk = prevSdkForLabelRef.current;
    if (prevSdk === null) {
      prevSdkForLabelRef.current = sdk;
      return;
    }
    if (prevSdk === sdk) return;
    const prevMeta = getMeta(prevSdk);
    const nextMeta = getMeta(sdk);
    setLabel((current) => {
      const trimmed = current.trim();
      if (!trimmed || trimmed === sdkDisplayName(prevSdk, prevMeta?.label)) {
        return sdkDisplayName(sdk, nextMeta?.label);
      }
      return current;
    });
    setApiKeyEnvVar(nextMeta?.credentialSchema?.defaultEnvVar ?? '');
    prevSdkForLabelRef.current = sdk;
  }, [sdk, isEdit, getMeta]);

  const handleConfigPatched = (updated) => {
    setLiveConfig(updated);
    onConfigUpdated?.(updated);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload = {
        label: label.trim(),
        sdk,
        api_url: schema?.hasApiUrl ? apiUrl.trim() || null : null,
        api_key_env_var:
          schema?.defaultEnvVar == null ? null : apiKeyEnvVar.trim() || schema.defaultEnvVar,
      };
      if (extraEnvJson.trim()) {
        try {
          JSON.parse(extraEnvJson);
          payload.extra_env_json = extraEnvJson.trim();
        } catch {
          toastError('Invalid extra env JSON', new Error('Must be valid JSON object'));
          setSaving(false);
          return;
        }
      } else {
        payload.extra_env_json = null;
      }
      if (apiKeyDirty) payload.api_key = apiKey ?? '';
      payload.logo = logo;
      if (draftDefaultModel) payload.default_model = draftDefaultModel;

      const saved = isEdit
        ? await agentConfigsService.patch(config.id, payload)
        : await agentConfigsService.create(payload);
      onSaved?.(saved);
      onClose();
    } catch (err) {
      toastError(
        isEdit ? 'Failed to update agent configuration' : 'Failed to create agent configuration',
        err
      );
    } finally {
      setSaving(false);
    }
  };

  const secretPlaceholder = agentConfigSecretPlaceholder(schema, apiKeyEnvVar);
  const secretLabel = schema?.secretLabel ?? 'API key';
  const isOwner = Boolean(currentUser?.owner);
  const ownerOnlySystemAuth = getMeta(sdk)?.ownerOnlySystemAuth !== false;
  const needsApiKey = ownerOnlySystemAuth && !isOwner;
  const hasApiKey = apiKeyDirty
    ? Boolean(apiKey?.trim())
    : Boolean(isEdit && config?.api_key_configured);
  const secretHint =
    schema?.secretHint ??
    (needsApiKey
      ? 'Required. Only the instance owner can use default system authentication without an API key.'
      : null);

  const pickerConfig = liveConfig?.id ? liveConfig : null;
  const agentConfigId = config?.id ?? liveConfig?.id ?? null;

  const credentialOverrides = useMemo(
    () =>
      buildAgentConfigCredentialOverrides({
        schema,
        savedConfig: config,
        apiUrl,
        apiKey,
        apiKeyDirty,
        apiKeyEnvVar,
      }),
    [schema, config, apiUrl, apiKey, apiKeyDirty, apiKeyEnvVar]
  );

  const renderSdkOption = (option) => (
    <span className="flex items-center gap-2 min-w-0">
      <AgentConfigLogo sdk={option.value} logo={null} className="w-5 h-5 shrink-0" size={20} />
      <span className="truncate">{option.label}</span>
    </span>
  );

  const connectivityRequest = useMemo(
    () =>
      buildAgentConfigConnectivityRequest({
        sdk,
        schema,
        savedConfig: config,
        apiUrl,
        apiKey,
        apiKeyDirty,
        apiKeyEnvVar,
        agentConfigId,
      }),
    [sdk, schema, config, apiUrl, apiKey, apiKeyDirty, apiKeyEnvVar, agentConfigId]
  );

  const envVarFieldLabel = envOptions.length > 4 ? 'Provider env var' : 'Credential type';

  return (
    <Modal maxWidth="max-w-lg" padding="p-5">
      <ModalHeader
        title={isEdit ? 'Edit agent configuration' : 'Add agent configuration'}
        onClose={onClose}
        disabled={saving}
      />
      <Field label="Label" htmlFor={labelId} hint="Max 20 characters, unique per account.">
        <TextInput
          id={labelId}
          maxLength={20}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </Field>
      <Field
        label="SDK"
        htmlFor={sdkId}
        hint="Uses each SDK’s default logo. Pick a different mark under More options."
      >
        <SearchableSelect
          id={sdkId}
          options={sdkOptions}
          value={sdk}
          onChange={setSdk}
          disabled={isEdit || saving || metasLoading}
          disabledText="SDK cannot be changed after creation"
          placeholder={metasLoading ? 'Loading SDKs…' : 'Select SDK…'}
          emptyText="No matching SDKs"
          getOptionValue={(o) => o.value}
          getOptionLabel={(o) => o.label}
          renderOption={renderSdkOption}
          renderSelected={renderSdkOption}
        />
      </Field>
      {hasEnvVarSelect ? (
        <Field
          label={envVarFieldLabel}
          htmlFor={envVarId}
          labelAccessory={<AgentConfigCredentialHelpTooltip schema={schema} />}
        >
          {useSearchableEnvSelect ? (
            <SearchableSelect
              id={envVarId}
              options={envOptions}
              value={apiKeyEnvVar}
              onChange={setApiKeyEnvVar}
              getOptionValue={(o) => o.value}
              getOptionLabel={(o) => o.label}
              placeholder="Select provider…"
            />
          ) : (
            <select
              id={envVarId}
              className={INPUT_CLASS}
              value={apiKeyEnvVar}
              onChange={(e) => setApiKeyEnvVar(e.target.value)}
            >
              {envOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      <Field label={secretLabel} htmlFor={secretId} hint={secretHint || undefined}>
        <MaskedSecretInput
          id={secretId}
          maskedValue={config?.api_key ?? null}
          placeholder={secretPlaceholder}
          onChange={(val, dirty) => {
            setApiKey(val);
            setApiKeyDirty(dirty);
          }}
        />
      </Field>
      {getMeta(sdk)?.chatGptLogin ? (
        <Field
          asFieldset
          label="ChatGPT sign-in"
          hint="Runs the device-code OAuth flow in your browser. Login state is stored per Baguette account."
        >
          <CodexChatGptLogin
            configId={isEdit ? config.id : null}
            sdk={sdk}
            disabled={saving}
            onAuthenticated={() => setModelsReloadKey((k) => k + 1)}
          />
        </Field>
      ) : null}
      <Field asFieldset label="Connection">
        <AgentTestButton sdk={sdk} testRequest={connectivityRequest} />
      </Field>
      <Field
        asFieldset
        label="Default model"
        hint="Pre-selected when you switch to this configuration in a session."
      >
        <AgentConfigDefaultModelPicker
          config={pickerConfig ?? { sdk, default_model: draftDefaultModel }}
          sdk={sdk}
          agentConfigId={agentConfigId}
          credentialFields={credentialOverrides}
          onConfigChange={handleConfigPatched}
          onDraftDefaultModelChange={setDraftDefaultModel}
          disabled={saving}
          reloadKey={modelsReloadKey}
        />
      </Field>
      <div className="pt-1">
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          className="flex items-center gap-1.5 text-xs text-fg-muted hover:text-heading transition-colors"
        >
          <ChevronRight className={`w-3 h-3 transition-transform ${moreOpen ? 'rotate-90' : ''}`} />
          More options
        </button>
        {moreOpen && (
          <div className="mt-3 space-y-4">
            <Field
              label="Logo"
              htmlFor={logoId}
              hint="Shown in the model picker; defaults to the SDK mark."
            >
              <AgentConfigLogoPicker
                id={logoId}
                sdk={sdk}
                value={logo}
                onChange={setLogo}
                disabled={saving}
              />
            </Field>
            {schema?.hasApiUrl ? (
              <Field
                label="API base URL"
                htmlFor={apiUrlId}
                hint="Routing non-Anthropic models through the Claude SDK can produce incorrect usage and cost figures. Prefer the Pi SDK for accurate billing."
              >
                <TextInput
                  id={apiUrlId}
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  placeholder="https://api.anthropic.com"
                />
              </Field>
            ) : null}
            <Field label="Extra env (JSON)" htmlFor={extraEnvId} className="mb-0">
              <textarea
                id={extraEnvId}
                className={`${INPUT_CLASS} font-mono text-xs min-h-[80px]`}
                value={extraEnvJson}
                onChange={(e) => setExtraEnvJson(e.target.value)}
                placeholder='{"MY_VAR": "value"}'
              />
            </Field>
          </div>
        )}
      </div>
      <ModalActions className="flex items-center justify-between gap-2 mt-4">
        {isEdit && onDelete ? (
          <ConfigRemoveButton size="md" onClick={onDelete} disabled={saving}>
            Delete
          </ConfigRemoveButton>
        ) : (
          <span />
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={GHOST_BUTTON_CLASS} onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className={PRIMARY_BUTTON_SIZED}
            onClick={handleSave}
            disabled={saving || !label.trim() || !sdk || (needsApiKey && !hasApiKey)}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </ModalActions>
    </Modal>
  );
}
