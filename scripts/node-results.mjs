// A second reporter beside spec. Keep a machine-readable inventory of executed tests.
export default async function* results(events) {
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    yield (
      JSON.stringify({
        file: data.file,
        name: data.name,
        status: data.skip ? 'skip' : data.todo ? 'todo' : type === 'test:pass' ? 'pass' : 'fail',
      }) + '\n'
    );
  }
}
