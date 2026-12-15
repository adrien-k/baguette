import SlackIcon from './svg/SlackIcon.jsx';
import TelegramIcon from './svg/TelegramIcon.jsx';

/** Icon for an integration (`slack` or `telegram`, defaulting to Telegram). */
export default function IntegrationIcon({ type, className }) {
  if (type === 'slack') return <SlackIcon className={className} />;
  return <TelegramIcon className={className} />;
}
