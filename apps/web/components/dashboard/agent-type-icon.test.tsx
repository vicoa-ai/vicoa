import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AgentTypeIcon } from './agent-type-icon';

describe('AgentTypeIcon', () => {
  it('keeps the mark of a provider whose catalog entry was taken out', () => {
    const html = renderToStaticMarkup(<AgentTypeIcon agentTypeName="agoragentic-acp" size={18} whiteForOpenAI />);
    expect(html).toContain('/images/acp/agoragentic-acp.svg');
  });
});
