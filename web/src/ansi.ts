const ST = '(?:\\u0007|\\u001b\\\\|\\u009c)';
const OSC = `(?:\\u001b\\]|\\u009d)[\\s\\S]*?(?:${ST}|$)`;
const DCS = '(?:\\u001b[PX^_]|[\\u0090\\u0098\\u009e\\u009f])[\\s\\S]*?(?:\\u001b\\\\|\\u009c|$)';
const CSI = '(?:\\u001b\\[|\\u009b)[0-?]*[ -/]*[@-~]';
const CSI_PARTIAL = '(?:\\u001b\\[|\\u009b)[0-?]*[ -/]*$';
const ESCAPE = '\\u001b[ -/]*[0-~]';

const ANSI = new RegExp(`${OSC}|${DCS}|${CSI}|${CSI_PARTIAL}|${ESCAPE}`, 'g');

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}
