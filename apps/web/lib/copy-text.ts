import { toast } from '@/lib/toast';

export async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${what}`);
  } catch {
    // The clipboard says only that it refused (no permission, page not focused).
    toast.error(`Couldn't copy ${what}`);
  }
}
