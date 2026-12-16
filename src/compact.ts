// Compact text for the cards: grammar given up for density. Local rules only, Spanish and English always.
// Paths, identifiers, numbers and code spans stay as they are. See CONTEXT.md ("Compact text").
// Word boundaries that know accents: \b in JS only knows ASCII.
const L = '[\\p{L}\\p{N}_]';
const B = `(?<!${L})`; // start of word
const E = `(?!${L})`; // end of word
const rx = (src: string): RegExp => new RegExp(src.replace(/\\</g, B).replace(/\\>/g, E), 'giu');

// Phrase rules, applied in order, before the word rules.
const PHRASES: [RegExp, string][] = [
  // Claude Code adds this to every Recap.
  [rx('\\s*\\((?:turn off|disable) recaps in /config\\)'), ''],
  // Next step.
  [rx('\\<(?:y |and )?(?:lo siguiente|el siguiente paso|el próximo paso) (?:es|será)(?: que)?\\>'), '→'],
  [rx('\\<(?:and )?(?:the )?next(?: step)? (?:is|would be)(?: to| that)?\\>'), '→'],
  [rx('\\<(?:a continuación|después|luego|then|next),?(?= )'), '→'],
  // Done.
  [rx('\\s*\\<ya (?:está|están|esta|estan|quedó|quedaron|queda|quedan) (?:implementad|hech|terminad|list|resuelt|arreglad|corregid|añadid|creat?d)\\p{L}*\\>'), ' ✓'],
  [rx('\\s*\\<(?:is|are|has been|have been|was|were) (?:now |already |all )?(?:done|implemented|finished|fixed|ready|in place|added|created)\\>'), ' ✓'],
  [rx('\\<(?:los |the |all )?(?:tests?|pruebas) (?:ya )?(?:pasan|pass(?:es)?|están en verde|are green)\\>'), 'tests ✓'],
  [rx('\\s*\\<(?:en verde|in green|are green|is green|pasando|passing)\\>'), ' ✓'],
  // "ya están subidos" -> "subidos"; "is now pushed" -> "pushed".
  [rx('\\<(?:ya )?(?:está|están|esta|estan) (?=\\p{L}+[ai]d[oa]s?\\>)'), ''],
  [rx('\\<(?:is|are|has been|have been) (?:now |already )?(?=\\p{L}+ed\\>)'), ''],
  // Goal.
  [rx('\\<(?:el )?objetivo es(?: que)?\\>'), 'Objetivo:'],
  [rx('\\<(?:the )?goal is(?: to)?\\>'), 'Goal:'],
  // Openers with no content: "Estamos haciendo X" -> "haciendo X".
  [rx('(^|[.:;!?]\\s+)(?:estamos|estoy|he|hemos|ya he|ya hemos|we are|we\'re|i am|i\'m|i have|i\'ve|we have|we\'ve)\\s+'), '$1'],
  [rx('(^|[.:;!?]\\s+)(?:querías saber|quieres saber|you wanted to know|you asked)\\s+'), '$1'],
  // Courtesy and filler.
  [rx('\\<(?:por favor|please|could you|can you|would you|podrías|puedes|me gustaría que|me gustaría|quiero que|i\'d like you to|i would like you to|i\'d like to)\\>,?\\s*'), ''],
  [rx('\\<(?:vamos a|voy a|let\'s|let us|un poco|a bit|a little|en la cual|en el cual|el cual|la cual|lo cual|which is|that is|o sea|es decir)\\>\\s*'), ''],
];

// Single words dropped when they stand alone. "a" is an article in English but a preposition in Spanish,
// so each language has its own set and the text picks one.
type Language = 'es' | 'en';

const DROP: Record<Language, Set<string>> = {
  es: new Set([
    'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'lo',
    'pues', 'entonces', 'bueno', 'básicamente', 'realmente', 'simplemente', 'justamente', 'actualmente',
    'muy', 'bastante', 'ya',
  ]),
  en: new Set(['the', 'a', 'an', 'just', 'really', 'basically', 'actually', 'simply', 'very', 'quite', 'currently']),
};

const ES_MARKS = new Set(['de', 'que', 'el', 'la', 'los', 'las', 'en', 'y', 'es', 'un', 'una', 'con', 'para', 'por', 'del', 'se']);
const EN_MARKS = new Set(['the', 'and', 'is', 'to', 'of', 'in', 'it', 'a', 'an', 'with', 'for', 'this', 'that', 'on']);

function languageOf(text: string): Language {
  let es = 0;
  let en = 0;
  for (const w of text.toLowerCase().split(/[^\p{L}]+/u)) {
    if (ES_MARKS.has(w)) es++;
    if (EN_MARKS.has(w)) en++;
  }
  return en > es ? 'en' : 'es';
}

// A token we never touch: code, path, URL, identifier, number.
function isProtected(token: string): boolean {
  return /[`/\\@#$=<>{}\[\]()]|\.\w|\w[_-]\w|\d|[a-z][A-Z]|^[A-Z]{2,}/.test(token);
}

function compactPlain(text: string, drop: Set<string>): string {
  let t = text;
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  t = t
    .split(/(\s+)/)
    .filter((tok) => {
      if (!tok.trim() || isProtected(tok)) return true;
      const word = tok.replace(/^[¿¡"'«(]+|[.,;:!?"'»)]+$/gu, '').toLowerCase();
      return !drop.has(word);
    })
    .join('');
  return t;
}

// Compact text of `text`. Code spans in backticks are kept whole: they wait as placeholders
// while the rules run, so no rule (and no capital letter) touches them.
export function compact(text: string | null | undefined): string {
  const src = String(text || '').replace(/\s+/g, ' ').trim();
  if (!src) return '';
  const drop = DROP[languageOf(src)];
  const code: string[] = [];
  const parts = src.split(/(`[^`]*`)/);
  let out = parts
    .map((p, i) => {
      if (!(i % 2)) return compactPlain(p, drop);
      code.push(p.slice(1, -1));
      return `\u0000${code.length - 1}\u0000`;
    })
    .join('');
  out = out
    .replace(/\s+([,.;:!?])/g, '$1') // space left before punctuation
    .replace(/([,;:])(?=[,;:.!?])/g, '') // ",," and ",?" left by dropped words
    .replace(/\.,/g, '.')
    .replace(/[.,;:]?\s*→\s*/g, ' → ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:.→]+(?=\S)/, (m) => (m.includes('→') ? '→ ' : ''))
    .trim()
    // Capital letter at the start and after each full stop.
    .replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_m, pre: string, c: string) => pre + c.toUpperCase());
  return out.replace(/\u0000(\d+)\u0000/g, (_m, n: string) => code[Number(n)]);
}
