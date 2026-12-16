import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import AnchoredMenu from '../AnchoredMenu.jsx';
import { DROPDOWN_PANEL_CLASS } from '../../utils/ui.js';

const TAB_BUTTON_BASE =
  'flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors';
const TAB_BUTTON_ACTIVE = 'bg-control-hover text-fg';
const TAB_BUTTON_IDLE = 'text-faint hover:text-heading hover:bg-inset';

function findTab(groups, id) {
  for (const group of groups) {
    const tab = group.tabs.find((item) => item.id === id);
    if (tab) return tab;
  }
  return groups[0]?.tabs[0] ?? null;
}

function TabButton({ tab, active, onSelect, className = '' }) {
  const Icon = tab.icon;
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={() => onSelect(tab.id)}
      className={`${TAB_BUTTON_BASE} ${active ? TAB_BUTTON_ACTIVE : TAB_BUTTON_IDLE} ${className}`}
    >
      {Icon ? (
        <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-accent' : 'text-faint'}`} />
      ) : null}
      {tab.label}
    </button>
  );
}

function MobileSectionPicker({ title, groups, activeTab, onTabChange }) {
  const [open, setOpen] = useState(false);
  const active = findTab(groups, activeTab);
  const ActiveIcon = active?.icon;

  return (
    <div className="sm:hidden">
      <AnchoredMenu
        open={open}
        onOpenChange={setOpen}
        placement="bottom-start"
        matchReferenceWidth
        className={`max-h-[min(24rem,70vh)] overflow-y-auto py-1 ${DROPDOWN_PANEL_CLASS}`}
        reference={({ ref, referenceProps }) => (
          <button
            type="button"
            ref={ref}
            {...referenceProps}
            onClick={(event) => {
              referenceProps.onClick?.(event);
              setOpen((value) => !value);
            }}
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-label={`${title} section`}
            className="flex w-full items-center gap-2.5 rounded-lg border border-strong bg-control px-3 py-2.5 text-sm font-medium text-fg"
          >
            {ActiveIcon ? <ActiveIcon className="w-4 h-4 shrink-0 text-accent" /> : null}
            <span className="min-w-0 flex-1 truncate text-left">{active?.label ?? 'Section'}</span>
            <ChevronDown
              className={`w-4 h-4 shrink-0 text-faint transition-transform ${open ? 'rotate-180' : ''}`}
              aria-hidden
            />
          </button>
        )}
      >
        <div role="listbox" aria-label={`${title} sections`}>
          {groups.map((group, index) => (
            <div key={group.heading ?? index} className="py-1">
              {group.heading ? (
                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-faint">
                  {group.heading}
                </div>
              ) : null}
              {group.tabs.map((tab) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onTabChange(tab.id);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm font-medium ${
                      selected ? 'bg-control-hover text-fg' : 'text-secondary hover:bg-inset'
                    }`}
                  >
                    {Icon ? (
                      <Icon
                        className={`w-4 h-4 shrink-0 ${selected ? 'text-accent' : 'text-faint'}`}
                      />
                    ) : null}
                    {tab.label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </AnchoredMenu>
    </div>
  );
}

export default function SettingsShell({
  title,
  scopeLabel,
  groups,
  activeTab,
  onTabChange,
  children,
}) {
  return (
    <div className="max-w-6xl mx-auto px-4 py-6 sm:py-8">
      <div className="flex items-center gap-3 mb-4 sm:mb-6">
        <h1 className="text-xl sm:text-2xl font-bold text-fg">{title}</h1>
        {scopeLabel ? (
          <span className="inline-flex items-center rounded-full border border-line bg-inset/50 px-2 py-0.5 text-xs font-medium text-secondary">
            {scopeLabel}
          </span>
        ) : null}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-start gap-4 sm:gap-6">
        <MobileSectionPicker
          title={title}
          groups={groups}
          activeTab={activeTab}
          onTabChange={onTabChange}
        />

        <nav
          className="hidden sm:flex sm:w-52 shrink-0 flex-col gap-4"
          aria-label={`${title} sections`}
        >
          {groups.map((group, index) => (
            <div key={group.heading ?? index} className="flex flex-col gap-1">
              {group.heading ? (
                <h2 className="px-3 text-[10px] font-semibold uppercase tracking-wide text-faint">
                  {group.heading}
                </h2>
              ) : null}
              {group.tabs.map((tab) => (
                <TabButton
                  key={tab.id}
                  tab={tab}
                  active={activeTab === tab.id}
                  onSelect={onTabChange}
                />
              ))}
            </div>
          ))}
        </nav>

        <div className="flex-1 min-w-0">{children}</div>
      </div>
    </div>
  );
}
