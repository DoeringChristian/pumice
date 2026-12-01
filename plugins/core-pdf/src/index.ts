import {
  Comments,
  CommentsUi,
  Links,
  PlatformService,
  Remembered,
  Vault,
  Workspace,
  basename,
  definePlugin,
  type PluginModule,
} from '@pumice/api';
import manifestJson from '../manifest.json';
import { AnnotationStore, HIGHLIGHT_COLORS } from './annotations';
import { createPdfView } from './view';
import './pdf.css';

export const manifest = manifestJson;

/** Where each PDF was read last, on this device: from the top in page units, and the zoom. */
const positions = new Remembered<{ top: number; zoom?: number }>(
  (a, b) => a.top === b.top && a.zoom === b.zoom,
);

export const plugin = definePlugin({
  async activate(ctx) {
    positions.keep(
      await ctx.storage.get('positions'),
      (text) => void ctx.storage.set('positions', text),
    );
    ctx.register(positions);
    const vault = ctx.use(Vault);
    const workspace = ctx.use(Workspace);
    const store = new AnnotationStore({ fs: ctx.use(PlatformService).fs });
    ctx.register(() => store.dispose());
    // Annotations follow their PDF when it is renamed or moved.
    ctx.register(
      vault.onDidChange((changes) => {
        for (const c of changes) {
          if (c.type === 'rename' && (c.entry.kind === 'folder' || /\.pdf$/i.test(c.oldPath)))
            void store.moved(c.oldPath, c.entry.path, c.entry.kind);
        }
      }),
    );

    ctx.register(
      workspace.registerView({
        type: 'pdf',
        title: 'PDF',
        icon: 'book-open',
        create: (view, state) =>
          createPdfView(view, state, {
            vault,
            workspace,
            store,
            link: (path, subpath) => {
              const links = ctx.tryUse(Links);
              try {
                if (links) return links.formatLink(path, { subpath });
              } catch {
                // Not indexed yet: fall through to the plain form.
              }
              return `[[${basename(path)}#${subpath}]]`;
            },
            comments: () => {
              const api = ctx.tryUse(Comments);
              const ui = ctx.tryUse(CommentsUi);
              return api && ui ? { api, ui } : undefined;
            },
            position: (path) => positions.get(path),
            setPosition: (path, at) => positions.learn(path, at),
            lastColor: () => ctx.settings.get('color', HIGHLIGHT_COLORS[0]!.value),
            setLastColor: (color) => void ctx.settings.set('color', color),
          }),
      }),
    );
    ctx.register(workspace.registerFileHandler({ viewType: 'pdf', extensions: ['pdf'] }));
  },
});

export default { manifest, plugin } satisfies PluginModule;
