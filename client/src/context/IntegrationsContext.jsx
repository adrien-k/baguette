import { createContext, useCallback, useContext, useMemo } from 'react';
import { useAuth } from '../hooks/useAuth.jsx';
import { useIntegrations } from '../hooks/useIntegrations.js';

const EMPTY_INTEGRATIONS_CONTEXT = {
  integrations: [],
  loading: false,
  refetch: () => Promise.resolve(),
  getIntegrationById: () => null,
};

const IntegrationsContext = createContext(null);

export function IntegrationsProvider({ children }) {
  const { user } = useAuth();
  const { integrations, loading, refetch } = useIntegrations(Boolean(user?.approved));

  const integrationsById = useMemo(() => {
    const map = new Map();
    for (const integration of integrations) {
      if (integration?.id != null) {
        map.set(String(integration.id), integration);
      }
    }
    return map;
  }, [integrations]);

  const getIntegrationById = useCallback(
    (id) => {
      if (id == null) return null;
      return integrationsById.get(String(id)) ?? null;
    },
    [integrationsById]
  );

  const value = useMemo(
    () => ({ integrations, loading, refetch, getIntegrationById }),
    [integrations, loading, refetch, getIntegrationById]
  );

  return <IntegrationsContext.Provider value={value}>{children}</IntegrationsContext.Provider>;
}

export function useIntegrationsContext() {
  return useContext(IntegrationsContext) ?? EMPTY_INTEGRATIONS_CONTEXT;
}
