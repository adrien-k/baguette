import { useState, useEffect } from 'react';
import { toastError } from '../../utils/toastError.jsx';
import { secretsService } from '../../feathers.js';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import TextInput from '../../components/TextInput.jsx';
import MaskedSecretInput from '../../components/MaskedSecretInput.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import { ConfigAddButton, ConfigRemoveButton } from '../../components/ConfigActionButtons.jsx';

function SecretRow({ secret, onDelete, onUpdated }) {
  const [key, setKey] = useState(secret.key);

  useEffect(() => {
    setKey(secret.key);
  }, [secret.key]);

  const save = async (data) => {
    try {
      await secretsService.patch(secret.id, data);
      onUpdated();
    } catch (err) {
      toastError('Failed to update secret', err);
    }
  };

  const handleKeyBlur = () => {
    const next = key.trim();
    if (!next) {
      setKey(secret.key);
      return;
    }
    if (next === secret.key) return;
    save({ key: next });
  };

  const handleValueChange = (value, edited) => {
    if (!edited) return;
    save({ value });
  };

  return (
    <ConfigListItem
      align="center"
      actions={<ConfigRemoveButton onClick={() => onDelete(secret.id)} />}
    >
      <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 min-w-0">
        <TextInput
          type="text"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onBlur={handleKeyBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.target.blur();
            if (e.key === 'Escape') {
              setKey(secret.key);
              e.target.blur();
            }
          }}
          placeholder="KEY"
          aria-label="Secret key"
          className="sm:w-40 font-mono"
        />
        <div className="flex-1 min-w-0">
          <MaskedSecretInput
            maskedValue={secret.safeValue}
            placeholder="value"
            aria-label="Secret value"
            onChange={handleValueChange}
          />
        </div>
      </div>
    </ConfigListItem>
  );
}

function SecretAddForm({ title, scope, onAdded }) {
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [saving, setSaving] = useState(false);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!newKey.trim()) return;
    setSaving(true);
    try {
      await secretsService.create({
        key: newKey.trim(),
        value: newValue,
        scope,
      });
      setNewKey('');
      setNewValue('');
      onAdded();
    } catch (err) {
      toastError('Failed to add secret', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleAdd}>
      <h4 className="text-xs font-medium text-fg-muted mb-2">{title}</h4>
      <div className="flex flex-col sm:flex-row gap-3">
        <TextInput
          type="text"
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          placeholder="KEY"
          className="sm:w-40 font-mono"
        />
        <TextInput
          type="text"
          value={newValue}
          onChange={(e) => setNewValue(e.target.value)}
          placeholder="value"
          className="flex-1 font-mono"
        />
        <ConfigAddButton type="submit" size="md" disabled={saving || !newKey.trim()}>
          Add
        </ConfigAddButton>
      </div>
    </form>
  );
}

export function SecretsTab({ scope = 'personal' }) {
  const [variables, setVariables] = useState([]);
  const isGlobal = scope === 'global';

  const load = () => {
    secretsService
      .find()
      .then((d) => setVariables(d.data))
      .catch((err) => toastError('Failed to load secrets', err));
  };

  useEffect(load, []);

  const handleDelete = async (id) => {
    try {
      await secretsService.remove(id);
      load();
    } catch (err) {
      toastError('Failed to delete secret', err);
    }
  };

  const list = variables.filter((v) => (isGlobal ? v.user_id == null : v.user_id != null));

  return (
    <div>
      <SettingsTabHeader title="Secrets">
        {isGlobal ? (
          <>
            System-wide secrets are available in{' '}
            <code className="text-secondary">.baguette.yaml</code> config where they can be assigned
            to environment variables. Personal secrets in Settings override the same key for that
            user.
          </>
        ) : (
          <>
            Secrets are available in <code className="text-secondary">.baguette.yaml</code> config
            where they can be assigned to environment variables. Personal secrets override
            system-wide secrets with the same key.
          </>
        )}
      </SettingsTabHeader>

      <SettingsSection
        title={isGlobal ? 'System-wide secrets' : 'Personal secrets'}
        description={
          isGlobal
            ? 'Shared across all users and sessions on this Baguette instance.'
            : 'Only for your account. Same key as a system-wide secret wins for your sessions.'
        }
      >
        {list.length === 0 ? (
          <ConfigListEmpty>
            {isGlobal ? 'No system-wide secrets configured.' : 'No personal secrets yet.'}
          </ConfigListEmpty>
        ) : (
          <ConfigList>
            {list.map((v) => (
              <SecretRow key={v.id} secret={v} onDelete={handleDelete} onUpdated={load} />
            ))}
          </ConfigList>
        )}
        <SecretAddForm
          title={isGlobal ? 'Add system-wide secret' : 'Add personal secret'}
          scope={isGlobal ? 'global' : 'personal'}
          onAdded={load}
        />
      </SettingsSection>
    </div>
  );
}
