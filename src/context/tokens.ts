/**
 * Estimates tokens without a model's own tokenizer: one for each character outside ASCII and one
 * for every four ASCII characters. The result is always presented as an estimate.
 */
export function estimateTokens(text: string): number {
  let wide = 0;
  let ascii = 0;
  for (const character of text) {
    if (character.codePointAt(0)! < 128) {
      ascii++;
    } else {
      wide++;
    }
  }
  return wide + Math.ceil(ascii / 4);
}
