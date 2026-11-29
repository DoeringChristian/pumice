import type { AgentMention } from '@pumice/api';
import { createIcon } from '@pumice/ui';
import { attachMentionCompletion } from './mention';

/** What the comment box needs: where it is written is the caller's (a note, a drawing). */
export interface CommentBoxDeps {
  /** Whether comments can be sent to an agent (shows the shortcut button). */
  agentAvailable(): boolean;
  /** The chats and agents a comment can address with `@…`. */
  mentions(): AgentMention[];
  /** The agent a new comment addresses unless the user takes it out, if any. */
  defaultAgent(): string | undefined;
  /** The chat that would answer a comment with this text (undefined: nobody). */
  recipient(body: string): Promise<string | undefined>;
  submit(body: string): Promise<void>;
  /** Keeps what was written when the box is left without sending it. */
  saveDraft(body: string): void;
  /** Takes the box away; `refocus`: give the keyboard back to what the box was opened from. */
  close(refocus: boolean): void;
}

/** The names an agent answers to in a comment, besides those of the open chats. */
const AGENT_NAMES = ['agent', 'assistant', 'chatgpt', 'claude', 'codex', 'gemini'];

/**
 * The box a new comment is written in: Enter sends it, Escape cancels, a click elsewhere keeps
 * what was written as a draft. `@agent` in it hands the comment to the assistant.
 */
export function commentBox(
  deps: CommentBoxDeps,
): HTMLElement & { dismiss(keepDraft: boolean): void } {
  const box = document.createElement('div') as unknown as HTMLElement & {
    dismiss(keepDraft: boolean): void;
  };
  box.className = 'pm-comment-popover';
  const input = document.createElement('textarea');
  input.className = 'pm-comment-input';
  input.rows = 2;
  input.setAttribute('aria-label', 'Comment');
  let closed = false;
  /** Takes the box away, once: what watches for clicks elsewhere stops watching. */
  const finish = (refocus: boolean) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('mousedown', outside, true);
    deps.close(refocus);
  };
  const close = () => finish(true);
  const error = document.createElement('div');
  error.className = 'pm-comment-error';
  // Any agent that can be addressed, as `@name` in the text.
  const names = () => [...AGENT_NAMES, ...deps.mentions().map((m) => m.mention)];
  const mentionPattern = () =>
    new RegExp(
      `(^|[\\s(])@(?:${names()
        .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('|')})(?![\\w-])\\s?`,
      'i',
    );
  /** Whether there is something to say: a comment that only names its agent is not one yet. */
  const written = () => !!input.value.replace(mentionPattern(), '$1').trim();
  const send = async () => {
    const body = input.value.trim();
    if (!written()) return;
    input.disabled = true;
    try {
      await deps.submit(body);
      close();
    } catch (e) {
      input.disabled = false;
      error.textContent = e instanceof Error ? e.message : String(e);
    }
  };
  input.addEventListener('keydown', (e) => {
    // Keep the shortcuts of what is underneath out of the comment box.
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  const actions = document.createElement('div');
  actions.className = 'pm-comment-popover-actions';
  const mentionsAgent = () => mentionPattern().test(input.value);
  // The agent the button stands for: the one written to last, or the app's own.
  const usual = deps.defaultAgent() ?? 'agent';
  const to = document.createElement('div');
  to.className = 'pm-comment-recipient';
  to.hidden = true;
  let asked = 0;
  const showRecipient = () => {
    const mine = ++asked;
    void deps
      .recipient(input.value)
      .catch(() => undefined)
      .then((name) => {
        if (mine !== asked) return;
        to.hidden = !name;
        to.replaceChildren(...(name ? [createIcon('bot', 12), ` Goes to ${name}`] : []));
      });
  };
  let ask: HTMLButtonElement | undefined;
  if (deps.agentAvailable()) {
    ask = document.createElement('button');
    ask.type = 'button';
    ask.className = 'pm-comment-ask';
    ask.title = 'Send this comment to the assistant';
    ask.append(createIcon('bot', 13), ` @${usual}`);
    ask.addEventListener('mousedown', (e) => e.preventDefault());
    ask.addEventListener('click', () => {
      input.value = mentionsAgent()
        ? input.value.replace(mentionPattern(), '$1')
        : `@${usual} ${input.value}`;
      sync();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    actions.append(ask);
  }
  const hint = document.createElement('span');
  hint.className = 'pm-comment-popover-hint';
  hint.textContent = 'Enter to comment · Esc to cancel';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'pm-comment-send';
  ok.title = 'Comment (Enter)';
  ok.setAttribute('aria-label', 'Comment');
  ok.append(createIcon('send', 14));
  ok.addEventListener('click', () => void send());
  actions.append(hint, ok);
  /** Grows the field with its text and reflects what is typed in the controls. */
  const sync = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(180, input.scrollHeight)}px`;
    ok.disabled = !written();
    ask?.classList.toggle('is-on', mentionsAgent());
    showRecipient();
  };
  input.addEventListener('input', sync);
  input.placeholder = 'Add a comment…';
  // Addressed to the agent written to last, unless that is switched off: the name is in the
  // text, where it can be taken out or changed.
  if (deps.agentAvailable() && deps.defaultAgent()) input.value = `@${deps.defaultAgent()} `;
  requestAnimationFrame(sync);
  box.append(input, attachMentionCompletion(input, deps.mentions), to, error, actions);
  /** Away without sending: what was written is kept as a draft. */
  box.dismiss = (keepDraft: boolean) => {
    if (closed) return;
    if (keepDraft && written() && !input.disabled) deps.saveDraft(input.value.trim());
    finish(false);
  };
  // A click elsewhere closes the box; what was written is kept as a draft, not sent.
  function outside(e: MouseEvent) {
    if (!box.isConnected) return document.removeEventListener('mousedown', outside, true);
    if (box.contains(e.target as Node)) return;
    // The click goes where it was aimed: the box only goes away.
    box.dismiss(true);
  }
  requestAnimationFrame(() => {
    if (!closed) document.addEventListener('mousedown', outside, true);
  });
  // The box is put in place after this returns.
  requestAnimationFrame(() => {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
  return box;
}
