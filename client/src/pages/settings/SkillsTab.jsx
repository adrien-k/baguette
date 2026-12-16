import { useState, useEffect, useCallback, useId } from 'react';
import toast from 'react-hot-toast';
import { Eye } from 'lucide-react';
import { toastError } from '../../utils/toastError.jsx';
import { skillsService, usersService } from '../../feathers.js';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import Field from '../../components/Field.jsx';
import TextInput from '../../components/TextInput.jsx';
import Modal, { ModalActions, ModalHeader } from '../../components/Modal.jsx';
import { ConfigList, ConfigListEmpty, ConfigListItem } from '../../components/ConfigList.jsx';
import {
  ConfigActionButton,
  ConfigAddButton,
  ConfigEditButton,
  ConfigRemoveButton,
} from '../../components/ConfigActionButtons.jsx';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';
import ConfirmModal from '../../components/ConfirmModal.jsx';
import { INPUT_CLASS, TEXT_MUTED, TEXT_PRIMARY } from '../../utils/ui.js';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import Toggle from '../../components/Toggle.jsx';

function asList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

function SkillDefaultRow({ skill, preloadByDefault, disabled, onDefaultChange, actions = null }) {
  return (
    <ConfigListItem
      leading={
        <Toggle
          checked={preloadByDefault}
          disabled={disabled}
          onChange={(next) => onDefaultChange(skill.label, next)}
          title={
            preloadByDefault ? 'Preload by default on new sessions' : 'Enable preload by default'
          }
          aria-label={`Preload by default: ${skill.label}`}
        />
      }
      actions={actions}
    >
      <div className="text-sm text-fg font-medium">{skill.label}</div>
      <p className="text-xs text-faint mt-0.5">{skill.description}</p>
    </ConfigListItem>
  );
}

function SkillFormModal({ skill, onClose, onSaved }) {
  const labelId = useId();
  const descriptionId = useId();
  const contentId = useId();
  const isEdit = Boolean(skill?.id);
  const [label, setLabel] = useState(skill?.label ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [content, setContent] = useState(skill?.content ?? '');
  const [saving, setSaving] = useState(false);

  const canSave = Boolean(label.trim() && description.trim() && content.trim()) && !saving;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSave) return;
    const payload = {
      label: label.trim(),
      description: description.trim(),
      content: content.trim(),
    };
    setSaving(true);
    try {
      if (isEdit) {
        await skillsService.patch(skill.id, payload);
        toast.success('Saved skill');
      } else {
        await skillsService.create(payload);
        toast.success('Created skill');
      }
      onSaved();
      onClose();
    } catch (err) {
      toastError(isEdit ? 'Failed to save skill' : 'Failed to create skill', err);
    } finally {
      setSaving(false);
    }
  };

  let submitLabel = 'Create';
  if (saving) submitLabel = 'Saving…';
  else if (isEdit) submitLabel = 'Save';

  return (
    <Modal maxWidth="max-w-lg" padding="p-5">
      <ModalHeader
        title={isEdit ? 'Edit skill' : 'Add skill'}
        onClose={onClose}
        disabled={saving}
      />
      <form onSubmit={handleSubmit} className="space-y-3">
        <Field label="Label" htmlFor={labelId} className="mb-0">
          <TextInput
            id={labelId}
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Review checklist"
            autoFocus
          />
        </Field>
        <Field label="Description" htmlFor={descriptionId} className="mb-0">
          <TextInput
            id={descriptionId}
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="When to use this skill"
          />
        </Field>
        <Field label="Content" htmlFor={contentId} className="mb-0">
          <textarea
            id={contentId}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Instructions the agent should follow after it loads this skill."
            className={`${INPUT_CLASS} min-h-[160px] font-mono text-xs`}
          />
        </Field>
        <ModalActions className="flex justify-end gap-2 mt-6">
          <button type="button" onClick={onClose} disabled={saving} className={GHOST_BUTTON_CLASS}>
            Cancel
          </button>
          <button type="submit" disabled={!canSave} className={PRIMARY_BUTTON_SIZED}>
            {submitLabel}
          </button>
        </ModalActions>
      </form>
    </Modal>
  );
}

export function SkillsTab() {
  const { currentUser, updateCurrentUser } = useCurrentUser();
  const [skills, setSkills] = useState([]);
  const [builtinSkills, setBuiltinSkills] = useState([]);
  const [defaultBusyLabel, setDefaultBusyLabel] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [removingId, setRemovingId] = useState(null);
  const [viewingBuiltin, setViewingBuiltin] = useState(null);
  const [viewingBuiltinLoading, setViewingBuiltinLoading] = useState(null);

  const defaultAutoLoadSkills = Array.isArray(currentUser?.default_auto_load_skills)
    ? currentUser.default_auto_load_skills
    : [];

  const load = useCallback(() => {
    skillsService
      .find()
      .then((data) => setSkills(asList(data)))
      .catch((err) => toastError('Failed to load skills', err));
    skillsService
      .listCatalog({})
      .then((res) => {
        const rows = res?.skills ?? [];
        setBuiltinSkills(rows.filter((s) => s.source === 'builtin'));
      })
      .catch(() => setBuiltinSkills([]));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const setSkillDefaultPreload = async (skillLabel, enabled) => {
    if (!currentUser?.id) return;
    const trimmed = String(skillLabel ?? '').trim();
    if (!trimmed) return;
    const next = enabled
      ? [...new Set([...defaultAutoLoadSkills, trimmed])]
      : defaultAutoLoadSkills.filter((l) => l !== trimmed);
    setDefaultBusyLabel(trimmed);
    try {
      const updated = await usersService.patch(currentUser.id, {
        default_auto_load_skills: next,
      });
      updateCurrentUser(updated);
    } catch (err) {
      toastError('Failed to update default skills', err);
    } finally {
      setDefaultBusyLabel(null);
    }
  };

  const openCreate = () => {
    setEditingSkill(null);
    setModalOpen(true);
  };

  const openEdit = (skill) => {
    setEditingSkill(skill);
    setModalOpen(true);
  };

  const handleViewBuiltin = async (skill) => {
    setViewingBuiltinLoading(skill.label);
    try {
      const row = await skillsService.readByLabel({ label: skill.label });
      setViewingBuiltin(row);
    } catch (err) {
      toastError('Failed to load skill', err);
    } finally {
      setViewingBuiltinLoading(null);
    }
  };

  const handleRemoveConfirm = async () => {
    if (!confirmRemove) return;
    const skill = confirmRemove;
    setRemovingId(skill.id);
    try {
      await skillsService.remove(skill.id);
      if (currentUser?.id && defaultAutoLoadSkills.includes(skill.label)) {
        const next = defaultAutoLoadSkills.filter((l) => l !== skill.label);
        const updated = await usersService.patch(currentUser.id, {
          default_auto_load_skills: next,
        });
        updateCurrentUser(updated);
      }
      setConfirmRemove(null);
      load();
    } catch (err) {
      toastError('Failed to delete skill', err);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div>
      <SettingsTabHeader title="Skills">
        Skills belong to your account; other users cannot see them. Agents can list your skills and
        load the content when its description matches the task. Use the toggle on each skill to
        preload it by default on new sessions and loops.
      </SettingsTabHeader>

      <div className="space-y-6">
        <SettingsSection
          title="Your skills"
          headerAside={<ConfigAddButton onClick={openCreate}>Add skill</ConfigAddButton>}
        >
          {skills.length === 0 ? (
            <ConfigListEmpty>No skills yet.</ConfigListEmpty>
          ) : (
            <ConfigList>
              {skills.map((skill) => (
                <SkillDefaultRow
                  key={skill.id}
                  skill={skill}
                  preloadByDefault={defaultAutoLoadSkills.includes(skill.label)}
                  disabled={defaultBusyLabel === skill.label}
                  onDefaultChange={setSkillDefaultPreload}
                  actions={
                    <>
                      <ConfigEditButton onClick={() => openEdit(skill)} />
                      <ConfigRemoveButton
                        disabled={removingId !== null}
                        onClick={() => setConfirmRemove(skill)}
                      />
                    </>
                  }
                />
              ))}
            </ConfigList>
          )}
        </SettingsSection>

        <SettingsSection title="Built-in skills">
          {builtinSkills.length === 0 ? (
            <ConfigListEmpty>No built-in skills.</ConfigListEmpty>
          ) : (
            <ConfigList>
              {builtinSkills.map((skill) => (
                <SkillDefaultRow
                  key={skill.label}
                  skill={skill}
                  preloadByDefault={defaultAutoLoadSkills.includes(skill.label)}
                  disabled={defaultBusyLabel === skill.label}
                  onDefaultChange={setSkillDefaultPreload}
                  actions={
                    <ConfigActionButton
                      icon={Eye}
                      onClick={() => handleViewBuiltin(skill)}
                      disabled={viewingBuiltinLoading === skill.label}
                    >
                      {viewingBuiltinLoading === skill.label ? 'Loading…' : 'View'}
                    </ConfigActionButton>
                  }
                />
              ))}
            </ConfigList>
          )}
        </SettingsSection>
      </div>

      {modalOpen ? (
        <SkillFormModal
          skill={editingSkill}
          onClose={() => {
            setModalOpen(false);
            setEditingSkill(null);
          }}
          onSaved={load}
        />
      ) : null}

      {confirmRemove ? (
        <ConfirmModal
          title="Remove skill?"
          confirmLabel={removingId !== null ? 'Removing…' : 'Remove'}
          variant="danger"
          loading={removingId !== null}
          onConfirm={() => void handleRemoveConfirm()}
          onCancel={() => setConfirmRemove(null)}
        >
          <p className={`${TEXT_MUTED} text-sm mb-4`}>
            Remove <strong className={TEXT_PRIMARY}>{confirmRemove.label}</strong>? Agents will no
            longer be able to load this skill.
          </p>
        </ConfirmModal>
      ) : null}

      {viewingBuiltin ? (
        <Modal maxWidth="max-w-2xl" padding="p-5">
          <ModalHeader title={viewingBuiltin.label} onClose={() => setViewingBuiltin(null)} />
          {viewingBuiltin.description ? (
            <p className={`${TEXT_MUTED} text-sm mb-3`}>{viewingBuiltin.description}</p>
          ) : null}
          <pre className="max-h-[min(60vh,28rem)] overflow-auto rounded-lg border border-line bg-muted/40 p-3 text-xs font-mono text-fg whitespace-pre-wrap">
            {viewingBuiltin.content}
          </pre>
          <ModalActions className="flex justify-end mt-4">
            <button
              type="button"
              onClick={() => setViewingBuiltin(null)}
              className={GHOST_BUTTON_CLASS}
            >
              Close
            </button>
          </ModalActions>
        </Modal>
      ) : null}
    </div>
  );
}
