import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { RefreshCw } from 'lucide-react';
import { toastError } from '../../utils/toastError.jsx';
import { pluginsService } from '../../feathers.js';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import TextInput from '../../components/TextInput.jsx';
import { ConfigListEmpty, ConfigListGroup, ConfigListItem } from '../../components/ConfigList.jsx';
import {
  ConfigActionButton,
  ConfigAddButton,
  ConfigRemoveButton,
} from '../../components/ConfigActionButtons.jsx';

export function PluginsTab() {
  const [plugins, setPlugins] = useState([]);
  const [input, setInput] = useState('');
  const [installing, setInstalling] = useState(false);
  const [refreshingId, setRefreshingId] = useState(null);

  const load = useCallback(() => {
    pluginsService
      .find()
      .then((data) => setPlugins(Array.isArray(data) ? data : []))
      .catch((err) => toastError('Failed to load plugins', err));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleInstall = async (e) => {
    e.preventDefault();
    if (!input.trim()) return;
    setInstalling(true);
    try {
      const result = await pluginsService.create({ input: input.trim() });
      setInput('');
      load();
      const installed = result.installed?.length ?? 0;
      const skipped = result.skipped?.length ?? 0;
      if (installed > 0) {
        toast.success(
          `Installed ${installed} plugin${installed !== 1 ? 's' : ''}${skipped > 0 ? `, ${skipped} already up to date` : ''}`
        );
      } else if (skipped > 0) {
        toast.success(`All ${skipped} plugin${skipped !== 1 ? 's' : ''} already up to date`);
      }
    } catch (err) {
      toastError('Failed to install plugin', err);
    } finally {
      setInstalling(false);
    }
  };

  const handleRefresh = async (plugin) => {
    setRefreshingId(plugin.id);
    try {
      const result = await pluginsService.refresh({ id: plugin.id });
      load();
      toast.success(result.refreshed ? 'Plugin updated' : 'Already up to date');
    } catch (err) {
      toastError('Failed to refresh plugin', err);
    } finally {
      setRefreshingId(null);
    }
  };

  const handleRemove = async (plugin) => {
    try {
      await pluginsService.remove(plugin.id);
      load();
    } catch (err) {
      toastError('Failed to remove plugin', err);
    }
  };

  const grouped = plugins.reduce((acc, p) => {
    if (!acc[p.marketplace_repo]) acc[p.marketplace_repo] = [];
    acc[p.marketplace_repo].push(p);
    return acc;
  }, {});

  return (
    <div>
      <SettingsTabHeader title="Plugins">
        Install Claude Code plugins from GitHub. Plugins are instance-wide — any approved user can
        install them, and they are available to all users when starting new sessions. Each plugin
        must contain a <code className="text-secondary">.claude-plugin/plugin.json</code> file.
      </SettingsTabHeader>

      <div className="space-y-6">
        <SettingsSection
          title="Install plugin"
          description={
            <>
              Enter a GitHub URL: repo root (e.g. <code className="text-fg-muted">…/tree/main</code>
              ) or a subdirectory (e.g.{' '}
              <code className="text-fg-muted">…/tree/main/plugins/foo</code>).
            </>
          }
        >
          <form onSubmit={handleInstall} className="flex gap-2">
            <TextInput
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="https://github.com/owner/repo/tree/main"
              className="flex-1 font-mono min-w-0"
            />
            <ConfigAddButton type="submit" size="md" disabled={installing || !input.trim()}>
              {installing ? 'Installing…' : 'Install'}
            </ConfigAddButton>
          </form>
        </SettingsSection>

        <SettingsSection title="Installed plugins">
          {plugins.length === 0 ? (
            <ConfigListEmpty>No plugins installed.</ConfigListEmpty>
          ) : (
            <div className="space-y-5">
              {Object.entries(grouped).map(([marketplaceRepo, repoPlugins]) => (
                <ConfigListGroup key={marketplaceRepo} title={marketplaceRepo}>
                  {repoPlugins.map((plugin) => (
                    <ConfigListItem
                      key={plugin.id}
                      actions={
                        <>
                          <ConfigActionButton
                            icon={RefreshCw}
                            iconClassName={refreshingId === plugin.id ? 'animate-spin' : ''}
                            onClick={() => handleRefresh(plugin)}
                            disabled={refreshingId !== null}
                          >
                            {refreshingId === plugin.id ? 'Refreshing…' : 'Refresh'}
                          </ConfigActionButton>
                          <ConfigRemoveButton onClick={() => handleRemove(plugin)} />
                        </>
                      }
                    >
                      <div className="text-sm text-fg font-medium">{plugin.name}</div>
                      <div className="text-xs text-faint mt-0.5 flex items-center gap-2">
                        <code className="text-faint truncate">{plugin.plugin_path}</code>
                        {plugin.git_sha && (
                          <span className="text-faint font-mono shrink-0">
                            {plugin.git_sha.slice(0, 7)}
                          </span>
                        )}
                      </div>
                    </ConfigListItem>
                  ))}
                </ConfigListGroup>
              ))}
            </div>
          )}
        </SettingsSection>
      </div>
    </div>
  );
}
