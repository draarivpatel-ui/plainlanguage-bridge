// Parse the one final Node TAP summary block. Diagnostic text earlier in the stream is never a count.
export function parseFinalTapSummary(output) {
  const text = String(output || '').replace(/\r\n/g, '\n');
  const re = /(?:^|\n)# tests (\d+)\n# suites (\d+)\n# pass (\d+)\n# fail (\d+)\n# cancelled (\d+)\n# skipped (\d+)\n# todo (\d+)\n# duration_ms [0-9]+(?:\.[0-9]+)?\s*$/;
  const m = re.exec(text);
  if (!m) return null;
  const [tests, suites, pass, fail, cancelled, skipped, todo] = m.slice(1).map(Number);
  return { tests, suites, pass, fail, cancelled, skipped, todo };
}
