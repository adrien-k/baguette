import { useCallback, useEffect, useRef } from 'react';
import { useAddBuilderFlow } from '../../hooks/useAddBuilderFlow.js';

function isSessionRowAddBuilderBlocked(sessionRow) {
  if (!sessionRow) return true;
  return (
    !!sessionRow.archived_at ||
    sessionRow.status === 'archiving' ||
    sessionRow.status === 'archived'
  );
}

/** Add-builder modal open/confirm, including the sidebar deep-link. */
export function useSessionAddBuilder({
  gitSession,
  primaryBuilderForChat,
  selectAgent,
  isReadonly,
  routeSessionId,
  location,
  navigate,
  sessionUrl,
}) {
  const addBuilderFlow = useAddBuilderFlow({
    session: gitSession,
    modelAgent: primaryBuilderForChat,
    onSelectAgent: selectAgent,
  });
  const {
    open: addBuilderOpen,
    modalKey: addBuilderModalKey,
    initialPrompt: addBuilderInitialPrompt,
    initialFiles: addBuilderInitialFiles,
    initialLabel: addBuilderInitialLabel,
    adding: addBuilderSaving,
    composerClearNonce: addBuilderComposerClearNonce,
    recipes: addBuilderRecipes,
    openModal: openAddBuilderModal,
    closeModal: closeAddBuilderModal,
    handleConfirm: confirmAddBuilder,
  } = addBuilderFlow;

  const handleOpenAddBuilder = useCallback(
    (arg = '') => {
      if (isReadonly || !gitSession?.id) return;
      openAddBuilderModal(arg);
    },
    [isReadonly, gitSession?.id, openAddBuilderModal]
  );

  const handleAddBuilderFromSidebar = useCallback(
    (sessionRow) => {
      if (!sessionRow?.id || isSessionRowAddBuilderBlocked(sessionRow)) return;
      if (String(sessionRow.id) === String(routeSessionId) && gitSession?.id) {
        handleOpenAddBuilder('');
        return;
      }
      const base = sessionUrl(sessionRow.id);
      navigate(`${base}?view=chat`, { state: { openAddBuilder: true } });
    },
    [routeSessionId, gitSession?.id, handleOpenAddBuilder, navigate, sessionUrl]
  );

  const pendingOpenAddBuilderRef = useRef(false);

  useEffect(() => {
    pendingOpenAddBuilderRef.current = false;
  }, [routeSessionId]);

  useEffect(() => {
    if (!location.state?.openAddBuilder || isReadonly) return;
    if (!gitSession?.id || String(gitSession.id) !== String(routeSessionId)) return;
    if (pendingOpenAddBuilderRef.current) return;
    pendingOpenAddBuilderRef.current = true;
    const { openAddBuilder: _drop, ...restState } = location.state ?? {};
    navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true, state: Object.keys(restState).length ? restState : null }
    );
    openAddBuilderModal('');
  }, [
    location.pathname,
    location.search,
    location.state,
    routeSessionId,
    gitSession?.id,
    isReadonly,
    navigate,
    openAddBuilderModal,
  ]);

  return {
    addBuilderOpen,
    addBuilderModalKey,
    addBuilderInitialPrompt,
    addBuilderInitialFiles,
    addBuilderInitialLabel,
    addBuilderSaving,
    addBuilderComposerClearNonce,
    addBuilderRecipes,
    closeAddBuilderModal,
    confirmAddBuilder,
    handleOpenAddBuilder,
    handleAddBuilderFromSidebar,
  };
}
