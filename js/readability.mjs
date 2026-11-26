// Flesch-Kincaid grade level for English text. A rough reading aid, not a measure of understanding.

export function countSyllables(word) {
  let w = String(word).toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

export function readingGrade(text) {
  if (typeof text !== 'string') return null;
  const words = text.match(/[A-Za-z][A-Za-z'-]*/g) || [];
  if (words.length < 5) return null;
  const sentences = Math.max(1, (text.match(/[.!?]+(?:\s|$)|\n+/g) || []).length);
  const syllables = words.reduce((n, w) => n + countSyllables(w), 0);
  const grade = 0.39 * (words.length / sentences) + 11.8 * (syllables / words.length) - 15.59;
  return Math.max(0, Math.round(grade * 10) / 10);
}
