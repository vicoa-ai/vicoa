'use client';

import { useEffect, useState } from 'react';

import { imageDataUrl, inlineLocalAssets, type AssetBody, type InlinedPage } from '@/lib/html-assets';
import { imageMimeType } from './file-icon';
import { rpcReadFile } from './rpc';

async function readAsset(machineId: string, cwd: string, path: string): Promise<AssetBody | null> {
  const file = await rpcReadFile(machineId, cwd, path);
  if (file.truncated) return null;
  if (imageMimeType(path)) {
    const dataUrl = imageDataUrl(
      path,
      file.encoding === 'base64' ? { base64: file.content } : { text: file.content },
    );
    return dataUrl ? { dataUrl } : null;
  }
  return file.is_binary ? null : { text: file.content };
}

/** Null while the files the page loads are read. */
function useInlinedPage(
  content: string,
  path: string,
  machineId: string | null,
  cwd: string | null,
): InlinedPage | null {
  const [page, setPage] = useState<{ content: string; result: InlinedPage } | null>(null);
  useEffect(() => {
    let live = true;
    const read = machineId && cwd ? (asset: string) => readAsset(machineId, cwd, asset) : async () => null;
    void inlineLocalAssets(content, path, read).then((result) => {
      if (live) setPage({ content, result });
    });
    return () => {
      live = false;
    };
  }, [content, path, machineId, cwd]);
  return page?.content === content ? page.result : null;
}

/**
 * Sandboxed without `allow-same-origin`, so the page's scripts run in an origin
 * of their own and can't reach the app, its storage or the machine.
 */
export function HtmlPreview({
  content,
  path,
  machineId,
  cwd,
}: {
  content: string;
  /** Project-relative, to find the files the page loads beside it. */
  path: string;
  machineId: string | null;
  cwd: string | null;
}) {
  const page = useInlinedPage(content, path, machineId, cwd);
  return (
    // The page's own background, as a browser would show it.
    <div className="flex h-full min-h-0 flex-col bg-white">
      {page && (
        <iframe title="HTML preview" sandbox="allow-scripts" srcDoc={page.html} className="min-h-0 w-full flex-1 border-0" />
      )}
      {page && page.missing.length > 0 && (
        <div className="flex-shrink-0 border-t border-border/60 bg-background px-3 py-1.5 text-[11px] text-muted-foreground/60">
          {page.missing.length === 1 ? "Couldn't load a file this page uses: " : "Couldn't load files this page uses: "}
          {page.missing.join(', ')}
        </div>
      )}
    </div>
  );
}
