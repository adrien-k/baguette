import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { agentConfigsService } from '../feathers.js';
import { agentConfigKeys } from '../queries/keys.js';
import { toastError } from '../utils/toastError.jsx';
import { fetchAgentConfigModels } from '../utils/fetchAgentSdkModels.js';
import { modelsKeptForFetch, shouldFetchModels } from '../utils/agentConfigModelCache.js';

const AgentConfigContext = createContext(null);
const EMPTY_CONFIGS = [];

function configOptionFromRow(config) {
  return {
    key: String(config.id),
    label: config.label,
    sdk: config.sdk,
    logo: config.logo ?? null,
    default_model: config.default_model,
  };
}

export function AgentConfigProvider({ children }) {
  const [modelCache, setModelCache] = useState({});
  const modelGenRef = useRef({});
  const modelCacheKeysRef = useRef(new Set());
  const modelCacheRef = useRef(modelCache);
  const seenConfigFetchRef = useRef(0);
  const knownConfigIdsRef = useRef(new Set());

  const query = useQuery({
    queryKey: agentConfigKeys.list(),
    queryFn: async () => {
      const res = await agentConfigsService.find();
      return res.data ?? [];
    },
  });

  const configs = query.data ?? EMPTY_CONFIGS;

  useEffect(() => {
    if (!query.error || query.data != null) return;
    toastError('Failed to load agent configurations', query.error);
  }, [query.error, query.data]);

  const dropModelCache = useCallback((configId) => {
    if (configId == null || configId === '') return;
    const key = String(configId);
    modelCacheKeysRef.current.delete(key);
    delete modelGenRef.current[key];
    const nextRef = { ...modelCacheRef.current };
    delete nextRef[key];
    modelCacheRef.current = nextRef;
    setModelCache((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const getConfig = useCallback(
    (id) => {
      if (id == null || id === '') return null;
      const key = String(id);
      const row = configs.find((config) => String(config.id) === key);
      return row ? configOptionFromRow(row) : null;
    },
    [configs]
  );

  const getModels = useCallback(
    (configId) => {
      if (configId == null || configId === '') return [];
      const entry = modelCache[String(configId)];
      const list = entry?.models;
      return Array.isArray(list) ? list : [];
    },
    [modelCache]
  );

  const modelsStatus = useCallback(
    (configId) => {
      if (configId == null || configId === '') return 'idle';
      return modelCache[String(configId)]?.status ?? 'idle';
    },
    [modelCache]
  );

  const ensureModels = useCallback((configId, { force = false } = {}) => {
    if (configId == null || configId === '') return;
    const key = String(configId);
    const entry = modelCacheRef.current[key];
    if (!shouldFetchModels(entry?.status, { force })) return;

    const gen = (modelGenRef.current[key] ?? 0) + 1;
    modelGenRef.current[key] = gen;
    modelCacheKeysRef.current.add(key);
    modelCacheRef.current = {
      ...modelCacheRef.current,
      [key]: { models: modelsKeptForFetch(entry), status: 'loading' },
    };

    setModelCache((prev) => {
      if (modelGenRef.current[key] !== gen) return prev;
      const next = {
        ...prev,
        [key]: { models: modelsKeptForFetch(prev[key] ?? entry), status: 'loading' },
      };
      modelCacheRef.current = next;
      return next;
    });

    fetchAgentConfigModels({ agentConfigId: Number(key) })
      .then(({ models: list }) => {
        if (modelGenRef.current[key] !== gen) return;
        setModelCache((prev) => {
          if (modelGenRef.current[key] !== gen) return prev;
          const next = { ...prev, [key]: { models: list, status: 'ready' } };
          modelCacheRef.current = next;
          return next;
        });
      })
      .catch(() => {
        if (modelGenRef.current[key] !== gen) return;
        setModelCache((prev) => {
          if (modelGenRef.current[key] !== gen) return prev;
          const previous = modelsKeptForFetch(prev[key] ?? entry);
          const next = { ...prev, [key]: { models: previous, status: 'error' } };
          modelCacheRef.current = next;
          return next;
        });
      });
  }, []);

  const refetchCachedModels = useCallback(() => {
    const keys = [...modelCacheKeysRef.current];
    for (const key of keys) {
      ensureModels(key, { force: true });
    }
  }, [ensureModels]);

  const { refetch } = query;
  const reload = useCallback(
    (opts = {}) => {
      // `silent` callers only wanted no loading flash. Refetch keeps the
      // previous list on failure, so a reconnect blip cannot wipe pickers.
      void opts;
      return refetch().then(() => undefined);
    },
    [refetch]
  );

  // Config list changes (including reconnect resync) refresh cached model
  // lists and drop models for removed configurations. The first successful
  // load only records ids — nothing is cached yet.
  useEffect(() => {
    if (!query.data) return;
    const nextIds = new Set(query.data.map((row) => String(row.id)));
    for (const id of knownConfigIdsRef.current) {
      if (!nextIds.has(id)) dropModelCache(id);
    }
    knownConfigIdsRef.current = nextIds;
    if (!seenConfigFetchRef.current) {
      seenConfigFetchRef.current = query.dataUpdatedAt || 1;
      return;
    }
    if (query.dataUpdatedAt === seenConfigFetchRef.current) return;
    seenConfigFetchRef.current = query.dataUpdatedAt;
    refetchCachedModels();
  }, [query.data, query.dataUpdatedAt, dropModelCache, refetchCachedModels]);

  const configOptions = useMemo(() => configs.map(configOptionFromRow), [configs]);

  const value = useMemo(
    () => ({
      configs,
      configOptions,
      loading: query.isPending,
      reload,
      getConfig,
      ensureModels,
      getModels,
      modelsStatus,
    }),
    [
      configs,
      configOptions,
      query.isPending,
      reload,
      getConfig,
      ensureModels,
      getModels,
      modelsStatus,
    ]
  );

  return <AgentConfigContext.Provider value={value}>{children}</AgentConfigContext.Provider>;
}

export function useAgentConfigContext() {
  const ctx = useContext(AgentConfigContext);
  if (!ctx) {
    throw new Error('useAgentConfigContext must be used within AgentConfigProvider');
  }
  return ctx;
}
