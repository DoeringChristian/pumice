# 12 — Online vaults

**Shelved (2026-12-02).** Pumice stays an Obsidian-like notes app; this is more than it needs.
Kept for reference only.

A shared vault opened from a server is used **online**: the server holds the files, the window
shows them and edits them over the connection, and the device keeps no copy (no files, no notes,
no attachments in IndexedDB or on disk). A cache of opened documents comes later (see the end);
this plan is the online method on its own.

## Why

- Served folders are research projects: `runs/` with thousands of files, plots, checkpoints, logs.
  Today every device gets every file (the sync engine keeps a full replica, docs/plan/05), the
  server stores a second copy of each attachment in its blobs, files over 100 MB are refused, and
  the first start reads the whole folder.
- The whole folder must stay visible: every file can be seen and opened. So the fix is not to
  leave files out but to stop copying them: read what is looked at, when it is looked at.

## Goals

- Open a served folder of any size at once: nothing costs until it is looked up (lazy). A folder
  is listed when it is opened; a file is read when it is shown.
- Every file opens: notes, drawings, images, PDFs, CSVs, logs (large ones in parts).
- Notes are edited together as now (Yjs: presence, change marks, history, comments).
- Agents writing into the folder are seen as now (the server watches the folder).
- Plugins keep their services: the vault, documents, the index (links, backlinks, completion,
  tags), search. They should not need to know a vault is online, apart from a few listed below.

## Non-goals (for now)

- Working offline. Without a connection the window says so; open notes keep their edits in memory
  and send them when it is back; nothing else works (see "When the connection drops").
- A cache on the device (comes later, on top of this).
- Local vaults (a folder on this computer): unchanged.

## The model

|                                                           | Where it lives                                              | How the window gets it                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The file tree                                             | the server (the folder)                                     | a folder listed when it is opened in the window; changes pushed for listed folders                                        |
| Finding a file by name (switcher, `[[name]]`, completion) | the server's index                                          | asked per lookup                                                                                                          |
| A note or drawing                                         | a Y.Doc on the server, made from the file when first opened | synced over the WebSocket while it is open; dropped when closed                                                           |
| Any other file                                            | the folder                                                  | read by path over HTTP when shown (in parts where possible)                                                               |
| The index (links, headings, tags, aliases, properties)    | built on the server                                         | asked for per open note (its links resolved, its backlinks) or per question (tags, graph); pushed while that note is open |
| Search                                                    | the server                                                  | asked per query                                                                                                           |

### The server

The folder is the store. For a vault the server keeps (not a served folder), the store is its
database; the same interface serves both (`VaultStore`: list, stat, read, readRange, write,
rename, delete, mkdir, watch).

- **Files over HTTP**: `GET /api/vaults/:id/files/<path>` (with `Range`, `ETag` = size+mtime or
  hash), `PUT` (write), `POST …/rename`, `DELETE`, `POST …/folder`. Checked against the vault's key
  or session as now; paths checked against the folder (no escaping it). Symbolic links inside the
  folder are followed (Hydra's `runs/<name>/latest`); links leading out of it are listed but not
  read.
- **The tree, lazily**: `GET /api/vaults/:id/list/<folder>` gives one folder's entries (path,
  kind, size, mtime; paged for folders with very many entries). Nothing lists the whole folder for
  a window. Changes go out over the WebSocket as vault-level messages
  (`{type: 'files', changes: [...]}`) only for folders the window has listed (it says which it
  shows and which it dropped).
- **Lookups**: `GET /api/vaults/:id/find?name=` (a link target by name or alias, as seen from a
  note: the index's `resolve`), `…/files?q=` (file names for the switcher and completion, ranked,
  paged), `…/stat/<path>`. The server knows every file's name from its own index, which reads the
  folder on the server's disk (in the background on start, as now), not over the network.
- **Notes**: a note's Y.Doc exists on the server while someone has it open, made from the file the
  first time and kept (its state and history in the server's data, as now) so history and change
  marks go on. When the file changes on disk (an agent), the server merges the change into the
  Y.Doc as an outside edit (as the folder's sync does today); when the Y.Doc changes, the server
  writes the file (debounced, as now).
- **Ids**: notes keep an id (history, comments, change marks are per id). The server keeps
  path → id in its data; renames through Pumice keep the id; a file renamed outside is matched by
  content where it can, otherwise it is a new note.
- **The index**: the server runs `MetadataIndexImpl` on the folder (it does already, for the
  assistants). Nothing of it is sent on open. The window asks: for an open note, its links
  resolved and its backlinks (`GET …/notes/<path>/links`), kept current while the note is open;
  for the rest, per question (`…/tags`, `…/graph`, `resolve` as above).
- **Search**: `GET /api/vaults/:id/search?q=` (the server index's search), with paging.
- **No manifest, no blobs** for these vaults: the manifest document and the blob store were how
  devices kept a full copy; they go away here.

### The window

- **An online platform** (`packages/platform-online`, my call): a `PlatformFs` whose `listFolder`,
  `stat`, `readText`, `readBinary`, `readRange`, `write`, … are the HTTP calls above, a
  `PlatformWatcher` fed by the pushed changes, and no storage of the vault. Images (they already go
  through `vault.readBinary` into blob URLs), PDFs (`readRange`) and the media views work unchanged.
- **The `Vault` service becomes lazy** (for online vaults; local ones can use it later for big
  folders): it knows the entries of the folders listed so far and of files looked up, not the
  whole tree. `children(folder)` gives what is known and lists the folder if it was not
  (`onDidChange` fires when it arrives); `get(path)` gives a known entry; new: `stat(path)`
  (async, asks the server when unknown) and `find(query)` (async, names across the vault).
  `files()` and `folders()` give only what is known; the plugins using them for "every file"
  (below) ask the server instead.
- **Documents**: opening a note joins its Y.Doc over the WebSocket; the editor binds to it as
  for shared vaults now; closing leaves it. No projection to files on the device.
- **The index**: an online `MetadataIndex` that holds, in memory, what was asked for so far (the
  open notes' links and backlinks) and asks the server for the rest. Its whole-vault calls
  (`files`, `tags`, `unresolved`, `resolve` of an unknown name) become async questions to the
  server; the plugins calling them synchronously (the editor's link marks, the backlinks panel,
  tags, graph) change to wait for the answer.
  Extractors and resolvers that plugins register (bibliography, ids) run on the server's index too,
  so they must be plugins the server loads (they are: core-index, core-markdown; check
  core-bibliography and core-ids).
- **Writes**: creating, renaming, deleting, pasting an image: HTTP calls; the change comes back
  through the pushed tree like anyone else's.

### When the connection drops

- A bar says the vault is offline and reconnects by itself.
- Open notes stay editable; their edits wait in memory and are sent on reconnect (Yjs merges them).
  Closing the window with unsent edits asks first (the one place a confirmation is right).
- Opening anything else, writing files, search: refused with "offline".

## What changes in plugins

- `core-collab`: the online client replaces `SharedVault` for these vaults (presence, change
  marks, history, comments keep working on the open notes' Y.Docs).
- `core-index`: the online index (above); the local one is not started.
- `core-search`: through `MetadataIndex.search` (check it does not read files itself).
- Plugins that read every note (graph, tags, daily, templates, agents' context, export of a
  folder): check each; most use the index; any that read all files ask the server instead.
- `core-explorer`: lists a folder when it is expanded (a spinner until it comes).
- `core-switcher` and link completion: `vault.find` / the index's search instead of `files()`.
- Embeds and links by path (`![[runs/a/plot.png]]`): `vault.stat` when the entry is not known.
- Everything using `vault.files()` / `vault.get()` (twelve plugins): checked one by one; `get` on
  an open file or a listed folder still works.

## Phases

1. **Server store and file API**: `VaultStore` for a folder, the HTTP routes, folder listings,
   lookups and pushed changes; tests with a temporary folder (symbolic links, paths outside, ranges, large files).
2. **Online platform and lazy vault**: open a served folder in the browser read-only: the tree
   folder by folder, notes as text, images, PDFs. Tests check that opening the vault requests only
   the root's listing and that nothing is written to IndexedDB.
3. **Notes online**: Y.Docs made on first open, edits, presence, outside edits merged, history.
4. **Online index and search**: backlinks, completion, tags, search from the server.
5. **Writes and the desktop app**: create, rename, delete, paste; the desktop opens shared vaults
   the same way.
6. **Vaults kept by the server** (not folders) on the same API; the replica sync retired.

Each phase is tested in the browser and the desktop app against `pumice-server` on a fixture
project with a `runs/` folder of a few thousand files.

## Open

- **Vaults kept by the server**: move them to this method too (phase 6), or keep the replica sync
  for them?
- **The desktop app**: also online for shared vaults (my suggestion), or keep its copy?
- **Images and the browser's own HTTP cache**: allowed (revalidated by `ETag`), or `no-store`?

## Later: a cache

Opened notes and files kept on the device by content hash, limited in size, dropped least recently
used, notes with unsent edits never dropped; "keep available offline" for chosen folders. It sits
under the online platform (read through it, filled as files are read), so nothing above changes.
