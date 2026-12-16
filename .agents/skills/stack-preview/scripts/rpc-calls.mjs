export function pairRpcCalls(frames, method) {
  const key = (frame) => `${frame.socket} ${frame.data.request_id}`;
  const answers = new Map();
  for (const frame of frames) {
    const type = frame.data?.type;
    if (frame.dir === 'received' && (type === 'rpc-result' || type === 'rpc-error')) {
      answers.set(key(frame), frame);
    }
  }
  return frames
    .filter(
      ({ dir, data }) => dir === 'sent' && data?.type === 'rpc-call' && (!method || data.method === method),
    )
    .map((call) => {
      const answer = answers.get(key(call));
      return {
        t: call.t,
        method: call.data.method,
        machine_id: call.data.machine_id,
        params: call.data.params,
        ms: answer ? answer.t - call.t : null,
        result: answer?.data.type === 'rpc-result' ? answer.data.result : undefined,
        error: answer?.data.type === 'rpc-error' ? String(answer.data.code ?? 'rpc_failed') : undefined,
      };
    });
}
