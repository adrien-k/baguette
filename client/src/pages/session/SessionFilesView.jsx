import { useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '../../components/Spinner.jsx';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Download, File as FileIcon, MessageSquare, Trash2, Upload } from 'lucide-react';
import { messagesService, sessionFilesService, sessionImagesService } from '../../feathers.js';
import { useGetSessionFiles } from '../../hooks/useGetSessionFiles.js';
import { useSessionImages } from '../../hooks/useSessionImages.js';
import { sessionFileKeys, sessionImageKeys } from '../../queries/keys.js';
import SessionMediaVignette from '../../components/SessionMediaVignette.jsx';
import { localSessionImageUrl } from '@baguette/shared/session-images.js';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import { isSessionOwner } from '@baguette/shared/session-sharing.js';
import {
  MAX_SESSION_FILE_BYTES,
  SESSION_FILE_SOURCES,
  formatSessionFileSize,
  sessionFileDownloadPath,
} from '@baguette/shared/session-files.js';
import { toastError } from '../../utils/toastError.jsx';
import { uploadSessionFile } from '../../utils/uploadSessionFile.js';

const SECTION_HEADING_CLASS = 'text-xs font-medium text-faint uppercase tracking-wide';

function FileRow({ file, canDelete, deleting, onDelete, onOpenOriginMessage }) {
  const downloadHref = file.download_url || sessionFileDownloadPath(file.id);

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <FileIcon className="h-4 w-4 shrink-0 text-faint" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="truncate font-mono text-xs font-medium text-heading">
              {file.filename}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-faint">
              {formatSessionFileSize(file.size_bytes)}
            </span>
          </div>
          {file.description ? (
            <p className="mt-0.5 truncate text-xs text-fg-muted">{file.description}</p>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {file.origin_message_id != null && onOpenOriginMessage && (
          <button
            type="button"
            onClick={() => onOpenOriginMessage(file.origin_message_id)}
            className="inline-flex items-center gap-1.5 rounded-md border border-strong bg-control px-2.5 py-1 text-xs font-medium text-secondary hover:bg-control-hover hover:text-heading transition-colors"
            title="Open the message this file was attached to"
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden />
            From message
          </button>
        )}
        <a
          href={downloadHref}
          download={file.filename}
          className="inline-flex items-center gap-1.5 rounded-md border border-strong bg-control px-2.5 py-1 text-xs font-medium text-secondary hover:bg-control-hover hover:text-heading transition-colors"
          title={`Download ${file.filename}`}
        >
          <Download className="h-3.5 w-3.5" aria-hidden />
          Download
        </a>
        {canDelete && (
          <button
            type="button"
            disabled={deleting}
            onClick={() => onDelete(file)}
            className="inline-flex items-center justify-center rounded-md p-1.5 text-faint hover:bg-control-hover hover:text-danger transition-colors disabled:opacity-40"
            title={`Delete ${file.filename}`}
            aria-label={`Delete ${file.filename}`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

function ImageCard({ image, canDelete, deleting, onDelete }) {
  const src = localSessionImageUrl(image);
  const alt = image.alt_text || 'session media';
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-2">
      <SessionMediaVignette
        src={src}
        alt={alt}
        mediaType={image.media_type}
        sizeClassName="h-24 w-full"
        className="w-full"
      />
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="min-w-0 truncate text-xs text-fg-muted" title={alt}>
          {alt}
        </span>
        {canDelete && (
          <button
            type="button"
            disabled={deleting}
            onClick={() => onDelete(image)}
            className="inline-flex shrink-0 items-center justify-center rounded-md p-1.5 text-faint hover:bg-control-hover hover:text-danger transition-colors disabled:opacity-40"
            title={`Delete ${alt}`}
            aria-label={`Delete ${alt}`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

function sessionFileList({
  loading,
  files,
  agentFiles,
  userFiles,
  images,
  canModify,
  deletingId,
  deletingImageId,
  handleDelete,
  handleDeleteImage,
  onOpenOriginMessage,
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Spinner label="Loading files" />
      </div>
    );
  }
  if (files.length === 0 && images.length === 0) {
    return (
      <p className="py-6 text-center text-xs text-faint">No files or media in this session yet.</p>
    );
  }
  return (
    <div className="space-y-6">
      {images.length > 0 && (
        <section className="space-y-2">
          <h3 className={SECTION_HEADING_CLASS}>Media ({images.length})</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {images.map((image) => (
              <ImageCard
                key={image.id}
                image={image}
                canDelete={canModify}
                deleting={deletingImageId === image.id}
                onDelete={handleDeleteImage}
              />
            ))}
          </div>
        </section>
      )}

      {agentFiles.length > 0 && (
        <section className="space-y-2">
          <h3 className={SECTION_HEADING_CLASS}>Ready for download ({agentFiles.length})</h3>
          <div className="space-y-2">
            {agentFiles.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                canDelete={canModify}
                deleting={deletingId === file.id}
                onDelete={handleDelete}
                onOpenOriginMessage={onOpenOriginMessage}
              />
            ))}
          </div>
        </section>
      )}

      {userFiles.length > 0 && (
        <section className="space-y-2">
          <h3 className={SECTION_HEADING_CLASS}>Uploaded by you ({userFiles.length})</h3>
          <div className="space-y-2">
            {userFiles.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                canDelete={canModify}
                deleting={deletingId === file.id}
                onDelete={handleDelete}
                onOpenOriginMessage={onOpenOriginMessage}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default function SessionFilesView({ session, readonly = false }) {
  const sessionId = session?.id;
  const { currentUser } = useCurrentUser();
  const canModify = !readonly && isSessionOwner(session, currentUser);
  const queryClient = useQueryClient();
  const [, setSearchParams] = useSearchParams();
  const fileInputRef = useRef(null);

  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [deletingImageId, setDeletingImageId] = useState(null);

  const { files, loading } = useGetSessionFiles(sessionId, {
    enabled: sessionId != null,
  });
  const {
    images,
    loading: imagesLoading,
    error: imagesError,
  } = useSessionImages(sessionId, {
    enabled: sessionId != null,
  });

  useEffect(() => {
    if (imagesError) toastError('Failed to load session images', imagesError);
  }, [imagesError]);

  const { agentFiles, userFiles } = useMemo(() => {
    const agent = [];
    const user = [];
    for (const f of files) {
      if (f.source === SESSION_FILE_SOURCES.AGENT) agent.push(f);
      else user.push(f);
    }
    return { agentFiles: agent, userFiles: user };
  }, [files]);

  const handleUploadFiles = async (pickedFiles) => {
    if (!canModify || !sessionId || !pickedFiles.length) return;
    setUploading(true);
    try {
      for (const file of pickedFiles) {
        await uploadSessionFile(sessionId, file);
      }
      await queryClient.invalidateQueries({ queryKey: sessionFileKeys.session(sessionId) });
    } catch (err) {
      toastError('Failed to upload file', err);
    } finally {
      setUploading(false);
    }
  };

  const handleFileInputChange = (e) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length) void handleUploadFiles(picked);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    if (!canModify) return;
    const dropped = Array.from(e.dataTransfer?.files || []);
    if (dropped.length) void handleUploadFiles(dropped);
  };

  const openOriginMessage = async (messageId) => {
    let agentId = null;
    try {
      const row = await messagesService.get(messageId);
      if (row?.agent_id != null) agentId = row.agent_id;
    } catch (err) {
      toastError('Failed to open originating message', err);
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('view');
        next.set('message', String(messageId));
        if (agentId != null) next.set('agent', String(agentId));
        return next;
      },
      { replace: true }
    );
  };

  const handleDelete = async (file) => {
    if (!canModify || file.id == null) return;
    setDeletingId(file.id);
    try {
      await sessionFilesService.remove(file.id);
      await queryClient.invalidateQueries({ queryKey: sessionFileKeys.session(sessionId) });
    } catch (err) {
      toastError('Failed to delete file', err);
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteImage = async (image) => {
    if (!canModify || image.id == null) return;
    setDeletingImageId(image.id);
    try {
      await sessionImagesService.remove(image.id);
      await queryClient.invalidateQueries({ queryKey: sessionImageKeys.session(sessionId) });
    } catch (err) {
      toastError('Failed to delete image', err);
    } finally {
      setDeletingImageId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-heading">Session files</h2>
            <p className="mt-0.5 text-xs text-fg-muted">
              Upload files for the agent to access, or download files, images, and videos saved by
              the agent.
            </p>
          </div>
          {canModify && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleFileInputChange}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-on-brand hover:opacity-90 transition-opacity disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden />
                {uploading ? 'Uploading…' : 'Upload files'}
              </button>
            </>
          )}
        </div>

        {canModify && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => !uploading && fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !uploading) {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-4 py-6 text-center transition-colors ${
              dragging
                ? 'border-brand bg-brand/10 text-heading'
                : 'border-strong bg-inset/40 text-fg-muted hover:border-faint hover:bg-inset/70'
            }`}
          >
            <Upload className="mb-2 h-5 w-5 text-faint" aria-hidden />
            <p className="text-xs font-medium text-secondary">
              {uploading ? 'Uploading files…' : 'Drop files here or click to upload'}
            </p>
            <p className="mt-1 text-[11px] text-faint">
              Up to {formatSessionFileSize(MAX_SESSION_FILE_BYTES)} per file
            </p>
          </div>
        )}

        {sessionFileList({
          loading: loading || imagesLoading,
          files,
          agentFiles,
          userFiles,
          images,
          canModify,
          deletingId,
          deletingImageId,
          handleDelete,
          handleDeleteImage,
          onOpenOriginMessage: openOriginMessage,
        })}
      </div>
    </div>
  );
}
