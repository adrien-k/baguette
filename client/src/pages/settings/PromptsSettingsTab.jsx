import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { systemService } from '../../feathers.js';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import { LoadingState } from '../../components/Spinner.jsx';
import MarkdownContent from '../../components/MarkdownContent.jsx';
import { toastError } from '../../utils/toastError.jsx';
import { NEUTRAL_BUTTON_CLASS } from '../../utils/buttonStyles.js';
import { BANNER_DANGER, TEXT_PRIMARY } from '../../utils/ui.js';

function promptSectionDescription(agentLine, filename) {
  const path = `.baguette/agents/${filename}`;
  return (
    <>
      {agentLine} Extend with <code className={`text-xs font-medium ${TEXT_PRIMARY}`}>{path}</code>{' '}
      in your repos.
    </>
  );
}

function PromptPreview({ markdown, loading, error, onRetry }) {
  let body = <MarkdownContent>{markdown}</MarkdownContent>;
  if (loading) {
    body = <LoadingState size="sm" className="py-2" />;
  } else if (error) {
    body = (
      <div role="alert" className={`rounded-md px-3 py-2 text-xs ${BANNER_DANGER}`}>
        <p>Failed to load prompt templates.</p>
        <button type="button" onClick={onRetry} className={`${NEUTRAL_BUTTON_CLASS} mt-2`}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="w-full bg-page border border-line rounded-lg px-3 py-2 min-h-[28rem] max-h-[50vh] overflow-auto cursor-default">
      {body}
    </div>
  );
}

export default function PromptsSettingsTab() {
  const { hash } = useLocation();
  const builderCardRef = useRef(null);
  const subagentCardRef = useRef(null);
  const reviewCardRef = useRef(null);

  const [fullSessionPrompt, setFullSessionPrompt] = useState('');
  const [fullSubagentPrompt, setFullSubagentPrompt] = useState('');
  const [fullReviewPrompt, setFullReviewPrompt] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    const scrollReview = hash === '#settings-prompt-review';
    const scrollBuilder =
      hash === '#settings-prompt-session' || hash === '#settings-prompt-builder';
    const scrollSubagent = hash === '#settings-prompt-subagent';
    if (!scrollReview && !scrollBuilder && !scrollSubagent) return;
    let target = builderCardRef;
    if (scrollReview) target = reviewCardRef;
    else if (scrollSubagent) target = subagentCardRef;
    const timer = window.setTimeout(() => {
      target.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [hash]);

  useEffect(() => {
    const id = requestId.current + 1;
    requestId.current = id;
    setLoading(true);
    setError(null);
    systemService
      .promptTemplates()
      .then((d) => {
        if (requestId.current !== id) return;
        setFullSessionPrompt(d.session || '');
        setFullSubagentPrompt(d.subagent || '');
        setFullReviewPrompt(d.review || '');
        setError(null);
      })
      .catch((err) => {
        if (requestId.current !== id) return;
        setError(err);
        toastError('Failed to load prompt templates', err);
      })
      .finally(() => {
        if (requestId.current !== id) return;
        setLoading(false);
      });
  }, [attempt]);

  const retryLoad = () => setAttempt((n) => n + 1);

  return (
    <div>
      <SettingsTabHeader title="Prompts">
        Read-only view of Baguette&apos;s built-in system prompts.
      </SettingsTabHeader>

      <div className="space-y-4">
        <div ref={builderCardRef} id="settings-prompt-builder" className="scroll-mt-6">
          <SettingsSection
            title="Builder"
            description={promptSectionDescription(
              'Primary (Main) builder and manually added builders in the Agents panel.',
              'builder.md'
            )}
          >
            <PromptPreview
              markdown={fullSessionPrompt}
              loading={loading}
              error={error}
              onRetry={retryLoad}
            />
          </SettingsSection>
        </div>

        <div ref={subagentCardRef} id="settings-prompt-subagent" className="scroll-mt-6">
          <SettingsSection
            title="Subagent"
            description={promptSectionDescription(
              'Agents created via MCP StartSubagent.',
              'subagent.md'
            )}
          >
            <PromptPreview
              markdown={fullSubagentPrompt}
              loading={loading}
              error={error}
              onRetry={retryLoad}
            />
          </SettingsSection>
        </div>

        <div ref={reviewCardRef} id="settings-prompt-review" className="scroll-mt-6">
          <SettingsSection
            title="Review"
            description={promptSectionDescription(
              'Reviewer agent runs started from the session Issues tab.',
              'reviewer.md'
            )}
          >
            <PromptPreview
              markdown={fullReviewPrompt}
              loading={loading}
              error={error}
              onRetry={retryLoad}
            />
          </SettingsSection>
        </div>
      </div>
    </div>
  );
}
