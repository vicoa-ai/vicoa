'use client';

import { ComposerNotice } from '@/components/dashboard/composer-notice';
import { Button } from '@/components/ui/button';
import { Collapse } from '@/components/ui/collapse';
import { setAgentPaused } from '@/lib/agent-pause';
import type { AgentProfile } from '@/lib/backend-api';

export function AgentPausedNotice({ profile }: { profile: AgentProfile }) {
  return (
    <Collapse open={!!profile.paused_at}>
      <div className="pb-2">
        <ComposerNotice
          tone="paused"
          title={`${profile.name} is paused. Its schedule and tasks are on hold.`}
          actions={
            <Button
              variant="outline"
              size="sm"
              className="cursor-pointer"
              onClick={() => void setAgentPaused(profile, false)}
            >
              Resume
            </Button>
          }
        />
      </div>
    </Collapse>
  );
}
