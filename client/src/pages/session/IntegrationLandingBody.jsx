import { Link } from 'react-router-dom';
import { ExternalLink, Settings } from 'lucide-react';
import TelegramIcon from '../../components/svg/TelegramIcon.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';
import { BANNER_WARN, CARD_MUTED_CLASS } from '../../utils/ui.js';

export default function IntegrationLandingBody({ integration }) {
  const { user } = useAuth();
  const title = integration?.name ?? 'Telegram integration';
  const botUsername = integration?.config?.bot_username;
  const isDisabled = integration != null && !integration.enabled;

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-auto bg-page">
      <div className="mx-auto my-auto w-full max-w-lg px-4 py-8">
        <div className={`${CARD_MUTED_CLASS} p-6 sm:p-8 text-center space-y-4`}>
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-soft-accent/30 text-accent">
            <TelegramIcon className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-fg">{title}</h2>
            {botUsername ? (
              <a
                href={`https://t.me/${botUsername}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-mono text-accent hover:underline"
              >
                @{botUsername}
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : null}
          </div>
          <p className="text-sm text-fg-muted leading-relaxed">
            Sessions in this filter are started automatically when you message the Telegram bot in
            its main chat (each message creates a dedicated thread). Make sure your Telegram handle
            is configured in Settings → Integrations.
          </p>
          {isDisabled ? (
            <div className={`${BANNER_WARN} rounded-lg px-3 py-2 text-xs text-warning`}>
              This Telegram bot is currently disabled.{' '}
              {user?.admin ? (
                <Link to="/admin?tab=telegram" className="underline">
                  Enable it in Admin → Telegram
                </Link>
              ) : (
                'Ask an admin to enable it in Admin → Telegram.'
              )}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <Link to="/settings?tab=integrations" className={`${PRIMARY_BUTTON_SIZED} gap-1.5`}>
              <Settings className="w-4 h-4" />
              Telegram settings
            </Link>
            <Link to="/global" className={GHOST_BUTTON_CLASS}>
              Start a Global session
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
