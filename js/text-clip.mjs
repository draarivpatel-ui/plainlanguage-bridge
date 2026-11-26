// Token-aware clipping for the one-page print sheet. A clipped line may end early with an ellipsis,
// but it never cuts through a word, an ISO date or a clock time such as "1:00 p.m.".

const BARE_TIME_RE = /^\d{1,2}:\d{2}$/;
const MERIDIEM_RE = /^(?:a\.m\.|p\.m\.|am|pm)\.?[.,;:!?]?$/i;
const TIME_UNIT_RE = /^\d{1,2}:\d{2}\s+(?:a\.m\.|p\.m\.|am|pm)\.?[.,;:!?]?$/i;

function printTokens(text) {
  const parts = text.match(/\S+|\s+/g) || [];
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (/^\s+$/.test(part)) continue;
    if (BARE_TIME_RE.test(part) && i + 2 < parts.length && /^\s+$/.test(parts[i + 1]) && MERIDIEM_RE.test(parts[i + 2])) {
      out.push(part + parts[i + 1] + parts[i + 2]);
      i += 2;
    } else out.push(part);
  }
  return out;
}

export function smartClip(input, max = 130) {
  const text = String(input ?? '');
  if (text.length <= max) return text;
  const tokens = printTokens(text);
  let out = '';
  let used = 0;
  for (const token of tokens) {
    const next = out ? `${out} ${token}` : token;
    if (out && next.length > max) {
      if (TIME_UNIT_RE.test(token)) {
        out = next;
        used += 1;
      }
      break;
    }
    if (!out && token.length > max) {
      out = token;
      used = 1;
      break;
    }
    out = next;
    used += 1;
  }
  if (!out) return '';
  if (used === tokens.length) return out;
  return `${out.trimEnd()}…`;
}
