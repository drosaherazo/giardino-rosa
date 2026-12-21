// Reading Claude Code transcripts (~/.claude/projects/<slug>/<id>.jsonl) for the cards and the compact context.
// The records read here are not documented (see docs/adr/0001): every reader must survive missing,
// renamed or partial records and return what it found. No VS Code API here, so the unit tests can load it.
import * as fs from 'fs';
import * as path from 'path';
import { compact } from './compact';
import type { Activity } from './protocol';

/** Text for a Card: `text` is the Compact text, `full` the original for the tooltip. */
export interface CardText {
  text: string;
  full: string;
}

/** What the transcript tail says about a Session. A field is undefined when the tail does not have it. */
export interface TranscriptInfo {
  tokens?: number;
  model?: string;
  prompt?: CardText;
  activity?: Activity;
  reply?: CardText;
  /** The Fresh Recap, or null when a request came after the last Recap. */
  recap?: CardText | null;
  topic?: string;
  /**
   * The folder the Session works in now. It is not always the folder it started in: the Bash tool can `cd`
   * into a subfolder, and the registry keeps only the start folder.
   */
  cwd?: string;
}

/** The content blocks of a transcript message that the view reads. */
export interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  input?: ToolInput;
}

export type ToolInput = Partial<
  Record<
    | 'description'
    | 'file_path'
    | 'notebook_path'
    | 'pattern'
    | 'query'
    | 'url'
    | 'skill'
    | 'subject'
    | 'command'
    | 'prompt',
    string
  >
>;

/** One line of a transcript (.jsonl). Only the fields the view reads. */
export interface TranscriptLine {
  type?: string;
  cwd?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  message?: {
    id?: string;
    model?: string;
    content?: string | ContentBlock[];
    usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  };
}

export const TEXT_MAX = 280; // longest request or reply text sent to the card
export const FULL_MAX = 1000; // longest original text in a card tooltip

export function clip(text: string): string {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > TEXT_MAX ? t.slice(0, TEXT_MAX - 1) + '…' : t;
}

// Text for a card: `text` is the Compact text, `full` the original for the tooltip.
export function cardText(raw: string): CardText {
  const full = cut(String(raw).replace(/\s+/g, ' '), FULL_MAX);
  return { text: clip(compact(full)), full };
}

// The same text, whole.
export function promptRaw(content: string | ContentBlock[] | undefined): string {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    if (content.some((b) => b && b.type === 'tool_result')) return '';
    text = content
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text || '')
      .join(' ');
  }
  text = text.trim();
  if (!text || text.startsWith('<')) return '';
  return text;
}

// Last paragraph of a reply, light markdown removed: usually the question for the person.
// Single underscores stay: they are part of identifiers.
export function replyText(text: string): CardText {
  const paras = String(text)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const last = paras[paras.length - 1] || '';
  return cardText(
    last
      .replace(/\*\*|__|[*`]/g, '')
      .replace(/^\s*(?:#+|>)\s*/gm, '')
      .replace(/^\s*[-•]\s+/gm, '')
  );
}

export function toolLabel(name: string | undefined): string {
  const parts = String(name).split('__'); // mcp__server__tool -> tool
  return parts[parts.length - 1];
}

export function toolDetail(input: ToolInput | undefined): string {
  const i: ToolInput = input || {};
  const d =
    i.description ||
    (i.file_path && path.basename(i.file_path)) ||
    (i.notebook_path && path.basename(i.notebook_path)) ||
    i.pattern ||
    i.query ||
    i.url ||
    i.skill ||
    i.subject ||
    i.command ||
    i.prompt ||
    '';
  const t = String(d).replace(/\s+/g, ' ').trim();
  return t.length > 90 ? t.slice(0, 89) + '…' : t;
}

// A folder as the transcript records it -> a path for this machine. On Windows, Claude Code sometimes
// records the Git Bash form (/c/Users/...): the fs calls read that as C:\c\Users\...
export function nativePath(p: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return p;
  const m = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(p);
  return m ? `${m[1].toUpperCase()}:\\${(m[2] || '').replace(/\//g, '\\')}` : p;
}

// Reads only the last 512 KB, newest line first, and stops when every field is found.
// Only lines that can hold a missing field are parsed.
// recap: the Fresh Recap, or null when a request came after the last Recap (it describes a past state).
export function readTranscriptTail(file: string): TranscriptInfo {
  let fd: number | undefined;
  const out: TranscriptInfo = {};
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      // Claude Code repeats the last request in a short "last-prompt" record near the end of the file:
      // it is still there when big tool results push the request itself out of the tail.
      const wantLastPrompt = out.prompt === undefined && line.startsWith('{"type":"last-prompt"');
      const wantUsage = out.tokens === undefined && line.includes('"usage"');
      const wantUser =
        (out.prompt === undefined || out.recap === undefined) &&
        line.includes('"type":"user"') &&
        !line.includes('"tool_result"');
      if (wantLastPrompt) {
        try {
          const raw = promptRaw(JSON.parse(line).lastPrompt || '');
          if (raw) out.prompt = cardText(raw);
        } catch {
          // partial line
        }
        continue;
      }
      if (out.topic === undefined && line.startsWith('{"type":"ai-title"')) {
        try {
          const t = String(JSON.parse(line).aiTitle || '').trim();
          if (t) out.topic = t;
        } catch {
          // partial line
        }
        continue;
      }
      if (out.recap === undefined && line.includes('"subtype":"away_summary"')) {
        try {
          const j = JSON.parse(line);
          const raw = String(j.content || '')
            .replace(/\s*\((?:turn off|disable) recaps in \/config\)\s*$/i, '')
            .trim();
          if (raw && !j.isSidechain) out.recap = cardText(raw);
        } catch {
          // partial line
        }
        continue;
      }
      const wantAssistant =
        (out.activity === undefined || out.reply === undefined) && line.includes('"type":"assistant"');
      const wantCwd = out.cwd === undefined && line.includes('"cwd":"');
      if (wantUsage || wantUser || wantAssistant || wantCwd) {
        let j: TranscriptLine | undefined;
        try {
          j = JSON.parse(line);
        } catch {
          j = undefined;
        }
        if (wantCwd && j && !j.isSidechain && typeof j.cwd === 'string' && j.cwd.trim()) {
          out.cwd = nativePath(j.cwd.trim());
        }
        if (j && !j.isSidechain && j.message) {
          if (wantUsage && j.message.usage) {
            const u = j.message.usage;
            out.tokens =
              (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
            out.model = j.message.model || '';
          }
          if (wantUser && j.type === 'user' && !j.isMeta) {
            const raw = promptRaw(j.message.content);
            if (raw) {
              if (out.prompt === undefined) out.prompt = cardText(raw);
              if (out.recap === undefined) out.recap = null; // a request after the last Recap
            }
          }
          if (wantAssistant && j.type === 'assistant' && Array.isArray(j.message.content)) {
            if (!out.model && j.message.model) out.model = j.message.model;
            for (let b = j.message.content.length - 1; b >= 0; b--) {
              const block = j.message.content[b];
              if (block.type === 'tool_use' && out.activity === undefined) {
                out.activity = { type: 'tool', title: toolLabel(block.name), detail: toolDetail(block.input) };
              } else if (block.type === 'text' && block.text && block.text.trim()) {
                const reply = replyText(block.text);
                if (out.activity === undefined) out.activity = { type: 'text', detail: reply.text, full: reply.full };
                if (out.reply === undefined) out.reply = reply;
              }
            }
          }
        }
      }
      if (
        out.tokens !== undefined &&
        out.prompt !== undefined &&
        out.activity !== undefined &&
        out.reply !== undefined &&
        out.recap !== undefined &&
        out.topic !== undefined &&
        out.cwd !== undefined
      )
        break;
    }
  } catch {
    // no transcript yet
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return out;
}

// The last requests and the last reply, whole, for the compact context. Reads the last 2 MB.
export const HISTORY_PROMPTS = 3;
export const HISTORY_PROMPT_MAX = 1500;
export const HISTORY_REPLY_MAX = 4000;
export function readHistory(file: string): { prompts: string[]; reply: string } {
  const out = { prompts: [] as string[], reply: '' };
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    let replyId: string | undefined; // message id of the last reply: one reply can span several lines
    let replyDone = false;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      const isUser = line.includes('"type":"user"') && !line.includes('"tool_result"');
      const isAssistant = !replyDone && line.includes('"type":"assistant"');
      if (!isUser && !isAssistant) continue;
      let j: TranscriptLine | undefined;
      try {
        j = JSON.parse(line);
      } catch {
        continue; // partial first line
      }
      if (!j || j.isSidechain || !j.message) continue;
      if (j.type === 'user' && !j.isMeta) {
        const text = promptRaw(j.message.content);
        if (text) out.prompts.unshift(text);
        if (replyId) replyDone = true; // a request before the reply: the reply is complete
      } else if (j.type === 'assistant' && !replyDone && Array.isArray(j.message.content)) {
        const text = j.message.content
          .filter((b) => b && b.type === 'text' && b.text && b.text.trim())
          .map((b) => (b.text || '').trim())
          .join('\n\n');
        if (!text) {
          if (replyId && j.message.id !== replyId) replyDone = true;
          continue;
        }
        if (!replyId) replyId = j.message.id || '-';
        if (j.message.id && j.message.id !== replyId) replyDone = true;
        else out.reply = out.reply ? `${text}\n\n${out.reply}` : text;
      }
      if (out.prompts.length >= HISTORY_PROMPTS && replyDone) break;
    }
  } catch {
    // no transcript
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  out.prompts = out.prompts.slice(-HISTORY_PROMPTS);
  return out;
}

export function cut(text: string, max: number): string {
  const t = String(text).trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
