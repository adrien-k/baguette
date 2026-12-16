import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { sessionsService } from '../feathers.js';
import { toastError } from '../utils/toastError.jsx';
import Modal, { ModalTitle } from './Modal.jsx';
import YamlCodeBlock from './YamlCodeBlock.jsx';

function baguetteConfigBody(loading, missing, yaml) {
  if (loading) return <p className="text-sm text-faint">Loading config…</p>;
  if (missing) {
    return (
      <p className="text-sm text-faint">
        No <code className="text-secondary">.baguette.yaml</code> in this repository yet.
      </p>
    );
  }
  if (yaml) {
    return (
      <YamlCodeBlock
        source={yaml}
        className="bg-page/60 border border-line rounded-md p-3 max-h-[min(70vh,48rem)] overflow-y-auto"
      />
    );
  }
  return <p className="text-sm text-faint">Config unavailable.</p>;
}

export default function BaguetteConfigModal({ sessionId, onClose }) {
  const [yaml, setYaml] = useState(null);
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    setLoading(true);
    setYaml(null);
    setMissing(false);
    sessionsService
      .baguetteYaml(sessionId)
      .then((data) => {
        if (cancelled) return;
        setYaml(data.yaml ?? null);
        setMissing(!!data.missing);
      })
      .catch((err) => {
        if (!cancelled) {
          setYaml(null);
          setMissing(false);
          toastError('Failed to load baguette config', err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  if (!sessionId) return null;

  return (
    <Modal
      fullScreen
      onClose={onClose}
      onBackdropClick={onClose}
      panelClassName="bg-nav sm:border sm:border-strong sm:rounded-xl shadow-2xl w-full h-full sm:w-[min(960px,92vw)] sm:max-h-[88vh] sm:h-auto flex flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-line shrink-0">
        <ModalTitle className="text-sm font-semibold text-heading">Baguette config</ModalTitle>
        <button
          type="button"
          onClick={onClose}
          className="text-faint hover:text-secondary p-1 -m-1"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-4 sm:p-5">
        {baguetteConfigBody(loading, missing, yaml)}
      </div>
    </Modal>
  );
}
