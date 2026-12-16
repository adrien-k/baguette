import { useEffect, useState } from 'react';
import { mcpServersService, pluginsService, skillsService } from '../../feathers.js';
import { toastError } from '../../utils/toastError.jsx';

function sameStringArray(a, b) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((item, i) => item === b[i]);
}

/** Plugins, skill catalog, and MCP server toggles loaded for the builder form. */
export function useBuilderFormCatalogs({
  isGlobal,
  selectedRepo,
  editingLoop,
  persistKey,
  draftStore,
  seededDefaultSkillsRef,
  userSettings,
  formSeedToken,
  setSelectedAutoLoadSkills,
}) {
  const [availablePlugins, setAvailablePlugins] = useState([]);
  const [skillCatalog, setSkillCatalog] = useState([]);
  const [mcpCatalog, setMcpCatalog] = useState([]);
  const [mcpEnabled, setMcpEnabled] = useState({});

  useEffect(() => {
    pluginsService
      .find()
      .then((d) => setAvailablePlugins(Array.isArray(d) ? d : []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const repoId = isGlobal ? null : selectedRepo?.id;
    const defaultLabels = userSettings?.default_auto_load_skills ?? [];
    skillsService
      .listCatalog({ repo_id: repoId ?? undefined })
      .then((res) => {
        if (cancelled) return;
        const rows = res?.skills ?? [];
        setSkillCatalog(rows);
        const labels = new Set(rows.map((s) => s.label));
        setSelectedAutoLoadSkills((prev) => {
          const kept = prev.filter((item) => labels.has(item));
          if (kept.length) return sameStringArray(prev, kept) ? prev : kept;
          if (editingLoop || seededDefaultSkillsRef.current) {
            return sameStringArray(prev, kept) ? prev : kept;
          }
          if (persistKey && 'autoLoadSkills' in draftStore) {
            seededDefaultSkillsRef.current = true;
            return sameStringArray(prev, kept) ? prev : kept;
          }
          seededDefaultSkillsRef.current = true;
          const seeded = defaultLabels.filter((item) => labels.has(item));
          return sameStringArray(prev, seeded) ? prev : seeded;
        });
      })
      .catch((err) => {
        if (!cancelled) toastError('Failed to load skills', err);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- draftStore read for restored draft; omit store identity
  }, [
    isGlobal,
    selectedRepo?.id,
    editingLoop,
    persistKey,
    userSettings?.default_auto_load_skills,
    formSeedToken,
  ]);

  useEffect(() => {
    let cancelled = false;
    mcpServersService
      .find()
      .then((res) => {
        if (cancelled) return;
        const rows = res?.data ?? [];
        setMcpCatalog(rows);
        const stored = editingLoop?.mcp_servers;
        const useStored = stored && typeof stored === 'object';
        const next = {};
        for (const server of rows) {
          const key = String(server.id);
          if (useStored) next[key] = stored[key] === true || stored[server.id] === true;
          else next[key] = !!server.enabled;
        }
        setMcpEnabled(next);
      })
      .catch((err) => {
        if (!cancelled) toastError('Failed to load MCP servers', err);
      });
    return () => {
      cancelled = true;
    };
    // Reload defaults when opening a different loop. A new session form uses Settings toggles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingLoop?.id]);

  return {
    availablePlugins,
    skillCatalog,
    mcpCatalog,
    mcpEnabled,
    setMcpEnabled,
  };
}
