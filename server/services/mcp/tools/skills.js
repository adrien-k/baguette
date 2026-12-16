import { z } from 'zod';
import { resolveDataDirRelativePath } from '../../../config.js';
import { listSkillEntries, readSkillByLabel } from '../../skill-resolution.js';
import { fail, ok, mcpReadOnlyBlocked } from '../lib/result.js';

const LIST_DESCRIPTION =
  'List skills available: Settings → Skills (`settings`), repo `.baguette/skills/*.md` (`project`), and Baguette built-ins (`builtin`). Returns id (settings only), label, description, and source. Call ReadSkill with the label to load the content. Skill bodies are not included in the prompt.';

const READ_DESCRIPTION =
  'Load one skill by the exact label from ListSkills. Returns label, description, source, and full content. Use this when a skill description matches the task, then follow that content.';

const UPSERT_DESCRIPTION =
  'Create or update a skill saved on this account (Settings → Skills). ' +
  'Omit skill_id to create: label, description, and content are required, and label must be unique per account. ' +
  'Pass skill_id to update that skill; include only the fields to change. label renames it. ' +
  'Agents discover skills via ListSkills and load them with ReadSkill.';

const DELETE_DESCRIPTION =
  'Delete a skill from this account (Settings → Skills) permanently. Identify it with skill_id or label from ListSkills.';

const SKILL_USER_PARAMS = { provider: 'rest' };

function skillParamsFor(userId) {
  return { ...SKILL_USER_PARAMS, user: { id: userId } };
}

async function skillsForUser(app, userId) {
  const rows = await app.service('skills').find({
    user: { id: userId },
    paginate: false,
  });
  return Array.isArray(rows) ? rows : (rows?.data ?? []);
}

function settingsSkillToApi(skill) {
  return {
    id: skill.id,
    label: skill.label,
    description: skill.description,
    content: skill.content,
    source: 'settings',
  };
}

function sessionPathFromCaller(callerSession) {
  if (!callerSession) return null;
  return (
    callerSession.absolute_session_path ||
    resolveDataDirRelativePath(callerSession.session_path) ||
    null
  );
}

async function findOwnSkill(app, userId, { skillId, label }) {
  if (skillId != null) {
    try {
      return await app.service('skills').get(skillId, skillParamsFor(userId));
    } catch {
      return null;
    }
  }
  const wanted = String(label ?? '').trim();
  if (!wanted) return null;
  const rows = await skillsForUser(app, userId);
  return rows.find((row) => row.label === wanted) ?? null;
}

/** `skill_id` or `label` must identify the target skill. Returns an error message or null. */
function identifierError(params) {
  if (params.skill_id != null) return null;
  if (String(params.label ?? '').trim()) return null;
  return 'Provide skill_id or label to identify the skill';
}

export function createListSkillsTool(ctx) {
  const { app, userId, callerSession } = ctx;
  return {
    name: 'ListSkills',
    description: LIST_DESCRIPTION,
    schema: {},
    handler: async () => {
      const skills = await listSkillEntries(app, userId, { callerSession });
      return ok({ skills });
    },
  };
}

export function createReadSkillTool(ctx) {
  const { app, userId, callerSession } = ctx;
  return {
    name: 'ReadSkill',
    description: READ_DESCRIPTION,
    schema: {
      label: z.string().describe('Exact skill label from ListSkills'),
    },
    handler: async ({ label }) => {
      const wanted = String(label ?? '').trim();
      if (!wanted) return fail('label is required');

      const sessionPath = sessionPathFromCaller(callerSession);
      const skill = await readSkillByLabel(app, userId, { sessionPath, label: wanted });
      if (!skill) return fail(`Skill "${wanted}" was not found`);
      return ok({ skill });
    },
  };
}

export function createUpsertSkillTool(ctx) {
  const { app, userId } = ctx;
  return {
    name: 'UpsertSkill',
    description: UPSERT_DESCRIPTION,
    schema: {
      skill_id: z
        .number()
        .int()
        .optional()
        .describe('Skill id from ListSkills. Omit to create; pass to update that skill'),
      label: z
        .string()
        .optional()
        .describe('Skill label. Required when creating. When skill_id is set, renames the skill'),
      description: z
        .string()
        .optional()
        .describe('When the agent should use this skill. Required when creating'),
      content: z
        .string()
        .optional()
        .describe(
          'Full instructions the agent should follow after loading this skill. Required when creating'
        ),
    },
    handler: async ({ skill_id, label, description, content }) => {
      const blocked = mcpReadOnlyBlocked(ctx);
      if (blocked) return blocked;
      if (skill_id == null) {
        if (typeof label !== 'string' || !label.trim()) return fail('label is required');
        if (typeof description !== 'string') return fail('description is required');
        if (typeof content !== 'string') return fail('content is required');
        try {
          const skill = await app
            .service('skills')
            .create({ label, description, content }, skillParamsFor(userId));
          return ok({ skill: settingsSkillToApi(skill) });
        } catch (err) {
          return fail(err.message);
        }
      }

      const patch = {};
      if (label !== undefined) patch.label = label;
      if (description !== undefined) patch.description = description;
      if (content !== undefined) patch.content = content;
      if (Object.keys(patch).length === 0) {
        return fail('Include at least one of label, description, or content to change');
      }

      try {
        const skill = await findOwnSkill(app, userId, { skillId: skill_id });
        if (!skill) return fail(`Skill was not found (skill_id: ${skill_id})`);
        const updated = await app.service('skills').patch(skill.id, patch, skillParamsFor(userId));
        return ok({ skill: settingsSkillToApi(updated) });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}

export function createDeleteSkillTool(ctx) {
  const { app, userId } = ctx;
  return {
    name: 'DeleteSkill',
    description: DELETE_DESCRIPTION,
    schema: {
      skill_id: z.number().int().optional().describe('Skill id from ListSkills'),
      label: z.string().optional().describe('Label of the skill to delete'),
    },
    handler: async (params) => {
      const blocked = mcpReadOnlyBlocked(ctx);
      if (blocked) return blocked;
      const identifierErr = identifierError(params ?? {});
      if (identifierErr) return fail(identifierErr);

      const { skill_id, label } = params;
      try {
        const skill = await findOwnSkill(app, userId, { skillId: skill_id, label });
        if (!skill) {
          return fail(`Skill was not found (skill_id: ${skill_id ?? '—'}, label: ${label ?? '—'})`);
        }
        await app.service('skills').remove(skill.id, skillParamsFor(userId));
        return ok({ deleted: true, skill_id: skill.id, label: skill.label });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
