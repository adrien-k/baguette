import { withoutShortId } from './session-row.js';
import fs from 'fs/promises';
import { BadRequest } from 'feathers/errors';

import { loadBaguetteConfig, resolveServicesConfig } from '../baguette-config.js';

import { parseMcpServersMap } from '../mcp-server-config.js';

import { resolveDataDirRelativePath } from '../../config.js';

import { isGlobalSession } from '../../../shared/session-scope.js';

import {
  getPreviewServiceDefinitions,
  getSessionPreviewUrl,
  previewTaskLookupKey,
  resolvePreviewServiceConfig,
} from '../preview-services.js';
import { isPortListening } from '../port-utils.js';

import { parseAutoLoadSkillLabels } from '../skill-resolution.js';

import { getCodeserverUrl } from '../codeserver-handler.js';

export async function previewStatus(service, _data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path) return { services: [] };
  const baguetteConfig = await loadBaguetteConfig(session.session_path);
  const definitions = getPreviewServiceDefinitions(baguetteConfig, session.short_id);
  if (!definitions?.length) return { services: [] };

  const tasksService = service.app.service('tasks');
  const services = [];
  for (const def of definitions) {
    const task = tasksService.findLatestTaskByKey(session.id, def.task_label);
    let status = 'stopped';
    let task_id = null;
    let exit_code = null;
    const ports = {};

    if (task) {
      task_id = task.id;
      if (task.status === 'running' || task.status === 'waiting' || task.status === 'exiting') {
        const exposePort = def.expose ? task.ports[def.expose] : null;
        if (exposePort && (await isPortListening(exposePort))) {
          status = 'ready';
        } else {
          status = 'starting';
        }
        for (const [envVar, port] of Object.entries(task.ports)) {
          ports[envVar] = { port, listening: await isPortListening(port) };
        }
      } else {
        exit_code = task.exit_code;
        // A task we killed (Stop button, idle TTL) is stopped, not crashed, whatever the
        // exit code its child reported on SIGTERM.
        const killed = task.status === 'stopped' || !!task.kill_reason;
        status = !killed && exit_code != null && exit_code !== 0 ? 'crashed' : 'stopped';
      }
    }

    let allowed_ip = null;
    if (session.is_preview_ip_public && (status === 'ready' || status === 'starting') && def.url) {
      const key = service._previewServiceProxyKey(session, def.name, baguetteConfig);
      const proxyState = key ? service.app.get('devProxy')?.states.get(key) : null;
      allowed_ip = proxyState?.starterIp ?? null;
    }

    services.push({
      name: def.name,
      display_name: def.display_name,
      description: def.description ?? null,
      url: def.url,
      deep_link_url: def.deep_link_url,
      expose: def.expose,
      task_key: def.task_key,
      task_label: def.task_label,
      task_id,
      status,
      exit_code,
      ports,
      allowed_ip,
    });
  }
  return { services };
}

export function _previewServiceProxyKey(service, session, serviceName, baguetteConfig) {
  const definitions = getPreviewServiceDefinitions(baguetteConfig, session.short_id);
  const def = definitions?.find((d) => d.name === serviceName);
  if (!def?.url) return null;
  try {
    return new URL(def.url).hostname;
  } catch {
    return null;
  }
}

export function _attachPreviewServiceToDevProxy(
  service,
  session,
  serviceName,
  baguetteConfig,
  task,
  params
) {
  const key = service._previewServiceProxyKey(session, serviceName, baguetteConfig);
  const serviceConfig = resolvePreviewServiceConfig(baguetteConfig, serviceName);
  if (!key || !serviceConfig?.expose) return;
  const devProxy = service.app.get('devProxy');
  devProxy?.attachWebserverTask(key, task, serviceConfig.expose, {
    starterIp: params.clientIp ?? null,
  });
}

export async function startPreviewService(service, data, params) {
  const session = params.resolvedSession;
  if (!session?.session_path) throw new BadRequest('Session has no worktree');
  const baguetteConfig = await loadBaguetteConfig(session.session_path);
  const services = resolveServicesConfig(baguetteConfig);
  if (!services?.length) {
    throw new BadRequest('No preview services are configured for this session');
  }
  let serviceName = data?.service;
  if (!serviceName) {
    if (services.length === 1) serviceName = services[0].name;
    else
      throw new BadRequest(
        'Preview service name is required when multiple services are configured'
      );
  }
  const serviceConfig = resolvePreviewServiceConfig(baguetteConfig, serviceName);
  if (!serviceConfig) {
    throw new BadRequest(`No preview service "${serviceName}" configured`);
  }

  const lookupKey = previewTaskLookupKey(serviceConfig);
  const tasksService = service.app.service('tasks');
  // Start clears then starts, like the preview page's Retry button: stop whatever task is
  // running for this service and boot a fresh one (attaching it below drops the old proxy
  // state and its logs).
  const running = tasksService._findRunningTask(session.id, lookupKey);
  if (running) await running.kill();

  const created = await tasksService.create(
    {
      session_id: session.id,
      task_key: serviceConfig.taskKey,
      // Marked 'preview' so stop-turn never kills the devproxy-attached server.
      origin: 'preview',
    },
    // Internal call: omit `provider` so `only()` does not strip fields.
    { user: params.user, clientIp: params.clientIp }
  );
  const task = tasksService.getTask(created.id);
  if (task) {
    service._attachPreviewServiceToDevProxy(session, serviceName, baguetteConfig, task, params);
  }
  return created;
}

export async function withHasWebserver(session, { forExternalClient = false } = {}) {
  if (!session) return session;
  const resolvedPath = resolveDataDirRelativePath(session.session_path);
  const absoluteSessionPath = resolvedPath
    ? await fs.realpath(resolvedPath).catch(() => resolvedPath)
    : resolvedPath;
  const loadedConfig = session.session_path ? await loadBaguetteConfig(session.session_path) : null;
  const config = loadedConfig?.error ? null : loadedConfig;
  const previewServices =
    config && session.short_id ? getPreviewServiceDefinitions(config, session.short_id) : null;
  const hasPreview = (previewServices?.length ?? 0) > 0;
  const shaped = {
    ...session,
    absolute_session_path: absoluteSessionPath ?? null,
    preview_url: hasPreview ? getSessionPreviewUrl(session, config) : null,
    preview_services: previewServices,
    is_preview_public: hasPreview ? !!session.is_preview_public : false,
    is_preview_ip_public: hasPreview ? !!session.is_preview_ip_public : false,
    is_preview_users_public: hasPreview ? (session.is_preview_users_public ?? true) : false,
    is_global: Boolean(session.is_global),
    mcp_servers: parseMcpServersMap(session.mcp_servers),
    is_shared: Boolean(session.is_shared),
    auto_load_skills: parseAutoLoadSkillLabels(session.auto_load_skills),
    codeserver_url:
      absoluteSessionPath && !isGlobalSession(session)
        ? getCodeserverUrl(absoluteSessionPath)
        : null,
  };
  return forExternalClient ? withoutShortId(shaped) : shaped;
}

export async function addHasWebserver(context) {
  const result = context.result;
  if (!result) return context;
  const forExternalClient = !!context.params?.provider;
  const shape = (session) => withHasWebserver(session, { forExternalClient });
  if (Array.isArray(result?.data)) {
    context.result = { ...result, data: await Promise.all(result.data.map(shape)) };
  } else if (Array.isArray(result)) {
    context.result = await Promise.all(result.map(shape));
  } else {
    context.result = await shape(result);
  }
  return context;
}
