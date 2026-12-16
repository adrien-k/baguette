import { useState } from 'react';
import { Play } from 'lucide-react';
import Modal from './Modal.jsx';
import { isSessionVideoMediaType } from '@baguette/shared/session-images.js';

function looksLikeVideoSrc(src) {
  return /\.(mp4|webm|mov)(\?|$)/i.test(src || '');
}

/**
 * Small clickable thumbnail that opens the image or video in a full-page lightbox.
 */
export default function SessionMediaVignette({
  src,
  alt = 'media',
  mediaType,
  className = '',
  sizeClassName = 'h-16 w-16',
}) {
  const [open, setOpen] = useState(false);
  if (!src) return null;

  const isVideo = isSessionVideoMediaType(mediaType) || looksLikeVideoSrc(src);
  const close = () => setOpen(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-block rounded-md border border-strong overflow-hidden hover:border-faint transition-colors cursor-zoom-in bg-inset/30 align-middle ${className}`}
        title={alt}
      >
        {isVideo ? (
          <span className={`relative block ${sizeClassName}`}>
            <video
              src={src}
              muted
              preload="metadata"
              playsInline
              className="h-full w-full object-cover"
            />
            <span className="absolute inset-0 flex items-center justify-center bg-black/35">
              <Play className="h-5 w-5 text-on-solid fill-on-solid" aria-hidden />
              <span className="sr-only">{alt}</span>
            </span>
          </span>
        ) : (
          <img src={src} alt={alt} className={`${sizeClassName} object-cover`} />
        )}
      </button>
      {open ? (
        <Modal
          ariaLabel={alt}
          onClose={close}
          onBackdropClick={close}
          fullScreen
          stageClassName="flex h-full min-h-full items-center justify-center p-4 sm:p-8"
          backdropClassName="bg-black/85"
          panelClassName="relative flex items-center justify-center max-w-full max-h-full bg-transparent shadow-none overflow-visible"
        >
          <button
            type="button"
            onClick={close}
            aria-label="Close preview"
            className="fixed top-4 right-4 text-on-solid/80 hover:text-on-solid text-sm font-mono z-10"
          >
            ✕ close
          </button>
          {isVideo ? (
            <video
              src={src}
              controls
              autoPlay
              playsInline
              className="max-w-full max-h-full"
              onClick={(e) => e.stopPropagation()}
            >
              {alt}
            </video>
          ) : (
            <img
              src={src}
              alt={alt}
              className="max-w-full max-h-full object-contain"
              onClick={(e) => e.stopPropagation()}
            />
          )}
        </Modal>
      ) : null}
    </>
  );
}
