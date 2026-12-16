import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { agentConfigsService } from '../feathers.js';
import { sdkMetaKeys } from '../queries/keys.js';
import { isMockAgentSdkEnabled } from '@baguette/shared/mock-agent-sdk.js';

/** @typedef {{ key: string, label: string, supportsModelParams?: boolean, supportsUnboundModelListing?: boolean, usesAgentPricingTable?: boolean, appliesUserModelPrefs?: boolean, requiresModelParamsOnTurn?: boolean, credentialSchema?: object | null }} SdkMeta */

const EMPTY_METAS = [];

/**
 * JSON-serializable SDK plugin metas from `agent-configs.getSdkMetas()`.
 * Mock is omitted from `pickerMetas` unless `isMockAgentSdkEnabled()`.
 */
export function useSdkMetas() {
  const query = useQuery({
    queryKey: sdkMetaKeys.list(),
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const rows = await agentConfigsService.getSdkMetas();
      return Array.isArray(rows) ? rows : EMPTY_METAS;
    },
  });

  const metas = query.data ?? EMPTY_METAS;
  const byKey = useMemo(() => Object.fromEntries(metas.map((meta) => [meta.key, meta])), [metas]);
  const pickerMetas = useMemo(
    () => metas.filter((meta) => meta.key !== 'mock' || isMockAgentSdkEnabled()),
    [metas]
  );
  const getMeta = useCallback((key) => (key ? (byKey[key] ?? null) : null), [byKey]);

  return {
    metas,
    pickerMetas,
    loading: query.isPending,
    error: query.error ?? null,
    getMeta,
  };
}
