import CursorModelPreferencesSection from '../../components/CursorModelPreferencesSection.jsx';
import AgentConfigsList from './AgentConfigsList.jsx';
import AgentDefaultsSection from './AgentDefaultsSection.jsx';
import AgentPresetModelsSection from './AgentPresetModelsSection.jsx';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';

export default function AgentSettingsTab({ settings, onSave }) {
  return (
    <div>
      <SettingsTabHeader title="Agent">
        Named Claude, Cursor, and Pi configurations plus default model parameters (account-wide).
        System prompts live under Prompts.
      </SettingsTabHeader>

      <div className="space-y-6">
        <AgentConfigsList
          sectionTitle="Agent configurations"
          sectionDescription="API keys and gateway URLs for Claude, Cursor, and Pi. Each configuration can be selected when starting a session."
        />

        <AgentDefaultsSection settings={settings} onSave={onSave} />

        <AgentPresetModelsSection />

        <SettingsSection
          title="Default model parameters"
          description="Account-wide defaults for effort, context, fast mode, reasoning, and related chips when you pick a Claude, Cursor, or Pi model in the dashboard, builder, or MCP. If a model does not offer an exact match, Baguette picks the closest option."
        >
          <CursorModelPreferencesSection />
        </SettingsSection>
      </div>
    </div>
  );
}
