import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { tasksService } from '../../feathers.js';
import { useGetTasks } from '../../hooks/useGetTasks.js';
import { useSessionConfigCommands } from '../../hooks/useSessionConfigCommands.js';
import { toastError, toastFeathersError } from '../../utils/toastError.jsx';
import { taskConfirmStateFromCommand } from '../../utils/taskPanelGrouping.js';

/**
 * Start, stop, retry, delete, and confirm flows for session tasks.
 */
export function useSessionTaskActions({
  session,
  sessionId,
  gitSession,
  routeSessionId,
  setShowTasks,
}) {
  const [, setSearchParams] = useSearchParams();
  const { tasks: tasksFromHook } = useGetTasks({ sessionId, skip: !sessionId });
  const configCommands = useSessionConfigCommands(gitSession);
  const [activeTaskModal, setActiveTaskModal] = useState(null);
  const [pendingTaskConfirm, setPendingTaskConfirm] = useState(null);

  const tasks = useMemo(
    () =>
      (tasksFromHook || []).map((t) => ({
        id: t.id,
        pid: t.pid,
        command: t.command,
        label: t.label,
        task_key: t.task_key ?? null,
        created_at: t.created_at,
        started_at: t.started_at,
        exited_at: t.exited_at,
        ports: t.ports ?? {},
        status: t.status ?? 'waiting',
        exitCode: t.exit_code,
      })),
    [tasksFromHook]
  );

  useEffect(() => {
    setActiveTaskModal(null);
    setPendingTaskConfirm(null);
  }, [routeSessionId]);

  const handleTaskStart = (taskKey) => {
    tasksService
      .create({ session_id: session?.id, task_key: taskKey })
      .catch((err) => toastError('Failed to start task', err));
  };

  const handleCommandRun = (command) => {
    tasksService
      .create({ session_id: session?.id, command })
      .catch((err) => toastError('Failed to run command', err));
  };

  const handleTaskKill = (taskId) => {
    tasksService.kill(taskId).catch((err) => toastError('Failed to kill task', err));
  };

  const runConfiguredTask = (taskKey, { closeTaskLogModal = false } = {}) => {
    tasksService
      .create({ session_id: session?.id, task_key: taskKey })
      .catch((err) => toastFeathersError('Failed to start task', err));
    if (closeTaskLogModal) setActiveTaskModal(null);
  };

  const handleTaskRetry = (taskId) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (task.task_key) {
      const cmd = configCommands.find((c) => c.label === task.task_key);
      if (cmd?.confirm) {
        setPendingTaskConfirm({
          ...taskConfirmStateFromCommand(cmd, task.task_key),
          closeTaskLogModal: true,
        });
        return;
      }
      runConfiguredTask(task.task_key, { closeTaskLogModal: true });
      return;
    }
    tasksService
      .create({ session_id: session?.id, command: task.command })
      .catch((err) => toastFeathersError('Failed to start task', err));
    setActiveTaskModal(null);
  };

  const handleTaskDelete = (taskId) => {
    tasksService.remove(taskId).catch((err) => toastError('Failed to delete task', err));
  };

  const handleViewTaskLogs = (taskId) => {
    setActiveTaskModal(taskId);
  };

  const selectTask = useCallback(
    (taskId) => {
      if (taskId == null) return;
      setActiveTaskModal(taskId);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('panel', 'tasks');
          return next;
        },
        { replace: true }
      );
      setShowTasks(true);
    },
    [setSearchParams, setShowTasks]
  );

  const confirmPendingTask = () => {
    runConfiguredTask(pendingTaskConfirm.taskKey, {
      closeTaskLogModal: pendingTaskConfirm.closeTaskLogModal,
    });
    setPendingTaskConfirm(null);
  };

  return {
    tasks,
    configCommands,
    activeTaskModal,
    pendingTaskConfirm,
    cancelPendingTask: () => setPendingTaskConfirm(null),
    confirmPendingTask,
    handleTaskStart,
    handleCommandRun,
    handleTaskKill,
    handleTaskRetry,
    handleTaskDelete,
    handleViewTaskLogs,
    closeTaskLog: () => setActiveTaskModal(null),
    selectTask,
  };
}
