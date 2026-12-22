# Queue

Features to add when there is time, newest ideas at the end of their section. Larger designs
link to where they are worked out.

## Now

- **Changes not typed here**: flash an assistant's, a program's or a collaborator's larger
  change in its author's colour, with the author's name; optionally keep them marked until kept
  or undone ("keep until reviewed"). The assistant edits under its own name (presence), in
  small steps rather than one replaced range.
- **Diff rendering** (asked 2026-12-17; what kind is still open): coloured `+`/`-` lines in a
  ` ```diff ` block, what was deleted shown in the note beside a change not typed here, or
  two versions of a note compared.

## Hosting and sharing ([05](05-collaboration.md))

- **Served folders, next steps** (`pumice-server <folder>` serves the folder, the web app, a key
  link and the agents): a link that edits but does not run agents (to share); "new key" to
  shut out the old link; the ChatGPT assistant on the server (its sign-in held there); the
  Docker image with the web app.
- **Large served folders** (research projects with `runs/`): the whole folder stays visible and
  every file opens; nothing is left out. What changes is how it is carried: only notes and
  drawings are shared documents; every other file is read from the folder by path when it is
  opened or shown (no copy in the server's blobs, no download into every browser up front, no
  100 MB limit); folders are listed when opened, not all files in one shared list; symbolic links
  inside the folder are followed (Hydra's `runs/<name>/latest`). A setting may only keep folders
  out of the index and search (not out of view).
- **Browser vaults without a server**: create and open vaults kept only in the browser (the
  GitHub Pages app on its own), download a vault as a zip and import one.
- **The server serves the web app** (one program: hosted mode), finding its server by itself.
- **Access by link, no sign-in by default**: an edit link and a read link per vault; names and
  colours generated automatically (changeable); "reset link" to shut people out.
- **Accounts as an option** of the server; a setting for who may create vaults (anyone, or with
  an admin password or invite); limits per address and per vault.
- **Folder sync in the server** (`pumice-server --vault <folder>`): the server keeps a folder
  of files and a shared vault in step, so agents on a machine report by writing files. With an
  ignore list and a size limit for attachments.
- **File-less browser storage** for shared vaults: only the Yjs documents, the file interface
  read from them (no projected copy).
- **End-to-end encryption** as an option per vault (key in the link), compaction and history in
  the clients (D14).
- **Who deleted text**: Yjs records who inserted text, not who deleted it, so a deletion that
  arrives alone from another app is marked without a name and never kept for review. The sync
  messages could carry their author.
- **Agents as collaborators**: a CLI or MCP tool through which an agent joins a shared vault
  under its own name and edits the Yjs documents directly.
- **Owner-only server** (for a server on a public network that only its owner uses): no
  sign-up; the first device is set up with a one-time link printed by the server, more devices
  are added from a signed-in device (or another link from the server's console); agents get a
  token per agent and vault from the server's command line, which can be revoked; a list of
  devices and tokens to revoke. HTTPS through a proxy (Caddy) or a private network (Tailscale).
- **Sign-in codes can be guessed today**: asking for a new code resets the 5 attempts, and
  nothing limits requests per address, so a code can be guessed by asking again and again.
  Limit attempts per address and per email over time.
- **Sign-in without email**: one-time links instead of emailed codes (the first from the
  server's console, then from signed-in devices); who may join is a server setting (owner
  only, people with a vault's link, or accounts by invite), not a separate mode.
- Sending sign-in codes by email (SMTP): not wanted for now.
- Frames from the server (on a domain of their own), PDF export in the browser.

## Agents

- **Effort for the ChatGPT assistant**: its model list does not say which reasoning levels a
  model takes; the agents' chats have model and effort (their ACP options).
- **Server chats, what is left** (docs/plan/11): "what the chats changed" and taking a change
  back for chats on the server (their ledger is in the folder, the panel reads this window's);
  this device's agents in a shared vault beside the server's (step 4); private chats.
- **More vault tools, as Claude in Pumice asked for them** (2026-11-27), roughly by use:
  a rendered picture of a note (side-by-side pictures, sizes, figure numbers, frames, as drawings
  already have); screenshots and console errors of a frame; what the user is looking at (open
  note, cursor, selection); rename/move with links updated; what changed since it last read a
  note, and by whom; suggestions or comments instead of edits; queries of properties, tags and
  tasks.

## Media

## Open questions

- Setext headings with `-`: which rule.
- A formula in a table's header row.
