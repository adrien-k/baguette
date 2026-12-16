import { useEffect, useMemo, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  agentsService,
  loopsService,
  messagesService,
  queuedMessagesService,
  sessionsService,
} from '../../feathers.js';
import { toastError, toastFeathersError } from '../../utils/toastError.jsx';
import FileAttachmentPicker from '../../components/FileAttachmentPicker.jsx';
import AgentMessageComposer from '../../components/AgentMessageComposer.jsx';
import ComposerScheduleAddon from '../../components/ComposerScheduleAddon.jsx';
import ScheduleMessageModal from '../../components/ScheduleMessageModal.jsx';
import SendRegularlyModal from '../../components/SendRegularlyModal.jsx';
import SessionTodosDrawer from '../../components/chat/SessionTodosDrawer.tsx';
import { CHAT_COLUMN_CLASS } from '../../components/ChatMessagesViewport.jsx';
import { useSessionChatRecipes } from '../../hooks/useSessionChatRecipes.js';
import { useComposerSessionTodos } from '../../hooks/useComposerSessionTodos.js';
import { usePersistentState } from '../../hooks/usePersistentState.js';
import { useAgentConfigs } from '../../hooks/useAgentConfigs.js';
import { useAgentConfigModels } from '../../hooks/useAgentConfigModels.js';
import {
  buildUserMessageContent,
  userMessageJsonFromContent,
} from '../../utils/buildUserMessageContent.js';
import { schedulePayload } from '../../utils/loopSchedule.js';
import { builderMessageCreateFields } from '../../utils/messageCreateFields.js';
import { COMPOSER_STOP_BUTTON_CLASS } from '../../utils/buttonStyles.js';
import { defaultModelForSdk, paramsJsonForModelChange } from '../../utils/models.js';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import ChatQueuePanel from './ChatQueuePanel.jsx';

function composerAutoPushValue(autoPushProp, autoPushDisabled, session) {
  if (autoPushProp != null) return autoPushProp;
  if (autoPushDisabled) return false;
  return !!session?.auto_push;
}

function submitLabelForTurn(isRunning, isProvisioning) {
  if (isRunning || isProvisioning) return 'Queue';
  return 'Send';
}

function scheduleMenuDisabled(isRunning, isProvisioning, canSendDraft, canOpenScheduleMenu) {
  if (isRunning || isProvisioning) return !canSendDraft;
  return !canOpenScheduleMenu;
}

/**
 * Chat composer: input, recipes, attachments, model controls, and send / stop / queue.
 */
export default function ChatComposerBar({
  session,
  activeAgent,
  agents,
  readonly,
  onSelectAgent,
  onShowTasks,
  onModelChange,
  onAutoPushChange,
  onAgentConfigChange,
  autoPushDisabled = false,
  autoPush: autoPushProp,
  cursorModelPrefs,
  onCursorModelPrefChange,
  onOpenAddBuilder,
  addBuilderOpen = false,
  addBuilderSaving = false,
  addBuilderComposerClearNonce = 0,
  isOwner,
  showMessageComposer,
  activeSubagent,
  isRunning,
  isProvisioning,
  agentDisplayName,
  runningAgentCount,
  agentUsageCostLabel,
  activeAgentCostLabel,
}) {
  const persistentState = usePersistentState(
    session?.id ? `session-chat-${session.id}` : undefined
  );
  const [input, setInput] = persistentState.useState('input', '');
  const [queueDrawerExpanded, setQueueDrawerExpanded] = persistentState.useState(
    'queueDrawerExpanded',
    true
  );
  const [todosDrawerExpanded, setTodosDrawerExpanded] = persistentState.useState(
    'todosDrawerExpanded',
    false
  );
  const [files, setFiles] = useState([]);
  const [fileError, setFileError] = useState(null);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState(null);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [showRegularlyModal, setShowRegularlyModal] = useState(false);
  const [creatingLoop, setCreatingLoop] = useState(false);
  const openedAddBuilderFromComposerRef = useRef(false);
  const addBuilderClearNonceAtOpenRef = useRef(0);

  const agentSource = activeAgent ?? session;
  const composerAgentConfigId = useMemo(() => {
    if (!activeAgent) return session?.agent_config_id;
    if (activeAgent.agent_type === 'reviewer') {
      return activeAgent.agent_config_id ?? session?.review_agent_config_id;
    }
    return activeAgent.agent_config_id ?? session?.agent_config_id;
  }, [activeAgent, session?.agent_config_id, session?.review_agent_config_id]);
  const { configOptions: agentConfigOptions, loading: configsLoading } = useAgentConfigs();
  const { models, stale: modelsStale } = useAgentConfigModels(composerAgentConfigId);
  const modelsLoading = modelsStale && !models.length;
  const isReviewerAgent = activeAgent?.agent_type === 'reviewer';
  const chatRecipes = useSessionChatRecipes(session, activeAgent);
  const [composerModel, setComposerModel] = useState(agentSource?.model ?? null);
  const [composerModelParams, setComposerModelParams] = useState(agentSource?.model_params ?? null);

  useEffect(() => {
    setComposerModel(agentSource?.model ?? null);
    setComposerModelParams(agentSource?.model_params ?? null);
  }, [activeAgent?.id, agentSource?.model, agentSource?.model_params]);

  const composerTurnFields = () => {
    const model = isOwner ? composerModel : (agentSource?.model ?? composerModel);
    const modelParams = isOwner
      ? composerModelParams
      : (agentSource?.model_params ?? composerModelParams);
    return builderMessageCreateFields(session, {
      model,
      model_params: modelParams,
      agent: activeAgent,
    });
  };

  const handleComposerModelChange = (modelId, modelParamsJson) => {
    setComposerModel(modelId);
    setComposerModelParams(modelParamsJson ?? null);
    onModelChange?.(modelId, modelParamsJson);
  };

  useEffect(() => {
    if (!isOwner || !session?.id || modelsStale || !models.length) return;
    const current = agentSource?.model;
    if (current && models.some((m) => m.id === current)) return;
    const fallback = defaultModelForSdk(models);
    if (!fallback) return;
    handleComposerModelChange(fallback.id, paramsJsonForModelChange(fallback, cursorModelPrefs));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- default model once the config's list is current
  }, [session?.id, agentSource?.agent_sdk, agentSource?.model, models, modelsStale]);

  const showComposerRecipes =
    !readonly &&
    showMessageComposer &&
    !isProvisioning &&
    session?.pr_status !== 'merged' &&
    chatRecipes.length > 0;
  const handleRecipeSelect = (prompt) => {
    setInput(prompt);
  };
  const canSendDraft = Boolean(
    (input.trim() || files.length) && session?.id && !sending && !addBuilderSaving
  );
  const hasInputMessage = Boolean(input.trim());
  const canOpenScheduleMenu = Boolean(
    hasInputMessage && session?.id && !sending && !addBuilderSaving
  );
  const chatSessionId = session?.id;
  const { todos: composerTodos, loading: composerTodosLoading } = useComposerSessionTodos(
    chatSessionId,
    activeAgent,
    { enabled: chatSessionId != null }
  );
  const sessionTodoCounts = useMemo(() => {
    let open = 0;
    let inProgress = 0;
    let completed = 0;
    for (const row of composerTodos) {
      if (row.status === 'pending') open += 1;
      else if (row.status === 'in_progress') inProgress += 1;
      else if (row.status === 'completed') completed += 1;
    }
    return { open, inProgress, completed };
  }, [composerTodos]);

  const handleStop = async () => {
    if (!session?.id || stopping) return;
    setStopping(true);
    try {
      if (activeAgent?.id) {
        await agentsService.stop({ agent_id: activeAgent.id });
      } else {
        await sessionsService.stop(session.id);
      }
    } catch (err) {
      toastError('Failed to stop agent', err);
    } finally {
      setStopping(false);
    }
  };

  const sendMessage = async (
    messageJson,
    { force = false, model, model_params, agent: agentOverride } = {}
  ) => {
    const targetAgent = agentOverride ?? activeAgent;
    await messagesService.create({
      session_id: session.id,
      type: 'user',
      message_json: messageJson,
      ...builderMessageCreateFields(session, {
        model: isReviewerAgent ? (model ?? composerModel) : model,
        model_params: isReviewerAgent ? (model_params ?? composerModelParams) : model_params,
        agent: targetAgent,
      }),
      ...(force ? { force: true } : {}),
    });
  };

  const buildMessageJsonFromDraft = async (text, filesToSend) => {
    const content = await buildUserMessageContent(text, filesToSend, {
      sessionId: session.id,
    });
    return userMessageJsonFromContent(content);
  };

  const scheduleMessageAt = async (sendAtIso) => {
    if ((!input.trim() && !files.length) || !session?.id || sending || addBuilderSaving) return;
    const text = input.trim();
    setError(null);
    setFileError(null);
    const filesToSend = files;
    setFiles([]);

    setSending(true);
    let messageJson;
    try {
      messageJson = await buildMessageJsonFromDraft(text, filesToSend);
    } catch (err) {
      setFileError(err?.message ?? 'Failed to read attached files');
      setInput(text);
      setFiles(filesToSend);
      setSending(false);
      return;
    }

    try {
      await queuedMessagesService.schedule({
        session_id: session.id,
        message_json: messageJson,
        send_at: sendAtIso,
        ...builderMessageCreateFields(session, {
          model: isOwner ? composerModel : (agentSource?.model ?? composerModel),
          model_params: isOwner
            ? composerModelParams
            : (agentSource?.model_params ?? composerModelParams),
          agent: activeAgent,
        }),
      });
      setInput('');
      persistentState.clear();
      setShowScheduleModal(false);
      toast.success('Message scheduled');
    } catch (err) {
      setInput(text);
      setFiles(filesToSend);
      toastFeathersError('Failed to schedule message', err);
    } finally {
      setSending(false);
    }
  };

  const handleSchedulePreset = (delayMs) => {
    scheduleMessageAt(new Date(Date.now() + delayMs).toISOString());
  };

  const openScheduleModal = () => {
    setShowScheduleModal(true);
  };

  const closeScheduleModal = () => {
    if (sending) return;
    setShowScheduleModal(false);
  };

  const handleScheduleConfirm = (sendAtIso) => {
    const when = new Date(sendAtIso);
    if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
      toast.error('Pick a time in the future');
      return;
    }
    scheduleMessageAt(sendAtIso);
  };

  const openRegularlyModal = () => {
    setShowRegularlyModal(true);
  };

  const closeRegularlyModal = () => {
    if (creatingLoop) return;
    setShowRegularlyModal(false);
  };

  const handleSendRegularly = async ({ name, schedule }) => {
    const prompt = input.trim();
    if (!prompt || !session?.id) return;
    setCreatingLoop(true);
    try {
      const payload = session.is_global
        ? { is_global: true, prompt, name, single_session: true, session_id: session.id }
        : {
            repo_full_name: session.repo_full_name,
            base_branch: session.base_branch,
            prompt,
            name,
            single_session: true,
            session_id: session.id,
            create_new_branch: !!session.create_new_branch,
            auto_push: autoPushDisabled ? false : !!session.auto_push,
          };
      if (session.agent_sdk) payload.agent_sdk = session.agent_sdk;
      if (composerModel) payload.model = composerModel;
      if (composerModelParams) payload.model_params = composerModelParams;
      if (session.plugins?.length) payload.plugins = session.plugins;
      if (session.auto_load_skills?.length) payload.auto_load_skills = session.auto_load_skills;
      await loopsService.create({ ...payload, ...schedulePayload(schedule) });
      setInput('');
      persistentState.clear();
      setShowRegularlyModal(false);
      toast.success('Loop created — this session will run on a schedule');
    } catch (err) {
      toastFeathersError('Failed to create loop', err);
    } finally {
      setCreatingLoop(false);
    }
  };

  const showStartSubagentOption =
    !readonly && showMessageComposer && activeAgent?.agent_type !== 'reviewer';

  const openStartSubagentModal = () => {
    if (!session?.id || !onOpenAddBuilder || addBuilderSaving) return;
    openedAddBuilderFromComposerRef.current = true;
    addBuilderClearNonceAtOpenRef.current = addBuilderComposerClearNonce;
    onOpenAddBuilder({
      prompt: input.trim(),
      files: [...files],
      fromComposer: true,
    });
  };

  useEffect(() => {
    if (addBuilderOpen || addBuilderSaving || !openedAddBuilderFromComposerRef.current) return;
    if (addBuilderComposerClearNonce !== addBuilderClearNonceAtOpenRef.current) return;
    openedAddBuilderFromComposerRef.current = false;
  }, [addBuilderOpen, addBuilderSaving, addBuilderComposerClearNonce]);

  useEffect(() => {
    if (!addBuilderComposerClearNonce) return;
    if (!openedAddBuilderFromComposerRef.current) return;
    setInput('');
    setFiles([]);
    persistentState.clear();
    openedAddBuilderFromComposerRef.current = false;
  }, [addBuilderComposerClearNonce, persistentState, setInput]);

  const handleSend = async (e, { force = false } = {}) => {
    e?.preventDefault();
    if ((!input.trim() && !files.length) || !session?.id || sending || addBuilderSaving) return;
    const text = input.trim();
    setError(null);
    setFileError(null);
    const filesToSend = files;
    setFiles([]);

    setSending(true);
    let content;
    try {
      content = await buildUserMessageContent(text, filesToSend, { sessionId: session.id });
    } catch (err) {
      setFileError(err?.message ?? 'Failed to read attached files');
      setInput(text);
      setFiles(filesToSend);
      setSending(false);
      return;
    }

    const messageJson = userMessageJsonFromContent(content);

    try {
      await sendMessage(messageJson, { ...composerTurnFields(), force });
      persistentState.clear();
    } catch (err) {
      setInput(text);
      setFiles(filesToSend);
      toastFeathersError('Failed to send message', err);
    } finally {
      setSending(false);
    }
  };

  const showInteractiveComposer = !readonly && session && showMessageComposer;
  const showSubagentNotice = !readonly && session && !showMessageComposer && activeSubagent;
  const agentConfigKey =
    agentSource?.agent_config_id != null
      ? String(agentSource.agent_config_id)
      : agentSource?.agent_sdk;
  const agentHeaderEnd = activeAgentCostLabel ? (
    <span className="text-[11px] tabular-nums text-faint">{activeAgentCostLabel}</span>
  ) : null;
  const scheduleSendNow =
    isRunning || isProvisioning ? () => handleSend(undefined, { force: true }) : undefined;

  return (
    <>
      {error && (
        <div className="shrink-0 px-3 py-2 bg-soft-danger border-t border-danger/60 text-danger text-xs">
          {error}
        </div>
      )}

      {showSubagentNotice && (
        <AgentMessageComposer
          value=""
          onChange={() => {}}
          onSubmit={(e) => e.preventDefault()}
          mcpReadOnly
          disabled
          hint="This agent only accepts new messages via MCP. Switch to another agent to chat in Baguette."
          agentName={activeAgent?.name}
          agentType={activeAgent?.agent_type}
          agents={agents}
          selectedAgentId={activeAgent?.id}
          onSelectAgent={onSelectAgent}
          runningAgentCount={runningAgentCount}
          runningTasksCount={session?.running_tasks_count ?? 0}
          onShowTasks={onShowTasks}
          agentOptionCostLabel={agentUsageCostLabel}
          agentHeaderEnd={agentHeaderEnd}
          agentConfigKey={agentConfigKey}
          model={composerModel}
          params={composerModelParams}
          models={models}
          agentConfigOptions={agentConfigOptions}
          configsLoading={configsLoading}
          modelsLoading={modelsLoading}
        />
      )}
      <div
        className={
          showInteractiveComposer ? 'relative z-[2] shrink-0 bg-page pb-3 sm:pb-4 pt-1' : undefined
        }
        hidden={!showInteractiveComposer}
      >
        <div
          className={
            showInteractiveComposer ? `w-full ${CHAT_COLUMN_CLASS} flex flex-col gap-2` : undefined
          }
        >
          <ChatQueuePanel
            visible={showInteractiveComposer}
            session={session}
            activeAgent={activeAgent}
            expanded={queueDrawerExpanded}
            onExpandedChange={setQueueDrawerExpanded}
            sendMessage={sendMessage}
          />
          {showInteractiveComposer && composerTodos.length > 0 && (
            <SessionTodosDrawer
              sessionId={chatSessionId}
              counts={sessionTodoCounts}
              todos={composerTodos}
              loading={composerTodosLoading}
              expanded={todosDrawerExpanded}
              onExpandedChange={setTodosDrawerExpanded}
            />
          )}
          {showInteractiveComposer && (
            <FileAttachmentPicker
              className="w-full"
              files={files}
              onAdd={(picked) => {
                setFileError(null);
                setFiles((prev) => [...prev, ...picked]);
              }}
              onRemove={(i) => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
              error={fileError}
            >
              {({ attachButton }) => (
                <AgentMessageComposer
                  skipColumn
                  formClassName=""
                  value={input}
                  onChange={setInput}
                  onSubmit={handleSend}
                  placeholder={`Message ${agentDisplayName}...`}
                  sending={sending || addBuilderSaving}
                  agentName={activeAgent?.name}
                  agentType={activeAgent?.agent_type}
                  agents={agents}
                  selectedAgentId={activeAgent?.id}
                  onSelectAgent={readonly ? undefined : onSelectAgent}
                  runningAgentCount={runningAgentCount}
                  runningTasksCount={session?.running_tasks_count ?? 0}
                  onShowTasks={onShowTasks}
                  agentOptionCostLabel={agentUsageCostLabel}
                  agentHeaderEnd={agentHeaderEnd}
                  recipes={showComposerRecipes ? chatRecipes : undefined}
                  onRecipeSelect={showComposerRecipes ? handleRecipeSelect : undefined}
                  agentConfigKey={agentConfigKey}
                  model={composerModel}
                  params={composerModelParams}
                  autoPush={composerAutoPushValue(autoPushProp, autoPushDisabled, session)}
                  models={models}
                  cursorModelPrefs={cursorModelPrefs}
                  onCursorModelPrefChange={onCursorModelPrefChange}
                  onModelChange={isOwner ? handleComposerModelChange : undefined}
                  onAutoPushChange={isOwner ? onAutoPushChange : undefined}
                  autoPushDisabled={autoPushDisabled}
                  onAgentConfigChange={readonly || !isOwner ? undefined : onAgentConfigChange}
                  agentConfigOptions={agentConfigOptions}
                  configsLoading={configsLoading}
                  modelsLoading={modelsLoading}
                  showAutoPushParam={!isGlobalSession(session)}
                  textareaId="chat-input"
                  canSend={canSendDraft}
                  submitLabel={submitLabelForTurn(isRunning, isProvisioning)}
                  toolbarExtra={
                    <>
                      {attachButton}
                      {isRunning && (
                        <button
                          type="button"
                          onClick={handleStop}
                          disabled={stopping}
                          title="Stop"
                          aria-label="Stop"
                          className={COMPOSER_STOP_BUTTON_CLASS}
                        >
                          <Square className="w-3.5 h-3.5 fill-current" />
                        </button>
                      )}
                    </>
                  }
                  sendAddon={
                    <ComposerScheduleAddon
                      disabled={scheduleMenuDisabled(
                        isRunning,
                        isProvisioning,
                        canSendDraft,
                        canOpenScheduleMenu
                      )}
                      onSendNow={scheduleSendNow}
                      onPreset={handleSchedulePreset}
                      onCustomSchedule={openScheduleModal}
                      extraItems={
                        <>
                          {showStartSubagentOption ? (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={addBuilderSaving}
                              onClick={openStartSubagentModal}
                              className="w-full text-left px-3 py-2 text-sm text-heading hover:bg-control disabled:opacity-50 disabled:pointer-events-none"
                            >
                              Add builder
                            </button>
                          ) : null}
                          <button
                            type="button"
                            role="menuitem"
                            onClick={openRegularlyModal}
                            className="w-full text-left px-3 py-2 text-sm text-heading hover:bg-control"
                          >
                            Send regularly
                          </button>
                        </>
                      }
                    />
                  }
                />
              )}
            </FileAttachmentPicker>
          )}
        </div>
      </div>
      {showScheduleModal && (
        <ScheduleMessageModal
          onConfirm={handleScheduleConfirm}
          onCancel={closeScheduleModal}
          scheduling={sending}
        />
      )}
      {showRegularlyModal && (
        <SendRegularlyModal
          onConfirm={handleSendRegularly}
          onCancel={closeRegularlyModal}
          saving={creatingLoop}
          defaultName={input.trim().split('\n')[0].slice(0, 60)}
        />
      )}
    </>
  );
}
