import { formerPlace } from './anchor';
import type { EditorView } from '@codemirror/view';
import {
  Emitter,
  type AgentMention,
  type LocatedThread,
  type VaultPath,
  type WorkspaceApi,
} from '@pumice/api';
import { button, createIcon, debounce, h } from '@pumice/ui';
import { setActiveThread } from './editor-ext';
import { attachMentionCompletion } from './mention';
import type { CommentStore } from './store';

/** A comment being written for a new thread. */
export interface Draft {
  path: VaultPath;
  from: number;
  to: number;
  quote: string;
}

export interface PanelDeps {
  store: CommentStore;
  workspace: WorkspaceApi;
  /** The active editor showing `path`, if any. */
  editorFor(path: VaultPath): EditorView | undefined;
  author(): string;
  /** Whether an agent plugin is available to hand threads to. */
  hasAgent(): boolean;
  askAgent(path: VaultPath, thread: LocatedThread): void;
  /** Called after a comment or thread was deleted (says how to get it back). */
  deleted(what: 'comment' | 'thread'): void;
  /** The chats and agents a comment can address with `@…`. */
  mentions(): AgentMention[];
  /** The chat that would answer a reply with this text in the thread (undefined: nobody). */
  recipient(path: VaultPath, thread: LocatedThread, body: string): Promise<string | undefined>;
  /** Called after a reply was added (replies that mention an agent are sent to it). */
  onReply(path: VaultPath, threadId: string, body: string): void;
  commentMode(): boolean;
  setCommentMode(on: boolean): void;
}

/** Shared state between the commands and the panel. */
export class PanelState {
  draft: Draft | undefined;
  showResolved = false;
  private focused: string | undefined;
  private readonly changed = new Emitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly focusChanged = new Emitter<string | undefined>();
  /** The thread selected in the panel changed (a drawing shows which one it is). */
  readonly onDidFocusThread = this.focusChanged.event;
  get focusThread(): string | undefined {
    return this.focused;
  }
  set focusThread(id: string | undefined) {
    if (id === this.focused) return;
    this.focused = id;
    this.focusChanged.fire(id);
  }
  fire() {
    this.changed.fire();
  }
}

const relativeTime = (iso: string) => {
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

function composer(
  placeholder: string,
  submitLabel: string,
  onSubmit: (body: string) => Promise<unknown>,
  onCancel?: () => void,
  /** Who would answer what is written (a chat's name), shown under the box. */
  recipient?: (body: string) => Promise<string | undefined>,
  /** Whom `@…` can address: offered while it is typed. */
  mentions?: () => AgentMention[],
): HTMLElement {
  const input = h('textarea', {
    class: 'pm-comment-input',
    placeholder,
    rows: 2,
    'aria-label': placeholder,
  });
  const submit = async () => {
    const body = input.value.trim();
    if (!body) return;
    input.disabled = true;
    try {
      await onSubmit(body);
      input.value = '';
    } finally {
      input.disabled = false;
    }
  };
  input.addEventListener('keydown', (e) => {
    // Enter sends, Shift+Enter starts a new line (as in the box at the selection).
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
    }
  });
  const actions = h(
    'div',
    { class: 'pm-comment-actions' },
    onCancel ? button('Cancel', onCancel, { kind: 'plain' }) : null,
    button(submitLabel, () => void submit(), { kind: 'primary' }),
  );
  const to = h('div', { class: 'pm-comment-recipient', hidden: true });
  if (recipient) {
    let asked = 0;
    const show = () => {
      const mine = ++asked;
      void recipient(input.value)
        .catch(() => undefined)
        .then((name) => {
          if (mine !== asked) return;
          to.hidden = !name;
          to.replaceChildren(...(name ? [createIcon('bot', 12), ` Goes to ${name}`] : []));
        });
    };
    input.addEventListener('input', show);
    show();
  }
  const offered = mentions ? attachMentionCompletion(input, mentions) : null;
  return h('div', { class: 'pm-comment-composer' }, input, offered, to, actions);
}

export function renderPanel(container: HTMLElement, deps: PanelDeps, state: PanelState) {
  const { store, workspace } = deps;
  const body = h('div', { class: 'pm-panel-scroll pm-comments' });
  const modeToggle = h('input', { type: 'checkbox', checked: deps.commentMode() });
  modeToggle.addEventListener('change', () => deps.setCommentMode(modeToggle.checked));
  const resolvedToggle = h('input', { type: 'checkbox', checked: state.showResolved });
  resolvedToggle.addEventListener('change', () => {
    state.showResolved = resolvedToggle.checked;
    void render();
  });
  container.append(
    h(
      'div',
      { class: 'pm-panel' },
      h(
        'div',
        { class: 'pm-panel-toolbar pm-comments-toolbar' },
        h(
          'label',
          {
            class: 'pm-comments-filter',
            title: 'Open the comment box as soon as text is selected',
          },
          modeToggle,
          ' Comment mode',
        ),
        h('label', { class: 'pm-comments-filter' }, resolvedToggle, ' Show resolved'),
      ),
      body,
    ),
  );

  const reveal = (path: VaultPath, t: LocatedThread) => {
    state.focusThread = t.id;
    // In a drawing: the drawing, at what the comment is on.
    if (t.anchor.drawing) {
      void workspace.openFile(path, { state: { commentPlace: t.anchor.drawing } });
      void render();
      return;
    }
    // In a PDF: the PDF, at the highlight.
    if (t.anchor.pdf) {
      const { page, annotation } = t.anchor.pdf;
      void workspace.openFile(path, {
        state: { subpath: `page=${page + 1}&annotation=${annotation}` },
      });
      void render();
      return;
    }
    const view = deps.editorFor(path);
    if (view && t.range) {
      view.dispatch({
        selection: { anchor: t.range.from, head: t.range.to },
        effects: [setActiveThread.of(t.id), EditorView_scrollIntoView(view, t.range.from)],
      });
      view.focus();
    } else if (view) {
      // Its text is gone: to where it was.
      const at = formerPlace(view.state.doc.toString(), t.anchor);
      view.dispatch({
        selection: { anchor: at },
        effects: [setActiveThread.of(null), EditorView_scrollIntoView(view, at)],
      });
    } else if (t.range) {
      void workspace.openFile(path, { state: { offset: t.range.from } });
    }
    void render();
  };

  const run = (p: Promise<unknown>) =>
    p.catch((e: unknown) =>
      workspace.notify(e instanceof Error ? e.message : String(e), { kind: 'error' }),
    );

  const threadCard = (path: VaultPath, t: LocatedThread): HTMLElement => {
    const focused = state.focusThread === t.id;
    const place = t.anchor.drawing ?? t.anchor.pdf;
    const card = h('article', {
      class: `pm-comment-thread${focused ? ' is-focused' : ''}${t.resolved ? ' is-resolved' : ''}${t.range || place ? '' : ' is-detached'}`,
      dataset: { thread: t.id },
    });
    const shown = place ? place.label : t.anchor.exact;
    const quote = h(
      'button',
      {
        class: 'pm-comment-quote',
        title: t.anchor.pdf
          ? 'Show in the PDF'
          : place
            ? 'Show in the drawing'
            : t.range
              ? 'Show in note'
              : 'The text was deleted: show where it was',
        onclick: () => reveal(path, t),
      },
      shown.trim() ? shown.replace(/\s+/g, ' ').slice(0, 160) : '(not recorded)',
    );
    const header = h(
      'div',
      { class: 'pm-comment-thread-actions' },
      deps.hasAgent()
        ? h(
            'button',
            {
              class: 'pm-icon-button',
              title: 'Ask an agent to address this',
              onclick: () => deps.askAgent(path, t),
            },
            createIcon('bot', 14),
          )
        : null,
      h(
        'button',
        {
          class: 'pm-icon-button',
          title: t.resolved ? 'Reopen' : 'Resolve',
          onclick: () => {
            if (!t.resolved) {
              state.focusThread = undefined;
              deps.editorFor(path)?.dispatch({ effects: setActiveThread.of(null) });
            }
            void run(store.setResolved(path, t.id, !t.resolved));
          },
        },
        createIcon(t.resolved ? 'refresh-cw' : 'check', 14),
      ),
      h(
        'button',
        {
          class: 'pm-icon-button',
          title: 'Delete thread',
          // No question: Cmd/Ctrl+Z brings it back.
          onclick: () =>
            void run(store.deleteThread(path, t.id).then(() => deps.deleted('thread'))),
        },
        createIcon('trash', 14),
      ),
    );
    card.append(h('div', { class: 'pm-comment-thread-head' }, quote, header));
    for (const c of t.comments) {
      const text = h('div', { class: 'pm-comment-body' }, c.body);
      const edit = () => {
        const editor = composer(
          'Edit comment',
          'Save',
          (b) => run(store.editComment(path, t.id, c.id, b)),
          () => editor.replaceWith(text),
        );
        (editor.querySelector('textarea') as HTMLTextAreaElement).value = c.body;
        text.replaceWith(editor);
        editor.querySelector('textarea')?.focus();
      };
      const entry = h(
        'div',
        { class: 'pm-comment' },
        h(
          'div',
          { class: 'pm-comment-meta' },
          h('span', { class: 'pm-comment-author' }, c.author),
          c.draft
            ? h(
                'span',
                { class: 'pm-comment-draft', title: 'Not sent yet: nobody was asked' },
                'Draft',
              )
            : null,
          h(
            'span',
            { class: 'pm-comment-time', title: new Date(c.created).toLocaleString() },
            relativeTime(c.created) + (c.edited ? ' (edited)' : ''),
          ),
          h(
            'button',
            {
              class: 'pm-icon-button pm-comment-more',
              title: 'More',
              onclick: (e: MouseEvent) =>
                workspace.showContextMenu(
                  [
                    {
                      label: 'Edit',
                      icon: 'pencil',
                      run: edit,
                    },
                    {
                      label: 'Copy text',
                      icon: 'copy',
                      run: () => navigator.clipboard.writeText(c.body),
                    },
                    {
                      label: 'Delete',
                      icon: 'trash',
                      danger: true,
                      run: () =>
                        run(
                          store.deleteComment(path, t.id, c.id).then(() => deps.deleted('comment')),
                        ),
                    },
                  ],
                  { x: e.clientX, y: e.clientY },
                ),
            },
            createIcon('chevron-down', 12),
          ),
        ),
        text,
        // A draft is sent from here (an agent it addresses is asked only then).
        c.draft
          ? h(
              'div',
              { class: 'pm-comment-actions' },
              button('Edit', edit, { kind: 'plain' }),
              button(
                'Send',
                () =>
                  void run(
                    store.publish(path, t.id, c.id).then(() => deps.onReply(path, t.id, c.body)),
                  ),
                { kind: 'primary' },
              ),
            )
          : null,
      );
      card.append(entry);
    }
    if (focused && !t.resolved) {
      card.append(
        composer(
          deps.hasAgent() ? 'Reply… (@agent asks the assistant)' : 'Reply…',
          'Reply',
          (b) => run(store.reply(path, t.id, b).then(() => deps.onReply(path, t.id, b))),
          undefined,
          (b) => deps.recipient(path, t, b),
          deps.mentions,
        ),
      );
    } else if (!t.resolved) {
      card.append(
        h(
          'button',
          {
            class: 'pm-comment-reply-link',
            onclick: () => {
              state.focusThread = t.id;
              void render().then(() =>
                body
                  .querySelector<HTMLTextAreaElement>(`[data-thread="${t.id}"] textarea`)
                  ?.focus(),
              );
            },
          },
          'Reply',
        ),
      );
    }
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button, textarea')) return;
      reveal(path, t);
    });
    return card;
  };

  /** Focuses the new-comment box, once the panel is on screen (it may still be opening). */
  const focusDraft = (tries = 10) => {
    const input = body.querySelector<HTMLTextAreaElement>('.is-draft textarea');
    if (!input) return;
    if (input.isConnected && input.offsetParent !== null) {
      input.focus();
      if (document.activeElement === input) return;
    }
    if (tries > 0) requestAnimationFrame(() => focusDraft(tries - 1));
  };

  let generation = 0;
  const render = async () => {
    const gen = ++generation;
    const path = workspace.activeFile;
    const drawing = !!path && /\.excalidraw(\.md)?$/i.test(path);
    const pdf = !!path && /\.pdf$/i.test(path);
    if (!path || !(drawing || pdf || path.toLowerCase().endsWith('.md'))) {
      body.replaceChildren(h('div', { class: 'pm-panel-empty' }, 'No note open.'));
      return;
    }
    const threads = await store.threads(path);
    if (gen !== generation) return;
    const children: HTMLElement[] = [];
    const draft = state.draft?.path === path ? state.draft : undefined;
    if (draft) {
      children.push(
        h(
          'article',
          { class: 'pm-comment-thread is-focused is-draft' },
          h('div', { class: 'pm-comment-quote' }, draft.quote.replace(/\s+/g, ' ').slice(0, 160)),
          composer(
            'Add a comment… (⌘/Ctrl+Enter to send)',
            'Comment',
            async (b) => {
              const t = await store.addThread(
                path,
                { from: draft.from, to: draft.to },
                b,
                deps.author(),
              );
              state.draft = undefined;
              state.focusThread = t.id;
            },
            () => {
              state.draft = undefined;
              void render();
            },
          ),
        ),
      );
    }
    const visible = threads.filter((t) => state.showResolved || !t.resolved);
    const placed = (x: LocatedThread) => !!(x.range || x.anchor.drawing || x.anchor.pdf);
    for (const t of visible.filter(placed)) children.push(threadCard(path, t));
    const detached = visible.filter((x) => !placed(x));
    if (detached.length) {
      children.push(h('div', { class: 'pm-panel-section-title' }, 'Text was deleted'));
      for (const t of detached) children.push(threadCard(path, t));
    }
    if (!children.length) {
      const resolved = threads.length - visible.length;
      children.push(
        h(
          'div',
          { class: 'pm-panel-empty' },
          resolved
            ? `No open comments (${resolved} resolved).`
            : pdf
              ? 'No comments. Select text in the PDF and click the comment button, or click a highlight.'
              : drawing
                ? 'No comments. Select something in the drawing and press ⌘/Ctrl+Alt+M, or mark an area with the comment tool.'
                : 'No comments. Select text and click the comment button next to it (or press ⌘/Ctrl+Alt+M).',
        ),
      );
    }
    // What is being written survives the redraw (an agent's answer arriving redraws the list).
    const boxes = (root: ParentNode) =>
      new Map(
        [...root.querySelectorAll<HTMLTextAreaElement>('.pm-comment-composer textarea')].map(
          (box) => [box.closest<HTMLElement>('[data-thread]')?.dataset.thread ?? '', box],
        ),
      );
    const written = boxes(body);
    const typing = document.activeElement;
    body.replaceChildren(...children);
    for (const [key, box] of boxes(body)) {
      const old = written.get(key);
      // A box that is being sent is about to be emptied.
      if (!old || !old.value || old.disabled) continue;
      box.value = old.value;
      box.dispatchEvent(new Event('input'));
      if (old === typing) {
        box.focus();
        box.setSelectionRange(old.selectionStart, old.selectionEnd);
      }
    }
    if (draft) focusDraft();
    else if (state.focusThread)
      body
        .querySelector(`[data-thread="${state.focusThread}"]`)
        ?.scrollIntoView({ block: 'nearest' });
  };

  const later = debounce(() => void render(), 100);
  const subs = [
    workspace.onDidChangeActiveFile(() => {
      state.focusThread = undefined;
      later();
    }),
    store.onDidChange((p) => p === workspace.activeFile && later()),
    state.onDidChange(later),
  ];
  void render();
  return {
    focus() {
      focusDraft();
    },
    dispose() {
      later.cancel();
      for (const s of subs) s.dispose();
    },
  };
}

/** `EditorView.scrollIntoView` without importing the class (keeps this module DOM-only). */
function EditorView_scrollIntoView(view: EditorView, pos: number) {
  return (view.constructor as typeof import('@codemirror/view').EditorView).scrollIntoView(pos, {
    y: 'center',
  });
}
