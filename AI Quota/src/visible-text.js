// Comparable proxy for visible conversation text when a service omits its token count.
// Keep this function self-contained so a reader can count inside a signed-in page.
export function visibleTextTokens(text) {
  if (typeof text !== 'string') return 0;
  let ascii = 0, other = 0;
  for (const character of text.trim()) {
    if (character.codePointAt(0) < 128) ascii++;
    else other++;
  }
  return other + Math.ceil(ascii / 4);
}
