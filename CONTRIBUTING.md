# Contributing to Session Tape

Use the Node version in `.nvmrc` and install the locked dependencies with `npm ci`. Run `npm test`, then `npm start` to exercise changes through the archive and compact panel. For a UI change, verify keyboard note submission and that both windows update after a save.

Keep database access in the main process. When a change affects storage, use a temporary profile to check that committed notes survive a restart. Use invented text and screenshots in shared examples.

Run `npm run test:panel` in a graphical desktop session to check keyboard focus. The test opens its own temporary archive, types into the panel across a one-minute break, and saves with Ctrl+Enter or Cmd+Enter. Let the test keep keyboard focus while it runs.

For a monitor change on Windows or macOS, drag the panel to a display with a different scale, type a draft, then disconnect that display. Check that the draft stays editable on the remaining screen. Hide the panel and reopen it from the tray or menu bar to check the draft again. On Wayland, check title-bar dragging and try saving a note and pausing the session from the archive. Record the OS, display setup, and results in the pull request.

A pull request should describe the user-visible change, how it was checked and which operating systems were exercised. For ideas beyond the starter, use the milestones in the README to describe where the proposal fits.
