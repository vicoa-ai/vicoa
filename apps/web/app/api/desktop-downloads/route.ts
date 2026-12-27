import { NextResponse } from 'next/server';
import { getDesktopDownloadUrls } from '@/lib/desktop-release';

export async function GET() {
  return NextResponse.json(await getDesktopDownloadUrls());
}
