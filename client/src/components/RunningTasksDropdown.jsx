import { useState, useMemo } from 'react';
import { Square, Terminal } from 'lucide-react';
import { tasksService } from '../feathers.js';
import { toastError } from '../utils/toastError.jsx';
import { useGetTasks } from '../hooks/useGetTasks.js';
import { useSessionsContext } from '../context/SessionsContext.jsx';
import TaskLogModal from './TaskLogModal.jsx';
import TaskDockerIcon from './TaskDockerIcon.jsx';
import { repoDisplayName } from '../utils/repoDisplayName.js';
import AnchoredMenu from './AnchoredMenu.jsx';
import { DROPDOWN_PANEL_CLASS } from '../utils/ui.js';

function keyEventFromNestedControl(event) {
  const target = event.target;
  if (!target || typeof target.closest !== 'function') return false;
  const control = target.closest('button, a, input, textarea, select');
  return Boolean(control) && control !== event.currentTarget;
}

export default function RunningTasksDropdown() {
  const { tasks: runningTasks } = useGetTasks({ status: 'running' });
  const { sessions } = useSessionsContext();
  const [open, setOpen] = useState(false);
  const [modalTaskId, setModalTaskId] = useState(null);

  const sessionById = useMemo(() => {
    const m = new Map();
    (sessions || []).forEach((s) => m.set(s.id, s));
    return m;
  }, [sessions]);

  const tasksByRepo = useMemo(() => {
    const groups = new Map();
    for (const task of runningTasks) {
      const session = sessionById.get(task.session_id);
      const repoKey = session?.repo_full_name ?? `__session_${task.session_id}`;
      if (!groups.has(repoKey)) {
        groups.set(repoKey, { repoFullName: session?.repo_full_name ?? null, tasks: [] });
      }
      groups.get(repoKey).tasks.push(task);
    }
    return [...groups.entries()]
      .sort(([, a], [, b]) => {
        const nameA = a.repoFullName ? repoDisplayName(a.repoFullName) : 'Unknown repo';
        const nameB = b.repoFullName ? repoDisplayName(b.repoFullName) : 'Unknown repo';
        return nameA.localeCompare(nameB);
      })
      .map(([key, group]) => ({ key, ...group }));
  }, [runningTasks, sessionById]);

  const handleKill = async (taskId) => {
    try {
      await tasksService.kill(taskId);
    } catch (err) {
      toastError('Failed to stop task', err);
    }
  };

  const handleKillFromDropdown = (e, taskId) => {
    e.stopPropagation();
    handleKill(taskId);
  };

  const openModal = (taskId) => {
    setModalTaskId(taskId);
    setOpen(false);
  };

  const closeModal = () => {
    setModalTaskId(null);
  };

  const modalTask = runningTasks.find((t) => t.id === modalTaskId);

  if (runningTasks.length === 0 && modalTaskId == null) return null;

  return (
    <>
      {runningTasks.length > 0 && (
        <AnchoredMenu
          open={open}
          onOpenChange={setOpen}
          placement="bottom-end"
          className={`w-[min(20rem,calc(100vw-2rem))] ${DROPDOWN_PANEL_CLASS} overflow-hidden`}
          reference={({ ref, referenceProps }) => (
            <button
              type="button"
              ref={ref}
              {...referenceProps}
              onClick={(e) => {
                referenceProps.onClick?.(e);
                setOpen((v) => !v);
              }}
              className="flex cursor-pointer items-center gap-1.5 text-xs text-faint hover:text-secondary tabular-nums transition-colors shrink-0"
              title={`${runningTasks.length} running task${runningTasks.length !== 1 ? 's' : ''}`}
            >
              <span className="w-2 h-2 rounded-full bg-ok animate-pulse shrink-0" aria-hidden />
              <span className="sm:hidden">{runningTasks.length}</span>
              <span className="hidden sm:inline whitespace-nowrap">
                {runningTasks.length} {runningTasks.length === 1 ? 'task' : 'tasks'}
              </span>
            </button>
          )}
        >
          <div className="px-3 py-2 border-b border-line flex items-center gap-2">
            <Terminal className="w-3.5 h-3.5 text-faint" />
            <span className="text-xs font-medium text-fg-muted">Running Tasks</span>
          </div>
          <div className="max-h-64 overflow-auto">
            {tasksByRepo.map(({ key, repoFullName, tasks }) => (
              <div key={key}>
                <div className="px-3 py-1.5 text-[10px] font-medium text-faint uppercase tracking-wider bg-nav border-b border-line sticky top-0">
                  {repoFullName ? repoDisplayName(repoFullName) : 'Unknown repo'}
                </div>
                {tasks.map((task) => {
                  const session = sessionById.get(task.session_id);
                  return (
                    <div
                      key={task.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => openModal(task.id)}
                      onKeyDown={(event) => {
                        if (keyEventFromNestedControl(event)) return;
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        openModal(task.id);
                      }}
                      className="px-3 py-2.5 border-b border-line last:border-b-0 cursor-pointer hover:bg-control/60 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1 overflow-hidden">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <TaskDockerIcon task={task} className="w-3 h-3" />
                            {task.id != null ? (
                              <span className="text-faint font-mono text-[11px] shrink-0">
                                #{task.id}
                              </span>
                            ) : null}
                            <code className="text-xs text-heading truncate block min-w-0">
                              {task.label || task.command}
                            </code>
                          </div>
                          {session && (
                            <span className="text-[11px] text-faint truncate block mt-0.5">
                              {session.label || `Session #${session.id}`}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label="Stop task"
                          onClick={(e) => handleKillFromDropdown(e, task.id)}
                          className="text-danger hover:text-danger opacity-60 hover:opacity-100 transition-all shrink-0"
                          title="Stop"
                        >
                          <Square className="w-3.5 h-3.5 fill-current" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </AnchoredMenu>
      )}

      {modalTaskId != null && modalTask && (
        <TaskLogModal
          task={modalTask}
          session={(() => {
            const s = sessionById.get(modalTask.session_id);
            return s
              ? {
                  id: s.id,
                  label: s.label,
                  repo_full_name: s.repo_full_name,
                }
              : null;
          })()}
          onKill={(id) => {
            handleKill(id);
            closeModal();
          }}
          onClose={closeModal}
        />
      )}
    </>
  );
}
