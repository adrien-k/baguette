import { useCallback, useEffect, useState } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
import { Fingerprint } from 'lucide-react';
import { usersService } from '../../feathers.js';
import { apiFetch } from '../../api.js';
import { toastError } from '../../utils/toastError.jsx';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import { LoadingState } from '../../components/Spinner.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import { ConfigAddButton, ConfigRemoveButton } from '../../components/ConfigActionButtons.jsx';

function formatPasskeyCreatedAt(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function passkeyLabel(row) {
  const device = row.device_type || 'Passkey';
  const created = formatPasskeyCreatedAt(row.created_at);
  if (!created) return device;
  return `${device} · ${created}`;
}

export default function AccountSettingsTab({ settings, refreshAuth }) {
  const [passkeys, setPasskeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [registerBusy, setRegisterBusy] = useState(false);
  const [removingId, setRemovingId] = useState(null);

  const loadPasskeys = useCallback(() => {
    setLoading(true);
    return usersService
      .passkeyList()
      .then((rows) => setPasskeys(Array.isArray(rows) ? rows : []))
      .catch((err) => toastError('Failed to load passkeys', err))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadPasskeys();
  }, [loadPasskeys]);

  const handleRegisterPasskey = async () => {
    setRegisterBusy(true);
    try {
      const username = settings?.username || '';
      const optionsJSON = await apiFetch('/auth/passkey/register/options', {
        method: 'POST',
        body: JSON.stringify({ username }),
      });
      const credential = await startRegistration({ optionsJSON });
      await apiFetch('/auth/passkey/register/verify', {
        method: 'POST',
        body: JSON.stringify({ ...credential, username }),
      });
      loadPasskeys();
      await refreshAuth?.();
    } catch (err) {
      toastError('Failed to register passkey', err);
    } finally {
      setRegisterBusy(false);
    }
  };

  const handleRemovePasskey = async (row) => {
    setRemovingId(row.id);
    try {
      await usersService.passkeyRemove({ id: row.id });
      setPasskeys((prev) => prev.filter((item) => item.id !== row.id));
      await refreshAuth?.();
    } catch (err) {
      toastError('Failed to remove passkey', err);
    } finally {
      setRemovingId(null);
    }
  };

  let registerLabel = passkeys.length > 0 ? 'Register another passkey' : 'Register passkey';
  if (registerBusy) registerLabel = 'Waiting for passkey…';

  let listContent;
  if (loading) {
    listContent = <LoadingState size="sm" className="py-2" />;
  } else if (passkeys.length === 0) {
    listContent = <ConfigListEmpty>No passkeys registered.</ConfigListEmpty>;
  } else {
    listContent = (
      <ConfigList>
        {passkeys.map((row) => (
          <ConfigListItem
            key={row.id}
            align="center"
            actions={
              <ConfigRemoveButton
                onClick={() => handleRemovePasskey(row)}
                disabled={removingId !== null}
                busy={removingId === row.id}
              />
            }
          >
            <p className="text-sm text-fg truncate">{passkeyLabel(row)}</p>
          </ConfigListItem>
        ))}
      </ConfigList>
    );
  }

  return (
    <div>
      <SettingsTabHeader title="Account">Passkeys for signing in without GitHub.</SettingsTabHeader>

      <div className="space-y-6">
        <SettingsSection
          title="Passkeys"
          description="Register a passkey on this device or remove ones you no longer use."
          headerAside={
            <ConfigAddButton
              icon={Fingerprint}
              onClick={handleRegisterPasskey}
              disabled={registerBusy}
            >
              {registerLabel}
            </ConfigAddButton>
          }
        >
          {listContent}
        </SettingsSection>
      </div>
    </div>
  );
}
