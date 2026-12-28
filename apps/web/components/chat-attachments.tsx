'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { File as FileIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** Shape of one entry in message_metadata.attachments (stamped by the backend). */
export interface ChatAttachmentMeta {
  id: string;
  mime_type?: string;
  size_bytes?: number;
  width?: number;
  height?: number;
  filename?: string | null;
}

/** Parse message_metadata.attachments defensively; unknown shapes → []. */
export function extractChatAttachments(metadata: unknown): ChatAttachmentMeta[] {
  if (!metadata || typeof metadata !== 'object') return [];
  const raw = (metadata as Record<string, unknown>).attachments;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is ChatAttachmentMeta =>
      !!item && typeof item === 'object' && typeof (item as ChatAttachmentMeta).id === 'string'
  );
}

/** Only raster types render inline as <img>; SVG and other non-raster image
 * types download as file chips (matches the backend's inline allowlist). Rows
 * with no mime predate file upload, so are raster images. */
const INLINE_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
function isImageAttachment(meta: ChatAttachmentMeta): boolean {
  return !meta.mime_type || INLINE_IMAGE_TYPES.has(meta.mime_type);
}

/** As wide as a file's card (`w-60`). */
const THUMBNAIL_MAX = { width: 240, height: 200 };

export function thumbnailSize(
  width: number | undefined,
  height: number | undefined,
): { width: number; height: number } | null {
  if (!width || !height) return null;
  const scale = Math.min(1, THUMBNAIL_MAX.width / width, THUMBNAIL_MAX.height / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size < 10 ? size.toFixed(1) : Math.round(size)} ${units[unit]}`;
}

export function attachmentCountLabel(count: number): string {
  return count === 1 ? '1 attachment' : `${count} attachments`;
}

type AttachmentUrlResolver = (attachmentId: string) => string;

/** The dashboard default: the cookie-authenticated same-origin proxy. */
const defaultAttachmentUrl: AttachmentUrlResolver = (id) => `/api/attachments/${id}`;

const AttachmentUrlContext = createContext<AttachmentUrlResolver>(defaultAttachmentUrl);

/**
 * Where attachment bytes come from on this surface. The dashboard needs no
 * provider; a public share page points at the share-scoped backend endpoint,
 * where the link token — not a cookie — authorizes the fetch.
 */
export function AttachmentUrlProvider({
  resolve,
  children,
}: {
  resolve: AttachmentUrlResolver;
  children: ReactNode;
}) {
  const value = useMemo(() => resolve, [resolve]);
  return <AttachmentUrlContext.Provider value={value}>{children}</AttachmentUrlContext.Provider>;
}

/** A user message's images, then its files: each a surface of its own, with no
 *  bubble around it. */
export function ChatAttachments({ attachments }: { attachments: ChatAttachmentMeta[] }) {
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const attachmentUrl = useContext(AttachmentUrlContext);

  const images = attachments.filter(isImageAttachment);
  const files = attachments.filter((attachment) => !isImageAttachment(attachment));

  return (
    <>
      {images.length > 0 && (
        <div className="flex max-w-full flex-wrap items-start justify-end gap-2">
          {images.map((image) => {
            const size = thumbnailSize(image.width, image.height);
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={image.id}
                src={attachmentUrl(image.id)}
                alt={image.filename ?? 'Image attachment'}
                width={size?.width}
                height={size?.height}
                className={cn(
                  'box-content cursor-zoom-in rounded-xl border border-border bg-muted-foreground/5',
                  !size && 'max-h-[200px] max-w-60',
                )}
                loading="lazy"
                onClick={() => setLightboxId(image.id)}
              />
            );
          })}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          {files.map((file) => (
            <a
              key={file.id}
              href={attachmentUrl(file.id)}
              download={file.filename ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              title={file.filename ?? undefined}
              className="flex w-60 max-w-full cursor-pointer items-center gap-2.5 rounded-xl border border-border bg-user-bubble px-3 py-2 shadow-sm transition-colors hover:bg-muted"
            >
              <FileIcon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-xs font-medium">{file.filename ?? 'File'}</span>
                {file.size_bytes != null && (
                  <span className="text-[10px] text-muted-foreground">
                    {formatFileSize(file.size_bytes)}
                  </span>
                )}
              </span>
            </a>
          ))}
        </div>
      )}
      <Dialog open={lightboxId !== null} onOpenChange={(open) => !open && setLightboxId(null)}>
        <DialogContent className="max-w-[90vw] sm:max-w-[90vw] w-max p-2 bg-background/95">
          <DialogTitle className="sr-only">Image attachment</DialogTitle>
          {lightboxId && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={attachmentUrl(lightboxId)}
              alt="Image attachment"
              className="max-h-[85vh] max-w-full w-auto h-auto object-contain rounded-md"
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
