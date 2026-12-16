import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useSessionBranchCommits } from '../../hooks/useSessionBranchCommits.js';
import { useSessionChangedFiles } from '../../hooks/useSessionChangedFiles.js';
import { useSessionDiff } from '../../hooks/useSessionDiff.js';
import { useSessionFileFilters } from '../../hooks/useSessionFileFilters.js';
import { diffFileDisplayPath } from '../../utils/paths.js';

/** Diff commit/file selection and the git queries that feed the diff and side panel. */
export function useSessionDiffPane({
  gitSession,
  sidePanelTab,
  activeView,
  selectedDiffCommit,
  isMdUp,
  setShowTasks,
}) {
  const [, setSearchParams] = useSearchParams();
  const [scrollToDiffFile, setScrollToDiffFile] = useState(null);
  const [selectedDiffFile, setSelectedDiffFile] = useState(null);
  const fileFilters = useSessionFileFilters();
  const [pendingSidebarDiffFile, setPendingSidebarDiffFile] = useState(null);
  const filesCommitSha =
    activeView === 'diff' && selectedDiffCommit !== 'all' ? selectedDiffCommit : null;
  const shouldLoadBranchCommits = sidePanelTab === 'commits' || activeView === 'diff';
  const shouldLoadChangedFiles = sidePanelTab === 'files' || activeView === 'diff';
  const diffViewActive = activeView === 'diff';
  const {
    commits: branchCommits,
    loading: branchCommitsLoading,
    refresh: refreshBranchCommits,
  } = useSessionBranchCommits(gitSession, shouldLoadBranchCommits);
  const {
    files: diffFiles,
    loading: changedFilesLoading,
    refresh: refreshChangedFiles,
  } = useSessionChangedFiles(gitSession, filesCommitSha, shouldLoadChangedFiles);
  const {
    diff: sessionDiff,
    fileByFile: sessionDiffFileByFile,
    diffFile: sessionDiffActiveFile,
    loading: sessionDiffLoading,
    error: sessionDiffError,
    stale: sessionDiffStale,
    hasFetched: sessionDiffHasFetched,
    refresh: refreshSessionDiff,
  } = useSessionDiff(
    gitSession,
    selectedDiffCommit,
    diffViewActive,
    selectedDiffFile ?? pendingSidebarDiffFile
  );
  const diffSelectorFile = selectedDiffFile ?? sessionDiffActiveFile;

  useEffect(() => {
    setSelectedDiffFile(null);
    setPendingSidebarDiffFile(null);
  }, [gitSession?.id, selectedDiffCommit]);

  useEffect(() => {
    if (!pendingSidebarDiffFile || sessionDiffLoading) return;
    if (sessionDiffFileByFile) {
      setSelectedDiffFile(pendingSidebarDiffFile);
      setPendingSidebarDiffFile(null);
      return;
    }
    setScrollToDiffFile(pendingSidebarDiffFile);
    setPendingSidebarDiffFile(null);
  }, [sessionDiffFileByFile, sessionDiffLoading, pendingSidebarDiffFile]);

  const handleSelectDiffFile = useCallback(
    (file) => {
      const path = diffFileDisplayPath(file);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (activeView !== 'diff') next.set('view', 'diff');
          if (!isMdUp) next.delete('panel');
          return next;
        },
        { replace: true }
      );
      if (sessionDiffFileByFile) {
        setSelectedDiffFile(path);
        setPendingSidebarDiffFile(null);
      } else if (sessionDiffLoading) {
        setPendingSidebarDiffFile(path);
      } else {
        setScrollToDiffFile(path);
        setPendingSidebarDiffFile(null);
      }
      if (!isMdUp) setShowTasks(false);
    },
    [
      activeView,
      sessionDiffFileByFile,
      sessionDiffLoading,
      isMdUp,
      setSearchParams,
      setShowTasks,
      setSelectedDiffFile,
      setPendingSidebarDiffFile,
    ]
  );

  const clearScrollToDiffFile = useCallback(() => setScrollToDiffFile(null), []);

  return {
    fileFilters,
    branchCommits,
    branchCommitsLoading,
    refreshBranchCommits,
    diffFiles,
    changedFilesLoading,
    refreshChangedFiles,
    sessionDiff,
    sessionDiffFileByFile,
    sessionDiffLoading,
    sessionDiffError,
    sessionDiffStale,
    sessionDiffHasFetched,
    refreshSessionDiff,
    diffSelectorFile,
    setSelectedDiffFile,
    scrollToDiffFile,
    clearScrollToDiffFile,
    diffViewActive,
    handleSelectDiffFile,
  };
}
