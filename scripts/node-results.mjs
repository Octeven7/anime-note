// A second reporter beside spec. Keep a machine-readable inventory of executed tests.
// Assertion messages, expected/actual and Playwright call logs may contain private input.
function failureLocation(data) {
  const error = data.details?.error;
  const cause = error?.cause ?? error;
  const code = /^ERR_[A-Z0-9_]+$/.test(cause?.code)
    ? cause.code
    : cause?.name === 'TimeoutError'
      ? 'TIMEOUT'
      : 'TEST_FAILURE';
  const frames = [];
  for (const line of String(cause?.stack ?? '').split('\n')) {
    if (!/^\s+at /.test(line)) continue;
    const match = line.match(/[/\\]([\w.-]+\.[cm]?[jt]sx?:\d+:\d+)\)?$/);
    if (match && !line.includes('node_modules')) frames.push(match[1]);
    if (frames.length === 4) break;
  }
  return { code, frames, testLine: data.line };
}
export default async function* results(events) {
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    yield (
      JSON.stringify({
        file: data.file,
        name: data.name,
        ...(type === 'test:fail' ? { failure: failureLocation(data) } : {}),
        status: data.skip ? 'skip' : data.todo ? 'todo' : type === 'test:pass' ? 'pass' : 'fail',
      }) + '\n'
    );
  }
}
