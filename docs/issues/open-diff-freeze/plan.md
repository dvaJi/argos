# Implementation

- **UI**: render the patch with `CodeView` from `@pierre/diffs`, which only keeps the lines near the viewport in the DOM. This also covers older daemons, which send the whole diff.
- **Daemon**: limit the new files in one diff to 100 files and 4 MB, and report the rest in an optional `omittedFiles` field. Use the same code for a selected new file or folder.
- **Patch text**: stop trimming it. Trimming removed a blank context line at the end, so line counts did not match the hunk header.

Tracked changes over git's 8 MB output limit still cannot be shown together; the panel now says to pick a file.
