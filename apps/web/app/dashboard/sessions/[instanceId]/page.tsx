'use client';

import { useParams } from 'next/navigation';
import { ClassicSessionView } from './classic-session-view';

export default function AgentInstancePage() {
  const params = useParams<{ instanceId: string }>();
  return <ClassicSessionView instanceId={params.instanceId} />;
}
